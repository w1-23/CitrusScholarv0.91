import type { Usage } from "./conversation-state.js";
import type {
  AppSettings,
  Citation,
  Conversation,
  LibraryFile,
  Quota,
  Result,
  User,
} from "./types.js";

const bridge = (window as any).citrus;

async function call<T>(fn: () => Promise<Result<T>>): Promise<T> {
  const result = await fn();
  if (!result?.ok) {
    const error = result?.error ?? { code: "unknown", message: "操作失败" };
    const failure = new Error(error.message) as Error & { code?: string; detail?: unknown };
    failure.code = error.code;
    failure.detail = error.detail;
    throw failure;
  }
  return result.data as T;
}

export interface DiagnosticEvent {
  sequence: number; offsetMs: number | null; type: string;
  lane: 'turn'|'assistant'|'thinking'|'tool'|'system';
  run?: string; turn?: string; call?: string; parentCall?: string; message?: string; block?: number;
  role?: 'user'|'assistant'; timing?: 'legacy'|'observed';
  tool?: string; status?: string; durationMs?: number; resultCount?: number;
}
export interface SessionDiagnostic {
  version: 1 | 2; session: string; source: 'live'|'history'; events: DiagnosticEvent[]; dropped: number;
  originMs?: number; observedAtMs?: number;
  usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; totalTokens?: number };
}

export interface DiagnosticDetail { text?: string; data?: Record<string, unknown>; }

export interface RuntimeStatus {
  state: 'ready' | 'conda-missing' | 'environment-missing' | 'error';
  message: string;
  condaPath?: string;
  installerUrl?: string;
  capabilities?: { python: boolean; r: boolean };
  canPrepareR?: boolean;
}

export interface HistoryItem {
  role: string;
  text: string;
  at?: number;
}

export interface AppInfo {
  version: string;
  dataDir: string;
  gateway: string;
  user: User | null;
  platform: string;
}

export const api = {
  available: Boolean(bridge),
  window: {
    zoom: (action: 'in' | 'out' | 'reset') => call<void>(() => bridge.window.zoom(action)),
    edit: (action: 'cut' | 'copy' | 'paste' | 'selectAll') => call<void>(() => bridge.window.edit(action)),
  },
  login: (username: string, password: string) =>
    call<{ user: User; expires_at: number }>(() => bridge.auth.login(username, password)),
  register: (username: string, password: string, invite: string) =>
    call<{ user: User }>(() => bridge.auth.register(username, password, invite)),
  me: () => call<{ user: User; quota: Quota }>(() => bridge.auth.me()),
  logout: () => call<{ ok: boolean }>(() => bridge.auth.logout()),
  listConversations: () => call<Conversation[]>(() => bridge.chat.list()),
  createConversation: (projectId?: string) => call<Conversation>(() => bridge.chat.create(projectId)),
  openConversation: (id: string) => call<Conversation>(() => bridge.chat.open(id)),
  history: (id: string) => call<HistoryItem[]>(() => bridge.chat.history(id)),
  send: (id: string, text: string, ids: string[] = [], scene = "", delivery: "steer"|"followUp" = "followUp", submissionId?: string, displayText?: string) => call<{ accepted: boolean; submissionId?: string }>(() => bridge.chat.send(id, text, ids, scene, delivery, submissionId, displayText)),
  abort: (id: string) => call<unknown>(() => bridge.chat.abort(id)),
  requestPage: (id: string, before?: number) => call<{requests: NonNullable<Usage['requests']>; requestCount: number; nextBefore: number | null}>(() => bridge.chat.requestPage(id,before)),
  markArtifact: (id: string, turnId: string, fileId: string, delivery: boolean) => call<LibraryFile>(() => bridge.chat.markArtifact(id,turnId,fileId,delivery)),
  usage: (id: string) => call<Usage | null>(() => bridge.chat.usage(id)),
  onEvent: (handler: (event: any) => void) => bridge.chat.onEvent(handler),
  diagnostics: {
    read: (id: string) => call<SessionDiagnostic | null>(() => bridge.diagnostics.read(id)),
    detail: (id: string, sequence: number) => call<DiagnosticDetail | null>(() => bridge.diagnostics.detail(id, sequence)),
    export: (id: string) => call<{ status: 'saved'|'canceled'|'unavailable' }>(() => bridge.diagnostics.export(id)),
  },
  library: {
    list: () => call<LibraryFile[]>(() => bridge.library.list()),
    onRevision: (handler: (revision: number) => void): (() => void) => bridge.library.onRevision(handler),
    get: (id: string) => call<LibraryFile | null>(() => bridge.library.get(id)),
    saveAs: (id: string) => call<unknown>(() => bridge.library.saveAs(id)),
    onDrop: (handler: (importFiles: () => Promise<LibraryFile[]>) => void): (() => void) =>
      bridge.library.onDrop((importFiles: () => Promise<Result<LibraryFile[]>>) => handler(() => call(importFiles))),
    add: (kind: "attachment" | "artifact") => call<LibraryFile[]>(() => bridge.library.add(kind)),
    remove: (id: string, deleteFile: boolean) => call<{ ok: boolean }>(() => bridge.library.remove(id, deleteFile)),
    open: (id: string) => call<unknown>(() => bridge.library.open(id)),
    preview: (id: string, thumbnail = false) => call<any>(() => bridge.library.preview(id, thumbnail)),
    reveal: (id: string) => call<{ ok: boolean }>(() => bridge.library.reveal(id)),
    sync: (sessionId: string) => call<LibraryFile[]>(() => bridge.library.sync(sessionId)),
  },
  project: {
    list: () => call<any[]>(() => bridge.project.list()), select: () => call<any>(() => bridge.project.select()),
    update: (id: string, patch: unknown) => call<any>(() => bridge.project.update(id,patch)),
    check: (id: string) => call<any>(() => bridge.project.check(id)),
    prepare: (id: string, restore: boolean) => call<any>(() => bridge.project.prepare(id,restore)),
    cancel: (id: string) => call<void>(() => bridge.project.cancel(id)),
    onProgress: (handler: (progress:{id:string;message:string})=>void): (()=>void) => bridge.project.onProgress(handler),
  },
  runtime: {
    check: () => call<RuntimeStatus>(() => bridge.runtime.check()),
    choose: () => call<RuntimeStatus | null>(() => bridge.runtime.choose()),
    prepare: (target: "python" | "r" = "python") => call<RuntimeStatus>(() => bridge.runtime.prepare(target)),
    cancel: () => call<{ canceled: boolean }>(() => bridge.runtime.cancel()),
    openInstaller: () => call<void>(() => bridge.runtime.openInstaller()),
    onProgress: (handler: (message: string) => void): (() => void) => bridge.runtime.onProgress(handler),
  },
  settings: {
    get: () => call<AppSettings>(() => bridge.settings.get()),
    set: (patch: Record<string, unknown>) => call<AppSettings>(() => bridge.settings.set(patch)),
  },
  citation: {
    source: (sourceId: string) => call<Record<string, unknown>>(() => bridge.citation.source(sourceId)),
    chunk: (sourceId: string, chunkId: string) =>
      call<Record<string, unknown>>(() => bridge.citation.chunk(sourceId, chunkId)),
    openExternal: (url: string) => call<{ ok: boolean }>(() => bridge.citation.openExternal(url)),
  },
  admin: {
    overview: () => call<any>(() => bridge.admin.overview()),
    setIntegration: (name: string, value: string) => call<any>(() => bridge.admin.setIntegration(name, value)),
    audit: (limit = 50) => call<{ records: any[] }>(() => bridge.admin.audit(limit)),
    usage: () => call<{ days: any[] }>(() => bridge.admin.usage()),
    knowledge: () => call<any>(() => bridge.admin.knowledge()),
    probe: () => call<any>(() => bridge.admin.probe()),
    users: () => call<{ users: any[] }>(() => bridge.admin.users()),
    invite: (note: string) => call<{ invite: string }>(() => bridge.admin.invite(note)),
    userStatus: (userId: string, status: string) => call<{ ok: boolean }>(() => bridge.admin.userStatus(userId, status)),
  },
  account: {
    changePassword: (current: string, next: string) => call<{ ok: boolean }>(() => bridge.account.changePassword(current, next)),
    recovery: (password: string) => call<{ codes: string[]; note: string }>(() => bridge.account.recovery(password)),
  },
  guides: {
    list: () => call<Array<{ name: string; text: string }>>(() => bridge.guides.list()),
  },
  prefs: {
    apply: () => call<{ written: string }>(() => bridge.prefs.apply()),
  },
  info: () => call<AppInfo>(() => bridge.app.info()),
  saveText: (name: string, text: string) => call<{ saved: boolean; path?: string }>(() => bridge.app.saveText(name, text)),
  checkUpdate: () =>
    call<{ current: string; latest: any; updateAvailable: boolean }>(() => bridge.app.checkUpdate()),
};

export type { Citation };
