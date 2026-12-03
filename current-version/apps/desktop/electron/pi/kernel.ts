import { projectTools } from "./project-tools.js";
import type { ProjectRegistry } from "../projects.js";
import { deliveryTool, type DeliveryItem } from "./delivery-tool.js";
import { randomUUID } from "node:crypto";
import { defaultTitle, summarizeTitle } from "./session-title.js";
import { permitsPublicWeb, readTurnInput, type TurnInput, type DeliveryMode } from "./turn-input.js";
import { researchShell } from "./research-shell.js";
import { contextMetrics, contextObserver, requestPage } from "./context-metrics.js";
import fs from "node:fs";
import path from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import type { GatewayClient } from "../auth.js";
import type { Paths, SettingsStore } from "../config.js";
import { citrusTools } from "./tools.js";
import { citrusPermissions } from "./permissions.js";
import { SessionEventProjection, type HistoryItem, type KernelEvent } from "./event-projection.js";

export type { HistoryItem, KernelEvent } from "./event-projection.js";

export interface Conversation {
  id: string;
  title: string;
  titleSource?: "auto" | "manual";
  sessionFile: string;
  cwd: string;
  sessionRoot?: string;
  projectId?: string;
  createdAt: number;
  updatedAt: number;
}

interface Active {
  session: AgentSession;
  record: Conversation;
  projection: SessionEventProjection;
  submissionGate: Promise<void>;
  turnInput?: TurnInput;
  unsubscribe: () => void;
}

/** Owns Pi sessions. One conversation == one Pi session == one workspace directory. */
export class PiKernel {
  private readonly active = new Map<string, Active>();
  private readonly opening = new Map<string, Promise<Conversation>>();
  private attemptedTitles = new Set<string>();
  private runtime: ModelRuntime | null = null;
  private catalog = new Map<string, { name: string; contextWindow: number; maxTokens: number; reasoning: boolean }>();

  constructor(
    private readonly paths: Paths,
    private readonly settings: SettingsStore,
    private readonly client: GatewayClient,
    private readonly emit: (event: KernelEvent) => void,
    private readonly researchEnvironment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv | undefined = () => undefined,
    private readonly declareDelivery?: (sessionId: string, items: DeliveryItem[]) => number,
    private readonly projects?: ProjectRegistry,
  ) {}

  private get conversations(): Conversation[] {
    try {
      return JSON.parse(fs.readFileSync(this.paths.conversationsFile, "utf8"));
    } catch {
      return [];
    }
  }

  private saveConversations(list: Conversation[]): void {
    const target = this.paths.conversationsFile;
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(list.sort((a,b) => b.updatedAt - a.updatedAt).slice(0, 500), null, 1), { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, target);
    } finally { fs.rmSync(temporary, { force: true }); }
  }

  list(): Conversation[] {
    const list = this.conversations.sort((a, b) => b.updatedAt - a.updatedAt);
    const candidates = list.filter(item => !item.titleSource && defaultTitle(item.title) && item.sessionFile && !this.active.has(item.id) && !this.attemptedTitles.has(item.id));
    if (candidates.length) this.restoreTitles(candidates.slice(0, 8));
    return list;
  }

  private restoreTitles(records: Conversation[]): void {
    for (const record of records) this.attemptedTitles.add(record.id);
    setImmediate(() => {
      const updates: Conversation[] = [];
      const rows = this.conversations;
      for (const { id } of records) {
        const row = rows.find(item => item.id === id);
        if (!row || row.titleSource || !defaultTitle(row.title) || this.active.has(id)) continue;
        try {
          const sessions = fs.realpathSync(this.paths.sessions);
          const file = fs.realpathSync(row.sessionFile);
          if (!file.startsWith(`${sessions}${path.sep}`) || fs.statSync(file).size > 32 * 1024 * 1024) continue;
          const first = SessionManager.open(file).getEntries().find(item => item.type === 'message' && item.message.role === 'user');
          if (first?.type !== 'message' || first.message.role !== 'user') continue;
          const content = first.message.content;
          const raw = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
          const input = readTurnInput(row.sessionRoot ?? row.cwd, raw);
          const title = summarizeTitle(input?.displayText ?? input?.text ?? raw, input?.files.map(file => file.name));
          if (title) { row.title = title; row.titleSource = 'auto'; updates.push(row); }
        } catch { /* Older or missing sessions may not have recoverable data. */ }
      }
      if (updates.length) {
        this.saveConversations(rows);
        updates.forEach(row => this.emit({ conversationId: row.id, type: 'conversation_updated', seq: 0, at: Date.now(), detail: { title: row.title, titleSource: row.titleSource } } as KernelEvent));
      }
      const more = rows.filter(item => !item.titleSource && defaultTitle(item.title) && item.sessionFile && !this.active.has(item.id) && !this.attemptedTitles.has(item.id));
      if (more.length) this.restoreTitles(more.slice(0, 8));
    });
  }

  private upsert(record: Conversation): void {
    const list = this.conversations.filter((item) => item.id !== record.id);
    list.push(record);
    this.saveConversations(list);
  }

  private serverDefault?: string;

  async refreshModels(): Promise<void> {
    const catalog = await this.client.request<{
      default_tier: string;
      models: Array<{ model_id: string; display_name: string; context_window: number; max_output_tokens: number; capabilities: string[] }>;
    }>("GET", "/model/v1/catalog");
    if (!catalog.models.some(item => item.model_id === catalog.default_tier)) throw new Error("模型服务配置暂不可用");
    this.serverDefault = catalog.default_tier;
    this.catalog.clear();
    const models = catalog.models.map((item) => {
      this.catalog.set(item.model_id, {
        name: item.display_name,
        contextWindow: item.context_window,
        maxTokens: item.max_output_tokens,
        reasoning: item.capabilities.includes("reasoning"),
      });
      return {
        id: item.model_id,
        name: item.display_name,
        reasoning: item.capabilities.includes("reasoning"),
        input: ["text"],
        contextWindow: item.context_window,
        maxTokens: item.max_output_tokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    });
    const config = {
      providers: {
        citrus: {
          name: "CitrusScholar",
          baseUrl: `${this.client.base}/model/v1`,
          apiKey: this.client.jwt,
          api: "openai-completions",
          authHeader: true,
          // Stable per-installation id: the gateway forwards it to OpenCode Go as
          // x-opencode-session for routing and prompt cache.
          headers: {
            "x-citrus-session": this.settings.read().sessionId,
            "User-Agent": "CitrusScholar-Desktop/3.1",
          },
          models,
        },
      },
    };
    fs.writeFileSync(path.join(this.paths.piAgent, "models.json"), JSON.stringify(config, null, 2), { mode: 0o600 });
    this.runtime = await ModelRuntime.create();
  }

  private async buildSession(record: Conversation, sessionManager: SessionManager): Promise<AgentSession> {
    if (!this.runtime) await this.refreshModels();
    const tier = this.serverDefault;
    const model = this.runtime?.getModel("citrus", tier ?? "") ?? undefined;
    if (!model) throw new Error("模型服务暂不可用");
    const skills = [this.paths.skills];
    const project = record.projectId ? this.projects?.get(record.projectId) : undefined;
    if (record.projectId && (!project || project.directory !== record.cwd || !record.sessionRoot)) throw new Error('Project requires reauthorization');
    if (project) await this.projects!.checkEnvironment(project.id).catch(() => null);
    const blocked = (tool: string) => this.active.get(record.id)?.projection.status(`Blocked by workspace policy: ${tool}`);
    const local = project ? [projectTools({ mode: project.mode, projectRoot: project.directory, sessionRoot:record.sessionRoot!, appDataRoot: this.paths.data, skillRoots:skills, expectedIdentity:project.identity, shellNetwork:false, mcpTools:[] }, env => this.projects?.cachedEnvironment(project.id,env), blocked)]
      : [researchShell(record.cwd, this.researchEnvironment), citrusPermissions([record.cwd, this.paths.library, this.paths.skills], blocked)];
    const resourceLoader = new DefaultResourceLoader({
      cwd: record.sessionRoot ?? record.cwd,
      ...(project ? { additionalExtensionPaths: [], noExtensions: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp"] } : {}),
      agentDir: this.paths.piAgent,
      additionalSkillPaths: skills,
      extensionFactories: [
        citrusTools(
          this.client,
          () => permitsPublicWeb(this.active.get(record.id)?.turnInput),
          () => this.settings.read().candidateCollection !== false,
        ),
        ...local,
        ...(this.declareDelivery ? [deliveryTool(items => this.declareDelivery!(record.id, items))] : []),
        contextObserver(sessionManager, () => {
          const active = this.active.get(record.id);
          if (active) active.projection.refreshContext(active.session);
        }),
      ],
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd: record.cwd,
      model,
      modelRuntime: this.runtime ?? undefined,
      sessionManager,
      resourceLoader,
      ...(project ? { settingsManager: SettingsManager.inMemory(), tools: ['read','ls', ...(project.mode==='read-only' ? [] : ['write','edit']), 'knowledge_search','source_read','web_search','web_browse','academic_search', ...(this.declareDelivery ? ['deliver_artifacts'] : [])], excludeTools: ['mcp__*'] } : {}),
    });
    return session;
  }

  private attach(record: Conversation, session: AgentSession): Active {
    const projection = new SessionEventProjection(record.id, session.sessionManager, this.emit, record.sessionRoot ?? record.cwd);
    const active: Active = { session, record, projection, submissionGate: Promise.resolve(), unsubscribe: () => {} };
    active.unsubscribe = session.subscribe((event) => {
      try {
        if (event.type === "message_start" && event.message.role === "user") {
          const content = event.message.content;
          const raw = typeof content === "string" ? content : content.filter(part => part.type === "text").map(part => part.text).join("\n");
          active.turnInput = readTurnInput(record.sessionRoot ?? record.cwd, raw);
          if (!record.titleSource && defaultTitle(record.title)) {
            const title = summarizeTitle(active.turnInput?.displayText ?? active.turnInput?.text ?? raw, active.turnInput?.files.map(file => file.name));
            if (title) {
              record.title = title;
              record.titleSource = 'auto';
              this.upsert(record);
              this.emit({ conversationId: record.id, type: 'conversation_updated', seq: 0, at: Date.now(), detail: { title } } as KernelEvent);
            }
          }
        }
        if (event.type === "agent_settled") {
          active.turnInput = undefined;
          record.updatedAt = Date.now();
          this.upsert(record);
        }
      } finally {
        projection.accept(event, session);
      }
    });
    return active;
  }

  async create(title = "新会话", projectId?: string): Promise<Conversation> {
    const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const sessionRoot = this.paths.sessionDir(id);
    const project = projectId ? this.projects?.get(projectId) : undefined;
    if (projectId && !project) throw new Error("Unknown workspace");
    const cwd = project?.directory ?? sessionRoot;
    const record: Conversation = { id, title, sessionFile: "", cwd, ...(project ? {projectId,sessionRoot} : {}), createdAt: Date.now(), updatedAt: Date.now() };
    const manager = SessionManager.create(cwd, this.paths.sessions);
    const session = await this.buildSession(record, manager);
    record.sessionFile = session.sessionFile ?? "";
    this.upsert(record);
    const entry = this.attach(record, session);
    this.active.set(id, entry);
    return record;
  }

  async open(id: string): Promise<Conversation> {
    const active = this.active.get(id);
    if (active) return active.record;
    const pending = this.opening.get(id);
    if (pending) return pending;
    const opening = this.openSession(id);
    this.opening.set(id, opening);
    try {
      return await opening;
    } finally {
      this.opening.delete(id);
    }
  }

  private async openSession(id: string): Promise<Conversation> {
    const record = this.conversations.find((item) => item.id === id);
    if (!record) throw new Error("会话不存在");
    const manager = record.sessionFile && fs.existsSync(record.sessionFile)
      ? SessionManager.open(record.sessionFile)
      : SessionManager.create(record.cwd, this.paths.sessions);
    const session = await this.buildSession(record, manager);
    record.sessionFile = session.sessionFile ?? record.sessionFile;
    const entry = this.attach(record, session);
    this.active.set(id, entry);
    return record;
  }

  history(id: string): HistoryItem[] {
    return this.active.get(id)?.projection.history() ?? [];
  }

  async prompt(id: string, text: string, delivery: DeliveryMode = "followUp"): Promise<void> {
    const entry = this.active.get(id) ?? (await this.open(id), this.active.get(id)!);
    // Serialize SDK preflights, not runs. A second send cannot race initial auth/extension hooks,
    // and Pi resolves whether to start a fresh run or queue a native follow-up.
    const ready = entry.submissionGate.then(async () => {
      if (!entry.session.isStreaming) {
        await this.refreshModels();
        const model = this.serverDefault ? this.runtime?.getModel("citrus", this.serverDefault) : undefined;
        if (!model) throw new Error("模型服务暂不可用");
        if (entry.session.model?.id !== model.id) await entry.session.setModel(model);
      }
      return new Promise<void>((resolve, reject) => {
        let accepted = false;
        const accept = () => { accepted = true; resolve(); };
        void entry.session.prompt(text, { streamingBehavior: delivery, preflightResult: accept }).then(accept, (error: unknown) => {
          if (accepted) entry.projection.submissionError(error);
          else reject(error);
        });
      });
    });
    entry.submissionGate = ready.catch(() => {});
    await ready;
  }

  async abort(id: string): Promise<void> {
    const session = this.active.get(id)?.session;
    if (!session) return;
    await session.abort();
  }

  sessionTokenStats(id: string) {
    return this.active.get(id)?.session.getSessionStats().tokens ?? null;
  }

  requestPage(id: string, before?: number) {
    const session = this.active.get(id)?.session;
    return requestPage(session?.sessionManager.getBranch() ?? [], before);
  }

  usage(id: string) {
    const session = this.active.get(id)?.session;
    return session ? contextMetrics(session) : null;
  }

  isRunning(id: string): boolean { return !!this.active.get(id) && !this.active.get(id)!.session.isIdle; }

  closeProject(id: string): void {
    for (const [key,row] of this.active) if (row.record.projectId===id) {
      row.unsubscribe(); row.session.dispose(); this.active.delete(key);
    }
  }

  disposeAll(): void {
    for (const entry of this.active.values()) {
      entry.unsubscribe();
      entry.session.dispose();
    }
    this.active.clear();
  }
}
