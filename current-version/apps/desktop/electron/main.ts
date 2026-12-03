import { registerProjects } from "./project-ipc.js";
import { ProjectRegistry } from "./projects.js";
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ApiFailure, GatewayClient, type SecretBox, type User } from "./auth.js";
import { Paths, SettingsStore } from "./config.js";
import { configuredStorage, defaultStorage, selectStorage } from "./storage-location.js";
import { checkRuntime, CONDA_INSTALLER_URL, prepareRuntime, runtimeEnvironment, type RuntimeStatus } from "./runtime.js";
import { Library } from "./library.js";
import { TurnArtifacts } from "./turn-artifacts.js";
import { SessionDiagnostics } from "./session-diagnostics.js";
import { createTurnInput } from "./pi/turn-input.js";
import { PiKernel } from "./pi/kernel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const initialStorage = configuredStorage();
const paths = new Paths();
app.setPath("userData", paths.electronUserData);
const safeBox: SecretBox = {
  available: () => safeStorage.isEncryptionAvailable(),
  seal: (text) => safeStorage.encryptString(text),
  open: (payload) => safeStorage.decryptString(payload),
};
const settings = new SettingsStore(paths.settingsFile);
const projects = new ProjectRegistry(paths.data);
// Keep native Windows snap layouts, keyboard access and non-client pointer state.
// A transparent overlay shares the renderer title-bar surface instead of painting a second patch.
const titleBarColors = () => ({ color: '#00000000', symbolColor: settings.read().theme === 'dark' ? '#ece8df' : '#292b28' });
const client = new GatewayClient(paths.data, settings.read().gatewayUrl, safeBox);
const library = new Library(paths, revision => window?.webContents.send("library:revision", revision));
const artifacts = new TurnArtifacts(library, path.join(paths.data, "turn-artifacts.json"));
const diagnostics = new SessionDiagnostics(path.join(paths.data, "session-diagnostics"));

let window: BrowserWindow | null = null;
let kernel: PiKernel | null = null;
let currentUser: User | null = null;
let runtimeState: RuntimeStatus | undefined;
function runtimeOptions() { return { userDataDir: paths.data }; }
let runtimeCheck: Promise<RuntimeStatus> | undefined;
function probeRuntime() {
  return runtimeCheck ??= checkRuntime(runtimeOptions()).then(state => (runtimeState = state)).finally(() => { runtimeCheck = undefined; });
}

function ok(data: unknown) {
  return { ok: true, data };
}

function fail(error: unknown) {
  if (error instanceof ApiFailure) return { ok: false, error: error.payload, status: error.status };
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: { code: "internal", message } };
}

function handle(channel: string, fn: (...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return ok(await fn(...args));
    } catch (error) {
      return fail(error);
    }
  });
}

function resolveTurnFiles(detail: unknown): unknown {
  if (!detail || typeof detail !== "object") return detail;
  const data = detail as { files?: Array<{ id: string }> };
  if (!Array.isArray(data.files) || !data.files.length) return detail;
  return { ...data, files: data.files.flatMap(file => library.get(file.id) ?? []) };
}

function emit(event: unknown): void {
  window?.webContents.send("chat:event", event);
}

const GUIDE_SEEDS: Record<string, string> = {
  "01-数据审查指南.md": "# 数据审查指南\n\n1. 上传 Excel/CSV，说明实验设计（重复数、分组）。\n2. 要求 Agent 输出缺失值、重复样本、异常值、单位一致性检查。\n3. 让 Agent 给出 Pandera 规则并保存为可复跑脚本。\n4. 产物：审查报告 + 图表 + 规则文件。\n",
  "02-文献核验指南.md": "# 文献核验指南\n\n1. 粘贴参考文献列表（GB/T 7714、APA 均可）。\n2. Agent 用 Crossref/OpenAlex 核对题名、作者、年份、DOI。\n3. 输出「一致 / 近似 / 不一致」与修正建议。\n4. 禁止编造不存在的文献。\n",
  "03-科研绘图指南.md": "# 科研绘图指南\n\n1. 提供数据与图型意图。\n2. Agent 用 nature-figure Skill 生成 SVG/PNG/PDF。\n3. 检查字号、线宽、配色、面板标注。\n4. 产物进入资料库并可打开所在目录。\n",
};

function seedGuides(): void {
  const dir = path.join(paths.workspace, "guides");
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(GUIDE_SEEDS)) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) fs.writeFileSync(file, text, { encoding: "utf8" });
    }
  } catch (error) {
    console.warn("guide seeding skipped", error);
  }
}

function seedSkills(): void {
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, "skills")
    : path.join(here, "..", "skills");
  const target = paths.skills;
  try {
    if (!fs.existsSync(bundled)) return;
    const marker = path.join(target, ".seeded-v3");
    if (fs.existsSync(marker)) return;
    fs.cpSync(bundled, target, { recursive: true, force: true });
    fs.writeFileSync(marker, new Date().toISOString());
  } catch (error) {
    console.warn("skill seeding skipped", error);
  }
}

function changeZoom(contents: Electron.WebContents, action: unknown): void {
  if (action === "reset") contents.setZoomLevel(0);
  else if (action === "in" || action === "out") {
    contents.setZoomLevel(Math.max(-3, Math.min(4, contents.getZoomLevel() + (action === "in" ? 1 : -1))));
  }
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 580,
    minHeight: 640,
    backgroundColor: "#f7f6f1",
    title: "CitrusScholarRSI",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : process.platform === "win32" ? "hidden" : "default",
    ...(process.platform === "win32" && { titleBarOverlay: { ...titleBarColors(), height: 38 } }),
    icon: path.join(app.isPackaged ? process.resourcesPath : path.join(here, "..", "build"), "icon.png"),
    webPreferences: {
      preload: path.join(here, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });
  window.setMenuBarVisibility(false);
  const contents = window.webContents;
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.alt || !(input.control || (process.platform === "darwin" && input.meta))) return;
    const zoomIn = ["+", "="].includes(input.key) || input.code === "NumpadAdd";
    const zoomOut = input.key === "-" || input.code === "NumpadSubtract";
    const reset = input.key === "0" || input.code === "Numpad0";
    if (!zoomIn && !zoomOut && !reset) return;
    event.preventDefault();
    changeZoom(contents, reset ? "reset" : zoomIn ? "in" : "out");
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    const allowed = process.env.VITE_DEV_SERVER_URL;
    if (!allowed || !url.startsWith(allowed)) event.preventDefault();
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) void window.loadURL(devUrl);
  else void window.loadFile(path.join(here, "..", "dist-renderer", "index.html"));
  window.on("closed", () => {
    window = null;
  });
}

function kernelOf(): PiKernel {
  if (!kernel) {
    kernel = new PiKernel(paths, settings, client, (event) => {
      try { diagnostics.record(event); } catch { /* Diagnostics cannot interrupt live events or artifact capture. */ }
      emit(event.type === "message_start" ? { ...event, detail: resolveTurnFiles(event.detail) } : event);
      if (!["turn_start", "turn_end", "message_start", "done"].includes(event.type)) return;
      const record = kernel?.list().find(item => item.id === event.conversationId);
      const cwd = record?.sessionRoot ?? record?.cwd;
      if (!cwd) return;
      try {
        const files = artifacts.accept(event, cwd);
        if (files.length) emit({ type: "artifact", conversationId: event.conversationId, turnId: event.turnId, detail: { files } });
      } catch { emit({ type: "status", conversationId: event.conversationId, turnId: event.turnId, text: "成果自动收录失败，可在资料库手动同步。" }); }
    }, env => runtimeState && (runtimeState.capabilities.python || runtimeState.capabilities.r) ? runtimeEnvironment(runtimeState, env) : undefined, (id, items) => artifacts.declare(id, items), projects);
  }
  return kernel;
}

function registerIpc(): void {
  handle("window:zoom", (action: unknown) => {
    if (window) changeZoom(window.webContents, action);
  });
  handle("window:edit", (action: unknown) => {
    const contents = window?.webContents;
    if (!contents) return;
    switch (action) {
      case "cut": contents.cut(); break;
      case "copy": contents.copy(); break;
      case "paste": contents.paste(); break;
      case "selectAll": contents.selectAll(); break;
    }
  });
  handle("auth:login", async (username: string, password: string) => {
    const out = await client.login(username, password);
    currentUser = out.user;
    settings.write({ gatewayUrl: client.base });
    return out;
  });

  handle("auth:register", async (username: string, password: string, invite: string) => {
    const out = await client.register(username, password, invite);
    currentUser = out.user;
    return out;
  });

  handle("auth:me", async () => {
    const out = await client.me();
    currentUser = out.user;
    return out;
  });

  handle("auth:logout", async () => {
    client.clearToken();
    currentUser = null;
    kernel?.disposeAll();
    kernel = null;
    return { ok: true };
  });

  handle("chat:list", () => kernelOf().list());
  handle("chat:create", (projectId?: string) => kernelOf().create(undefined,projectId));
  handle("chat:open", (id: string) => kernelOf().open(id));
  handle("chat:history", (id: string) => {
    const known = artifacts.history(id);
    const record = kernelOf().list().find(item => item.id === id);
    const cwd = record?.sessionRoot ?? record?.cwd;
    const rows = kernelOf().history(id).map(row => {
      if (row.role !== "user") return row;
      const detail = resolveTurnFiles(row.detail) as { files?: unknown[] } | undefined;
      if (!cwd || Array.isArray(detail?.files)) return { ...row, detail };
      const legacy = /\n\n本轮本地附件（相对于会话目录）：(\[.*\])。请用本地读取工具按需访问。$/u.exec(row.text);
      if (!legacy) return { ...row, detail };
      try {
        const names: unknown = JSON.parse(legacy[1]);
        const files = Array.isArray(names) ? names.slice(0,32).flatMap(name => typeof name === "string" ? library.legacyAttachment(name, cwd) ?? [] : []) : [];
        return { ...row, text: row.text.slice(0, legacy.index), detail: { ...detail, files } };
      } catch { return { ...row, detail }; }
    });
    return rows.flatMap((row, index) => {
      if (!row.turnId || rows[index + 1]?.turnId === row.turnId || !known.has(row.turnId)) return [row];
      const files = known.get(row.turnId);
      return [row, { role: "artifact", text: "", turnId: row.turnId, detail: { files } }];
    });
  });
  handle("chat:send", async (id: string, text: string, fileIds: string[] = [], scene = "", delivery: unknown = "followUp", submissionId?: string, displayText?: string) => {
    if (delivery !== "steer" && delivery !== "followUp") throw new Error("Invalid delivery mode");
    if (submissionId != null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(submissionId)) throw new Error("Invalid submission ID");
    const session = await kernelOf().open(id);
    const inputRoot = session.sessionRoot ?? session.cwd;
    if (!session.projectId && (scene === "figure" || scene === "data-audit") && (runtimeState ?? await probeRuntime()).state !== "ready") {
      throw new Error("请先在使用指南中准备科研环境。草稿和附件已保留。");
    }
    if (fileIds.length > 32 || text.length > 100_000) throw new Error("消息或附件数量超出限制");
    const files = [...new Set(fileIds)].map(fileId => {
      const file = library.snapshotAttachment(fileId, inputRoot);
      const relative = session.projectId ? file.path : path.relative(inputRoot, file.path).split(path.sep).join("/");
      return { id: file.id, name: file.name, relative, bytes: file.bytes, kind: file.kind };
    });
    const { language, answerLength, outputFormat, citationStyle, autoWeb, autoKnowledge } = settings.read();
    const input = createTurnInput(inputRoot, { text, displayText: typeof displayText === "string" ? displayText.slice(0,100_000) : undefined, submissionId, handoffDir: session.projectId ? path.join(inputRoot, "outputs") : undefined, files, preferences: { language, answerLength, outputFormat, citationStyle, autoWeb, autoKnowledge } });
    await kernelOf().prompt(id, input, delivery);
    return { accepted: true, submissionId };
  });
  handle("chat:abort", (id: string) => kernelOf().abort(id));
  handle("chat:usage", (id: string) => kernelOf().usage(id));
  handle("chat:request-page", (id: string, before?: number) => kernelOf().requestPage(id, before));
  handle("chat:mark-artifact", (id: string, turnId: string, fileId: string, delivery: boolean) => {
    if (!currentUser || !kernel?.list().some(row => row.id === id) || typeof delivery !== "boolean") throw new Error("Invalid artifact operation");
    const file = artifacts.mark(id, turnId, fileId, delivery);
    emit({ type: "artifact", conversationId: id, turnId, detail: { files: [file] } });
    return file;
  });

  const readDiagnostics = (id: string, coordinates = false) => {
    if (typeof id !== "string" || id.length > 128 || !currentUser || !kernel?.list().some(item => item.id === id)) return null;
    const current = kernel;
    try {
      let stats: unknown;
      try { stats = current.sessionTokenStats(id); } catch { /* Usage is optional. */ }
      return diagnostics.read(id, () => current.history(id), stats, { coordinates });
    } catch {
      throw new Error("无法读取本地会话诊断。");
    }
  };
  handle("diagnostics:read", (id: string) => readDiagnostics(id, true));
  handle("diagnostics:detail", (id: string, sequence: number) => {
    if (!currentUser || !kernel?.list().some(row => row.id === id) || !Number.isSafeInteger(sequence) || sequence < 1) return null;
    return diagnostics.detail(id, () => kernel!.history(id), sequence);
  });
  handle("diagnostics:export", async (id: string) => {
    const report = readDiagnostics(id);
    const owner = window;
    const account = currentUser;
    if (!report || !owner) return { status: "unavailable" };
    try {
      const picked = await dialog.showSaveDialog(owner, {
        title: "导出本地会话诊断",
        defaultPath: `citrus-diagnostics-${report.session}.json`,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (picked.canceled || !picked.filePath) return { status: "canceled" };
      if (currentUser !== account) return { status: "unavailable" };
      await fs.promises.writeFile(picked.filePath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
      return { status: "saved" };
    } catch {
      throw new Error("无法保存本地会话诊断。");
    }
  });

  handle("library:list", () => library.list());
  handle("library:get", (id: string) => library.get(id) ?? null);
  handle("library:add", async (kind: "attachment" | "artifact") => {
    const picked = await dialog.showOpenDialog(window!, { properties: ["openFile", "multiSelections"] });
    if (picked.canceled) return [];
    return picked.filePaths.map((file) => library.add(file, kind));
  });
  handle("library:remove", (id: string, deleteFile: boolean) => {
    library.remove(id, deleteFile);
    return { ok: true };
  });
  handle("library:open", (id: string) => library.open(id));
  handle("library:preview", (id: string, thumbnail = false) => library.preview(id, thumbnail === true));
  handle("library:save-as", (id: string) => library.saveAs(id, window ?? undefined));
  handle("library:drop", (files: string[]) => {
    if (!Array.isArray(files) || files.length > 32) throw new Error("一次最多添加 32 个文件");
    const localFiles = [...new Set(files)].filter(file => typeof file === "string" && path.isAbsolute(file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile());
    if (!localFiles.length) throw new Error("只能添加本地文件，不支持拖入文件夹。");
    return localFiles.map(file => library.add(file, "attachment"));
  });
  handle("library:reveal", (id: string) => {
    library.reveal(id);
    return { ok: true };
  });
  handle("library:sync", async (sessionId: string) => { const session = await kernelOf().open(sessionId); return library.syncOutputs(session.sessionRoot ?? session.cwd); });
  registerProjects({handle, projects, getUser:()=>currentUser, getWindow:()=>window, getKernel:()=>kernel});

  let preparation: AbortController | undefined;
  handle("runtime:check", probeRuntime);
  handle("runtime:choose", async () => {
    const picked = await dialog.showOpenDialog(window!, { properties: ["openFile"] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const state = await checkRuntime({ userDataDir: paths.data, condaPath: picked.filePaths[0] });
    if ("condaPath" in state && state.condaPath) settings.write({ condaPath: state.condaPath });
    runtimeState = state;
    return state;
  });
  handle("runtime:prepare", async (target: string = "python") => {
    if (target !== "python" && target !== "r") throw new Error("未知科研环境类型");
    if (preparation) throw new Error("正在准备科研环境");
    const job = new AbortController();
    preparation = job;
    try {
      await runtimeCheck?.catch(() => undefined);
      const state = await prepareRuntime({ ...runtimeOptions(), target, signal: job.signal, onProgress: message => window?.webContents.send("runtime:progress", message) });
      runtimeState = state;
      return state;
    } finally { preparation = undefined; }
  });
  handle("runtime:cancel", () => { preparation?.abort(); return { canceled: Boolean(preparation) }; });
  handle("runtime:installer", () => shell.openExternal(CONDA_INSTALLER_URL));

  handle("settings:get", () => settings.read());
  handle("settings:set", (patch: Record<string, unknown>) => {
    const next = settings.write(patch as any);
    if (typeof patch.theme === "string" && process.platform === "win32") window?.setTitleBarOverlay({ ...titleBarColors(), height: 38 });
    if (typeof patch.gatewayUrl === "string") client.setBaseUrl(patch.gatewayUrl);
    return next;
  });

  handle("citation:source", (sourceId: string) => client.request("GET", `/knowledge/v1/sources/${encodeURIComponent(sourceId)}`));
  handle("citation:chunk", (sourceId: string, chunkId: string) =>
    client.request(
      "GET",
      `/knowledge/v1/sources/${encodeURIComponent(sourceId)}/chunks/${encodeURIComponent(chunkId)}`,
    ),
  );
  handle("citation:open", async (url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error("只允许打开 http/https 链接");
    await shell.openExternal(url);
    return { ok: true };
  });

  handle("release:check", async () => {
    const platform = process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
    const latest = await client.request<any>("GET", `/release/v1/latest?platform=${platform}&channel=stable`);
    const current = app.getVersion();
    return { current, latest, updateAvailable: Boolean(latest?.version && latest.version !== current) };
  });

  // ---- admin console ----
  handle("admin:overview", () => client.request("GET", "/admin/v1/overview"));
  handle("admin:setIntegration", (name: string, value: string) =>
    client.request("POST", "/admin/v1/integrations", { name, value }),
  );
  handle("admin:audit", (limit: number) => client.request("GET", `/admin/v1/audit?limit=${limit}`));
  handle("admin:usage", () => client.request("GET", "/admin/v1/usage?days=14"));
  handle("admin:knowledge", () => client.request("GET", "/admin/v1/knowledge"));
  handle("admin:probe", () => client.request("POST", "/admin/v1/probe"));
  handle("admin:users", () => client.request("GET", "/account/v1/admin/users"));
  handle("admin:invite", (note: string) => client.request("POST", "/account/v1/invites", { note }));
  handle("admin:userStatus", (userId: string, status: string) =>
    client.request("POST", `/account/v1/admin/users/${encodeURIComponent(userId)}/status`, { status }),
  );

  // ---- account ----
  handle("account:recovery", (password: string) =>
    client.request("POST", "/account/v1/recovery/generate", { password }),
  );
  handle("app:saveText", async (defaultName: string, text: string) => {
    const picked = await dialog.showSaveDialog(window!, { defaultPath: defaultName });
    if (picked.canceled || !picked.filePath) return { saved: false };
    fs.writeFileSync(picked.filePath, text, { mode: 0o600 });
    return { saved: true, path: picked.filePath };
  });

  handle("account:password", (current: string, next: string) =>
    client.request("POST", "/account/v1/password", { current, new: next }),
  );

  // ---- guides + preferences (native Pi context file) ----
  handle("guides:list", () => {
    const dir = path.join(paths.workspace, "guides");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), "utf8").slice(0, 20000) }));
  });
  handle("prefs:apply", () => {
    const s = settings.read();
    const lines = [
      "# 用户偏好（由 CitrusScholar 生成，修改会覆盖）",
      "",
      `- 回答语言：${s.language}`,
      `- 回答篇幅：${s.answerLength}`,
      `- 输出格式：${s.outputFormat}`,
      `- 引用样式：${s.citationStyle}`,
      s.autoWeb ? "- 可以视需要主动联网检索。" : "- 只有用户明确要求公网检索、查找最新公开信息或读取指定网址时才使用公网工具。",
      s.autoKnowledge ? "- 可按需使用科研知识库。" : "- 没有明确请求时不自动使用科研知识库。",
      s.citationStyle === "footnote" ? "- 只引用实际取得的证据，采用脚注样式。" : "- 只引用实际取得的证据，编号形如 [1][2]，不要输出内部 ID。",
      "- 检索式优先使用领域英文学术表述。",
    ];
    const file = path.join(paths.piAgent, "AGENTS.md");
    fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
    return { written: file };
  });

  handle("app:info", () => ({
    version: app.getVersion(),
    python: process.env.CITRUS_PYTHON ?? "",
    dataDir: paths.data,
    gateway: client.base,
    user: currentUser,
    platform: process.platform,
  }));
}

app.whenReady().then(async () => {
  if (!initialStorage) {
    const previous = fs.existsSync(path.join(defaultStorage(), "conversations.json"));
    const decision = await dialog.showMessageBox({
      type: "question", title: "CitrusScholar · 本地数据目录", message: "选择科研工作台的本地数据存放位置",
      detail: previous
        ? "检测到已有数据。使用当前目录会保留会话和资料。选其他位置会打开独立工作区，不会搬动旧数据。"
        : "会话、资料库、附件和生成成果保存在该目录下的 CitrusScholarData 文件夹。选择其他磁盘不会改变软件安装位置。",
      buttons: [previous ? "保留当前目录" : "使用默认目录", "选择其他目录"], defaultId: 0, cancelId: 0,
    });
    if (decision.response === 1) {
      const selected = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
      if (selected.filePaths[0] && !selected.canceled) {
        try {
          const next = selectStorage(selected.filePaths[0]);
          if (next !== paths.data) { app.relaunch(); app.quit(); return; }
        } catch (error) {
          await dialog.showMessageBox({ type: "error", message: "无法使用所选目录，本次将保留默认目录。", detail: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    if (!configuredStorage()) selectStorage();
  }

  void probeRuntime().catch(() => undefined);
  seedSkills();
  seedGuides();
  registerIpc();
  await library.init();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  diagnostics.flush();
  kernel?.disposeAll();
});
