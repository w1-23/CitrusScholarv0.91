import { webEvidence } from "./web-evidence.js";
import { randomUUID } from "node:crypto";
import { readTurnInput } from "./turn-input.js";
import { contextMetrics } from "./context-metrics.js";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

type SessionEvent = Parameters<Parameters<AgentSession["subscribe"]>[0]>[0];
type Message = Extract<SessionEvent, { type: "message_end" }>["message"];
type Manager = AgentSession["sessionManager"];
type Entry = ReturnType<Manager["getBranch"]>[number];

export interface KernelEvent {
  conversationId: string;
  seq: number;
  at: number;
  type: "run_start" | "turn_start" | "turn_end" | "message_start" | "message_end" | "delta" | "thinking"
    | "tool_start" | "tool_update" | "tool_end" | "queue" | "status" | "done" | "error" | "usage" | "compaction"
    | "text_start" | "text_end" | "thinking_start" | "thinking_end" | "conversation_updated";
  /** A synthetic UI boundary must not acquire a measured timestamp in diagnostics. */
  timingUnknown?: boolean;
  runId?: string;
  turnId?: string;
  messageId?: string;
  toolCallId?: string;
  parentToolCallId?: string;
  contentIndex?: number;
  text?: string;
  tool?: string;
  detail?: unknown;
}

export interface HistoryItem {
  id: string;
  role: "user" | "assistant" | "thinking" | "tool";
  text: string;
  at: number;
  runId?: string;
  turnId?: string;
  messageId?: string;
  toolCallId?: string;
  parentToolCallId?: string;
  contentIndex?: number;
  tool?: string;
  detail?: unknown;
}

type Fields = Omit<KernelEvent, "conversationId" | "seq" | "type" | "at"> & { at?: number };
const CHECKPOINT = "citrus:projection:v1";
const THINKING_LABEL = "模型返回的推理内容";
const CITATION_TOOLS = new Set(["knowledge_search", "source_read"]);

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function safeText(value: unknown, length = 300): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/gi, "[已隐藏]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [已隐藏]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[已隐藏]")
    .replace(/\b(?:sk[-_](?:[A-Za-z0-9_-]{8,})|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|AKIA[A-Z0-9]{16})\b/g, "[已隐藏]")
    .replace(/((?:api[-_ ]?key|access[-_ ]?token|auth[-_ ]?token|token|authorization|password|passwd|secret|cookie|credential)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi, "$1[已隐藏]")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[已隐藏]@")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .slice(0, length);
}

function safeToolName(name: string): string {
  if (name === "deepseek_search") return "web_search";
  if (name === "deepseek_fetch") return "web_browse";
  return /^[A-Za-z][\w.-]{0,79}$/.test(name) ? name : "tool";
}

/** Strict per-tool preview. Never forward shell commands, local paths, write bodies or arbitrary keys. */
function toolArguments(name: string, value: unknown): Record<string, unknown> {
  const args = record(value);
  const out: Record<string, unknown> = {};
  const numeric = (key: string) => {
    if (typeof args[key] === "number" && Number.isFinite(args[key])) out[key] = args[key];
  };
  switch (name) {
    case "academic_search":
    case "web_search":
    case "knowledge_search":
      if (typeof args.query === "string") out.query = safeText(args.query.replace(/(https?:\/\/[^\s?#]+)[?#]\S+/gi, "$1[已隐藏]"));
      numeric("limit");
      break;
    case "source_read":
      if (typeof args.ref === "string" && /^\[?\d{1,9}\]?$/.test(args.ref)) out.ref = args.ref;
      break;
    case "web_browse":
      if (typeof args.url === "string") {
        try {
          const url = new URL(args.url);
          if (url.protocol === "http:" || url.protocol === "https:") out.origin = safeText(url.origin);
        } catch { /* Invalid URLs carry no preview. */ }
      }
      numeric("max_chars");
      break;
    case "read":
      numeric("offset");
      numeric("limit");
      break;
  }
  if (Object.keys(args).some((key) => !(key in out))) out.redacted = true;
  return out;
}

function citation(value: unknown) {
  const source = record(value);
  const id = (key: string) => typeof source[key] === "string" && /^[\w.:-]{1,160}$/.test(source[key])
    ? safeText(source[key], 160) : "";
  const n = source.n;
  const sourceId = id("source_id");
  const chunkId = id("chunk_id");
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || !sourceId || !chunkId) return undefined;
  return {
    n, source_id: sourceId, chunk_id: chunkId, citation_id: id("citation_id"),
    title: safeText(source.title, 500), section: safeText(source.section, 160), doi: safeText(source.doi, 160),
    year: typeof source.year === "number" && Number.isSafeInteger(source.year) ? source.year : null,
    score: typeof source.score === "number" && Number.isFinite(source.score) ? source.score : 0,
  };
}

function toolResult(name: string, value: unknown, ok: boolean) {
  const details = record(record(value).details);
  const links = CITATION_TOOLS.has(name) && Array.isArray(details.citations)
    ? details.citations.slice(0, 30).flatMap((item) => citation(item) ?? []) : [];
  const link = CITATION_TOOLS.has(name) ? citation(details.citation) : undefined;
  const web = (name === "web_search" || name === "web_browse") && Array.isArray(details.web) ? details.web.slice(0,20).flatMap(item => {
    const value = record(item);
    return webEvidence(value.url, value.title) ?? [];
  }) : [];
  const webCount = name === "web_search" && Array.isArray(details.web) ? web.length : undefined;
  return {
    summary: ok && webCount !== undefined ? (webCount ? `找到 ${webCount} 条结果` : "没有找到结果") : ok ? (name === "knowledge_search" ? `返回 ${links.length} 条引用` : "已完成") : "执行失败或已取消",
    details: { ...(links.length && { citations: links }), ...(link && { citation: link }), ...(web.length && { web }) },
  };
}

type Tool = {
  id: string;
  parentToolCallId?: string;
  messageId?: string;
  name: string;
  at: number;
  diagnosticAt?: number;
  diagnosticEndAt?: number;
  args: ReturnType<typeof toolArguments>;
  end?: { ok: boolean; result: ReturnType<typeof toolResult>; durationMs?: number };
};

type Identity = { runId: string; turnId: string; messageId: string };
type StoredIdentity = Identity & { thinkingIndices?: number[] };
type TurnRecord = { messages: Record<string, StoredIdentity>; tools: Tool[] };
type Checkpoint = { seq: number; turn?: TurnRecord };

function checkpoint(entry: Entry): Checkpoint | undefined {
  if (entry.type !== "custom" || entry.customType !== CHECKPOINT) return;
  const data = record(entry.data);
  if (typeof data.seq === "number" && Number.isSafeInteger(data.seq) && data.seq >= 0) return data as Checkpoint;
}

function userText(message: Extract<Message, { role: "user" }>): string {
  return typeof message.content === "string" ? message.content : message.content.flatMap((part) =>
    part.type === "text" ? [part.text] : []).join("\n");
}

function toolRow(tool: Tool, identity: Identity): HistoryItem {
  return {
    ...identity, id: `${identity.turnId}:tool:${tool.id}`, role: "tool", text: "", at: tool.at,
    tool: tool.name, toolCallId: tool.id, parentToolCallId: tool.parentToolCallId,
    detail: { args: tool.args, ...tool.end, diagnosticAt: tool.diagnosticAt, diagnosticEndAt: tool.diagnosticEndAt },
  };
}

function messageRows(message: Message, { thinkingIndices, ...identity }: StoredIdentity, cwd?: string): HistoryItem[] {
  const at = message.timestamp;
  if (message.role === "user") {
    const raw = userText(message);
    const input = cwd ? readTurnInput(cwd, raw) : undefined;
    const text = input?.displayText ?? input?.text ?? raw;
    return text || input?.files.length ? [{ ...identity, id: identity.messageId, role: "user", text, at, detail: { files: input?.files } }] : [];
  }
  if (message.role !== "assistant") return [];
  return message.content.flatMap((part, contentIndex): HistoryItem[] => {
    const base = { ...identity, id: `${identity.messageId}:${contentIndex}`, at, contentIndex };
    if (part.type === "text" && part.text) return [{ ...base, role: "assistant", text: part.text }];
    // Only Pi's provider text, never a signature, opaque reasoning, or reasoning_details payload.
    if (part.type === "thinking" && !part.redacted && part.thinking && (thinkingIndices?.includes(contentIndex) ?? true)
        && message.api === "openai-completions" && message.provider === "citrus") {
      return [{ ...base, role: "thinking", text: part.thinking, detail: { label: THINKING_LABEL } }];
    }
    return [];
  });
}

interface CurrentTurn {
  id: string;
  previousLeaf: string | null;
  byMessage: Map<Message, Identity>;
  assistant?: { identity: Identity; message: Extract<Message, { role: "assistant" }>; streamedText: Set<number>; streamedThinking: Set<number> };
  tools: Map<string, Tool>;
}

/** Projects native events without putting renderer previews into the model context. */
export class SessionEventProjection {
  private seq: number;
  private runId?: string;
  private turn?: CurrentTurn;
  private failure?: string;

  constructor(private readonly conversationId: string, private readonly manager: Manager, private readonly send: (event: KernelEvent) => void, private readonly inputRoot = manager.getCwd()) {
    this.seq = manager.getBranch().reduce((seq, entry) => Math.max(seq, checkpoint(entry)?.seq ?? 0), 0);
  }

  private emit(type: KernelEvent["type"], fields: Fields = {}) {
    this.send({ conversationId: this.conversationId, seq: ++this.seq, at: Date.now(), type,
      runId: this.runId, turnId: this.turn?.id, ...fields });
  }

  status(text: string) { this.emit("status", { text }); }
  refreshContext(session: AgentSession) { this.emit("usage", { detail: contextMetrics(session) }); }
  submissionError(error: unknown) {
    this.emit("error", { text: safeText(error instanceof Error ? error.message : String(error), 500), detail: { submission: true } });
  }

  private startRun() {
    if (this.runId) return;
    this.runId = randomUUID();
    this.failure = undefined;
    this.emit("run_start");
  }

  private appendCheckpoint(turn?: TurnRecord) {
    try {
      this.manager.appendCustomEntry(CHECKPOINT, { seq: this.seq, ...(turn && { turn }) } satisfies Checkpoint);
    } catch (error) {
      console.warn("Citrus projection metadata could not be saved", error instanceof Error ? error.name : "unknown");
    }
  }

  private turnEntries(turn: CurrentTurn): Entry[] {
    const entries: Entry[] = [];
    for (let leaf = this.manager.getLeafEntry(); leaf && leaf.id !== turn.previousLeaf;
      leaf = leaf.parentId ? this.manager.getEntry(leaf.parentId) : undefined) entries.push(leaf);
    return entries.reverse();
  }

  private turnRecord(turn: CurrentTurn): TurnRecord {
    const messages: Record<string, StoredIdentity> = {};
    for (const entry of this.turnEntries(turn)) {
      if (entry.type !== "message") continue;
      const identity = turn.byMessage.get(entry.message);
      if (identity) messages[entry.id] = entry.message.role === "assistant" && turn.assistant
        ? { ...identity, thinkingIndices: [...turn.assistant.streamedThinking] } : identity;
    }
    return { messages, tools: [...turn.tools.values()] };
  }

  private endTurn(stopReason: string) {
    if (!this.turn) return;
    // Normal SDK paths already emitted tool_execution_end. Close any remaining card on interruption.
    for (const tool of this.turn.tools.values()) {
      if (tool.end) continue;
      tool.end = { ok: false, result: toolResult(tool.name, undefined, false) };
      this.emit("tool_end", { ...this.toolFields(tool), detail: { ...tool.end, interrupted: true }, timingUnknown: true });
    }
    this.emit("turn_end", { messageId: this.turn.assistant?.identity.messageId, detail: { stopReason } });
    this.appendCheckpoint(this.turnRecord(this.turn));
    this.turn = undefined;
  }

  private startTurn() {
    this.startRun();
    this.turn = { id: randomUUID(), previousLeaf: this.manager.getLeafId(), byMessage: new Map(), tools: new Map() };
    this.emit("turn_start");
  }

  private toolFields(tool: Tool): Fields {
    return { tool: tool.name, toolCallId: tool.id, parentToolCallId: tool.parentToolCallId,
      messageId: tool.messageId };
  }

  accept(event: SessionEvent, session: AgentSession) {
    switch (event.type) {
      case "agent_start":
        this.startRun();
        break;
      case "turn_start":
        this.endTurn("interrupted");
        this.startTurn();
        break;
      case "message_start": {
        const message = event.message;
        if (message.role !== "user" && message.role !== "assistant") break;
        // Core's failure fallback may emit an assistant message without an opening turn.
        if (!this.turn) this.startTurn();
        if (!this.turn || !this.runId) break;
        const identity = { runId: this.runId, turnId: this.turn.id, messageId: randomUUID() };
        this.turn.byMessage.set(message, identity);
        if (message.role === "assistant") this.turn.assistant = { identity, message, streamedText: new Set(), streamedThinking: new Set() };
        const raw = message.role === "user" ? userText(message) : undefined;
        const input = raw ? readTurnInput(this.inputRoot, raw) : undefined;
        this.emit("message_start", { ...identity, at: message.timestamp,
          text: input?.displayText ?? input?.text ?? raw, detail: { role: message.role, files: input?.files, submissionId: input?.submissionId } });
        break;
      }
      case "message_update": {
        const current = this.turn?.assistant;
        const inner = event.assistantMessageEvent;
        if (!current || event.message.role !== "assistant") break;
        current.message = event.message;
        if (inner.type === "text_start" || inner.type === "text_end" || inner.type === "thinking_start" || inner.type === "thinking_end") {
          this.emit(inner.type, { ...current.identity, contentIndex: inner.contentIndex });
          break;
        }
        if (inner.type !== "text_delta" && inner.type !== "thinking_delta") break;
        const thinking = inner.type === "thinking_delta";
        if (thinking) {
          const part = event.message.content[inner.contentIndex];
          if (event.message.api !== "openai-completions" || event.message.provider !== "citrus"
              || (part?.type === "thinking" && part.redacted)) break;
          current.streamedThinking.add(inner.contentIndex);
        } else current.streamedText.add(inner.contentIndex);
        this.emit(thinking ? "thinking" : "delta", { ...current.identity, contentIndex: inner.contentIndex, text: inner.delta,
          ...(thinking && { detail: { label: THINKING_LABEL } }) });
        break;
      }
      case "message_end": {
        const message = event.message;
        if (!this.turn || (message.role !== "user" && message.role !== "assistant")) break;
        // Assistant start/update/end are different objects in the SDK, unlike user events.
        const current = this.turn.assistant;
        const identity = message.role === "assistant" ? current?.identity : this.turn.byMessage.get(message);
        if (!identity) break;
        this.turn.byMessage.set(message, identity);
        if (message.role === "assistant" && current) {
          current.message = message;
          // A provider may finalize text without a preceding text_delta. Never synthesize thinking.
          for (const [contentIndex, part] of message.content.entries()) {
            if (part.type === "text" && part.text && !current.streamedText.has(contentIndex)) {
              this.emit("delta", { ...identity, contentIndex, text: part.text, timingUnknown: true });
            }
          }
          this.failure = message.stopReason === "error"
            ? safeText(message.errorMessage || "模型请求失败", 500) : undefined;
        }
        this.emit("message_end", { ...identity, detail: { role: message.role } });
        if (message.role === "assistant") {
          // Pi notifies message_end listeners before persisting the response.
          // Take the snapshot after that synchronous write, before tools finish.
          queueMicrotask(() => this.emit("usage", { ...identity, detail: contextMetrics(session) }));
        }
        break;
      }
      case "tool_execution_start":
      case "tool_execution_update":
      case "tool_execution_end": {
        if (!this.turn) break;
        let tool = this.turn.tools.get(event.toolCallId);
        if (!tool) {
          const name = safeToolName(event.toolName);
          const at = Date.now();
          tool = { id: event.toolCallId, name, at, parentToolCallId: event.parentToolCallId,
            diagnosticAt: event.type === "tool_execution_start" ? at : undefined,
            messageId: this.turn.assistant?.identity.messageId,
            args: event.type === "tool_execution_end" ? {} : toolArguments(name, event.args) };
          this.turn.tools.set(tool.id, tool);
          this.emit("tool_start", { ...this.toolFields(tool), at: tool.at, detail: tool.args, timingUnknown: event.type !== "tool_execution_start" });
        }
        if (event.type === "tool_execution_update" && !tool.end) {
          this.emit("tool_update", { ...this.toolFields(tool), detail: { summary: "正在执行" } });
        } else if (event.type === "tool_execution_end" && !tool.end) {
          const ok = !event.isError;
          tool.end = { ok, result: toolResult(tool.name, event.result, ok), durationMs: event.durationMs };
          tool.diagnosticEndAt = Date.now();
          this.emit("tool_end", { ...this.toolFields(tool), at: tool.diagnosticEndAt, detail: tool.end });
        }
        break;
      }
      case "turn_end":
        this.endTurn(event.message.role === "assistant" ? event.message.stopReason : "stop");
        this.emit("usage", { detail: contextMetrics(session) });
        break;
      case "queue_update":
        this.emit("queue", { detail: {
          followUp: event.followUp.map(text => readTurnInput(this.inputRoot, text)?.submissionId ?? 'legacy'),
          steering: event.steering.map(text => readTurnInput(this.inputRoot, text)?.submissionId ?? 'legacy'),
        } });
        break;
      case "compaction_start":
      case "compaction_end":
        this.emit("compaction", { detail: { phase: event.type === "compaction_start" ? "start" : "end", reason: event.reason } });
        if (event.type === "compaction_end") this.emit("usage", { detail: contextMetrics(session) });
        break;
      case "auto_retry_start":
        this.status(`模型请求重试 ${event.attempt}/${event.maxAttempts}`);
        break;
      case "agent_end":
        break; // Core may end repeatedly during session retry/compaction. Only agent_settled is terminal.
      case "agent_settled": {
        if (!this.runId) this.startRun();
        if (this.turn && !event.aborted && !this.failure) this.failure = "模型请求提前结束";
        this.endTurn(event.aborted ? "aborted" : "interrupted");
        this.emit("usage", { detail: contextMetrics(session) });
        if (!event.aborted && this.failure) this.emit("error", { text: this.failure });
        this.emit("done", { detail: { aborted: event.aborted, failed: !event.aborted && Boolean(this.failure) } });
        if (this.manager.getLeafId()) this.appendCheckpoint();
        this.runId = undefined;
        this.failure = undefined;
        break;
      }
    }
  }

  history(): HistoryItem[] {
    const branch = this.manager.getBranch();
    const metadata = new Map<string, StoredIdentity>();
    const toolsByTurn = new Map<string, Tool[]>();
    const results = new Map<string, Extract<Message, { role: "toolResult" }>>();
    const addTurn = (turn: TurnRecord | undefined) => {
      if (!turn) return;
      for (const [key, identity] of Object.entries(turn.messages)) {
        metadata.set(key, identity);
        toolsByTurn.set(identity.turnId, turn.tools);
      }
    };
    for (const entry of branch) addTurn(checkpoint(entry)?.turn);
    if (this.turn) addTurn(this.turnRecord(this.turn));

    let assistantEntry: string | undefined;
    for (const entry of branch) {
      if (entry.type !== "message") continue;
      if (entry.message.role === "assistant") assistantEntry = entry.id;
      else if (entry.message.role === "toolResult" && assistantEntry) results.set(`${assistantEntry}:${entry.message.toolCallId}`, entry.message);
    }
    const out: HistoryItem[] = [];
    let legacyTurn = "";
    let legacyRun = "";
    let emittedAssistant: string | undefined;
    for (const entry of branch) {
      if (entry.type !== "message") continue;
      const message = entry.message;
      if (message.role !== "user" && message.role !== "assistant") continue;
      if (message.role === "user") legacyRun = legacyTurn = entry.id;
      const fallback = { messageId: entry.id, turnId: legacyTurn || entry.id, runId: legacyRun || entry.id };
      const identity = metadata.get(entry.id) ?? fallback;
      out.push(...messageRows(message, identity, this.inputRoot));
      if (message.role !== "assistant") continue;
      emittedAssistant = identity.messageId;
      legacyTurn = "";
      const tools = toolsByTurn.get(identity.turnId)?.filter((tool) => tool.messageId === identity.messageId)
        ?? message.content.flatMap((part): Tool[] => {
        if (part.type !== "toolCall") return [];
        const result = results.get(`${entry.id}:${part.id}`);
        const name = safeToolName(part.name);
        const ok = result ? !result.isError : false;
        return [{ id: part.id, name, at: result?.timestamp ?? message.timestamp, diagnosticEndAt: result?.timestamp, args: toolArguments(name, part.arguments),
          end: { ok, result: toolResult(name, result, ok) } }];
      });
      out.push(...tools.map((tool) => toolRow(tool, { runId: identity.runId, turnId: identity.turnId, messageId: identity.messageId })));
    }
    const current = this.turn?.assistant;
    if (current && current.identity.messageId !== emittedAssistant) {
      out.push(...messageRows(current.message, { ...current.identity, thinkingIndices: [...current.streamedThinking] }));
    }
    return out;
  }
}
