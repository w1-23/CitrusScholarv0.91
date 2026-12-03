import { createHmac, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HistoryItem, KernelEvent } from "./pi/event-projection.js";

const MAX_EVENTS = 1_200;
const MAX_FILES = 48;
const MAX_CACHED = 8;
const MAX_BYTES = 512 * 1024;
const OPAQUE = /^[a-f0-9]{24}$/;
const LOG_FILE = /^[a-f0-9]{24}\.json$/;
const TEMP_FILE = /^[a-f0-9]{24}\.json\.[a-f0-9-]{36}\.tmp$/;
const PUBLIC_TOOLS = new Set(["read", "write", "edit", "bash", "grep", "find", "ls", "knowledge_search", "source_read", "web_search", "web_browse", "academic_search"]);
const LANES = {
  run_start: "turn", turn_start: "turn", turn_end: "turn", done: "turn",
  message_start: "assistant", message_end: "assistant", delta: "assistant", thinking: "thinking",
  text_start: "assistant", text_end: "assistant", thinking_start: "thinking", thinking_end: "thinking",
  tool_start: "tool", tool_end: "tool", queue: "system", status: "system", error: "system", usage: "system", compaction: "system",
  user_observed: "turn", assistant_observed: "assistant", thinking_observed: "thinking", tool_observed: "tool",
} as const;
const STATUSES = new Set(["started", "completed", "failed", "aborted"]);

type EventType = keyof typeof LANES;
type EventStatus = "started" | "completed" | "failed" | "aborted";
interface DiagnosticEvent {
  sequence: number;
  offsetMs: number | null;
  timing?: "legacy" | "observed";
  type: EventType;
  lane: (typeof LANES)[EventType];
  run?: string;
  turn?: string;
  call?: string;
  parentCall?: string;
  message?: string;
  block?: number;
  role?: "user" | "assistant";
  tool?: string;
  status?: EventStatus;
  durationMs?: number;
  resultCount?: number;
}
interface DiagnosticUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
}
export interface DiagnosticTimeline {
  version: 2;
  originMs?: number;
  observedAtMs?: number;
  session: string;
  source: "live" | "history";
  events: DiagnosticEvent[];
  dropped: number;
  usage?: DiagnosticUsage;
}
export interface DiagnosticDetail { text?: string; data?: Record<string, unknown>; }
interface Stored extends DiagnosticTimeline {
  origin: number;
  seen: Set<string>;
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function timestamp(value: unknown): number | undefined {
  const n = number(value);
  return n !== undefined && n > 0 && n <= 8_640_000_000_000_000 ? n : undefined;
}
function tokenUsage(value: unknown): DiagnosticUsage | undefined {
  const entry = object(value);
  const usage: DiagnosticUsage = {};
  for (const [key, field] of [["inputTokens", "input"], ["outputTokens", "output"], ["cacheReadTokens", "cacheRead"], ["cacheWriteTokens", "cacheWrite"], ["totalTokens", "total"]] as const) {
    const n = number(entry[field]);
    if (n !== undefined) usage[key] = n;
  }
  return Object.keys(usage).length ? usage : undefined;
}
function eventType(value: unknown): EventType | undefined {
  return typeof value === "string" && Object.hasOwn(LANES, value) ? value as EventType : undefined;
}
function publicTool(value: unknown): string | undefined {
  return typeof value === "string" && PUBLIC_TOOLS.has(value) ? value : undefined;
}
function restoreEvent(value: unknown, version: 1 | 2): DiagnosticEvent | undefined {
  const raw = object(value);
  const type = eventType(raw.type);
  const sequence = number(raw.sequence);
  const offsetMs = raw.offsetMs === null && version === 2 ? null : typeof raw.offsetMs === "number" && Number.isSafeInteger(raw.offsetMs) ? raw.offsetMs : undefined;
  if (!type || !sequence || offsetMs === undefined) return;
  const timing = version === 1 || raw.timing === "legacy" ? "legacy" : raw.timing === "observed" ? "observed" : undefined;
  const out: DiagnosticEvent = { sequence, offsetMs, type, lane: LANES[type], timing };
  for (const key of ["run", "turn", "call", "parentCall", "message"] as const) {
    const id = raw[key];
    if (typeof id === "string" && OPAQUE.test(id)) out[key] = id;
  }
  if (typeof raw.status === "string" && STATUSES.has(raw.status)) out.status = raw.status as EventStatus;
  if (raw.role === "user" || raw.role === "assistant") { out.role = raw.role; if (out.role === "user") out.lane = "turn"; }
  const tool = publicTool(raw.tool), duration = number(raw.durationMs), block = number(raw.block);
  if (tool) out.tool = tool;
  if (duration !== undefined) out.durationMs = duration;
  const resultCount = number(raw.resultCount);
  if (resultCount !== undefined && resultCount <= 20 && (tool === "web_search" || tool === "web_browse")) out.resultCount = resultCount;
  if (block !== undefined) out.block = block;
  return out;
}
function streamKey(event: DiagnosticEvent): string | undefined {
  if ((event.type === "delta" || event.type === "thinking") && event.message) return `${event.type}/${event.message}/${event.block ?? 0}`;
}
function statusFor(type: EventType, detail: Record<string, unknown>): EventStatus | undefined {
  switch (type) {
    case "run_start": case "turn_start": case "message_start": case "tool_start": case "text_start": case "thinking_start": return "started";
    case "message_end": case "text_end": case "thinking_end": return "completed";
    case "turn_end": return detail.stopReason === "aborted" || detail.stopReason === "interrupted" ? "aborted" : detail.stopReason === "error" ? "failed" : "completed";
    case "done": return detail.aborted === true ? "aborted" : detail.failed === true ? "failed" : "completed";
    case "tool_end": return detail.interrupted === true ? "aborted" : detail.ok === true ? "completed" : detail.ok === false ? "failed" : undefined;
    case "error": return "failed";
    case "compaction": return detail.phase === "start" ? "started" : detail.phase === "end" ? "completed" : undefined;
  }
}
function empty(session: string, source: DiagnosticTimeline["source"], origin: number): Stored {
  return { version: 2, session, source, events: [], dropped: 0, origin, seen: new Set() };
}
function snapshot(log: Stored, stats: unknown, coordinates = false): DiagnosticTimeline {
  const { version, session, source, events, dropped } = log;
  const usage = tokenUsage(stats);
  return { version, session, source, events: [...events], dropped, ...(usage && { usage }),
    ...(coordinates && { ...(log.origin > 0 && { originMs: log.origin }), observedAtMs: Date.now() }) };
}

/** Local metadata-only recorder. No projected text, arguments, results, raw IDs, or URLs are copied. */
export class SessionDiagnostics {
  private secret?: Buffer;
  private readonly loaded = new Map<string, Stored>();
  private readonly dirty = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private pruned = false;

  constructor(private readonly dir: string) {}

  private tag(scope: readonly string[]): string {
    if (!this.secret) {
      const file = path.join(this.dir, ".id-key");
      const read = () => {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size !== 32) throw new Error("Invalid diagnostic ID key");
        return fs.readFileSync(file);
      };
      try { this.secret = read(); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        const key = randomBytes(32);
        try { fs.writeFileSync(file, key, { flag: "wx", mode: 0o600 }); this.secret = key; }
        catch (writeError) {
          if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError;
          this.secret = read();
        }
      }
    }
    return createHmac("sha256", this.secret).update(JSON.stringify(scope)).digest("hex").slice(0, 24);
  }

  private identities(session: string, source: Pick<KernelEvent, "runId" | "turnId" | "messageId" | "toolCallId" | "parentToolCallId">) {
    const valid = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 512;
    const run = valid(source.runId) ? this.tag([session, "run", source.runId]) : undefined;
    const turn = valid(source.turnId) ? this.tag([session, "turn", source.turnId]) : undefined;
    const message = valid(source.messageId) ? this.tag([session, "message", source.messageId]) : undefined;
    const call = valid(source.toolCallId) ? this.tag([session, "call", turn ?? run ?? "", source.toolCallId]) : undefined;
    const parentCall = valid(source.parentToolCallId) ? this.tag([session, "call", turn ?? run ?? "", source.parentToolCallId]) : undefined;
    return { run, turn, message, call, parentCall };
  }

  private load(session: string): Stored | undefined {
    const cached = this.loaded.get(session);
    if (cached) { this.loaded.delete(session); this.loaded.set(session, cached); return cached; }
    const file = path.join(this.dir, `${session}.json`);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_BYTES) return;
      const raw = object(JSON.parse(fs.readFileSync(file, "utf8")));
      const origin = timestamp(raw.origin) ?? (raw.version === 2 && raw.origin === 0 ? 0 : undefined);
      if ((raw.version !== 1 && raw.version !== 2) || raw.session !== session || raw.source !== "live" || origin === undefined || !Array.isArray(raw.events) || raw.events.length > MAX_EVENTS) return;
      const log = empty(session, "live", origin);
      log.dropped = number(raw.dropped) ?? 0;
      for (const row of raw.events) {
        const event = restoreEvent(row, raw.version);
        const previous = log.events.at(-1);
        if (!event || (previous && previous.sequence >= event.sequence)) return;
        this.push(log, event);
      }
      if (!log.events.length) return;
      this.cache(log);
      return log;
    } catch { return; }
  }

  private cache(log: Stored): void {
    if (this.loaded.size >= MAX_CACHED) {
      this.flush();
      const oldest = this.loaded.keys().next().value;
      if (oldest) this.loaded.delete(oldest);
    }
    this.loaded.set(log.session, log);
  }

  private push(log: Stored, event: DiagnosticEvent): void {
    const key = streamKey(event);
    if (key) log.seen.add(key);
    log.events.push(event);
    if (log.events.length > MAX_EVENTS) {
      const evicted = streamKey(log.events.shift()!);
      if (evicted) log.seen.delete(evicted);
      log.dropped++;
    }
  }

  record(event: KernelEvent): void {
    const type = eventType(event.type);
    const at = event.timingUnknown ? undefined : timestamp(event.at);
    if (!type) return;
    const session = this.tag(["session", event.conversationId]);
    const log = this.load(session) ?? empty(session, "live", at ?? 0);
    if (at !== undefined && !log.origin) log.origin = at;
    const previous = log.events.at(-1);
    const details = object(event.detail);
    const web = object(object(details.result).details).web;
    const webCount = event.type === "tool_end" && details.ok === true && ["web_search", "web_browse"].includes(event.tool ?? "") ? (Array.isArray(web) ? Math.min(web.length,20) : 0) : undefined;
    // Read only specific scalar metadata. In particular, tool_start detail is an argument preview.
    const role = type === "message_start" || type === "message_end"
      ? details.role === "user" || details.role === "assistant" ? details.role : undefined : undefined;
    const safe: DiagnosticEvent = {
      type, lane: role === "user" ? "turn" : LANES[type], role,
      sequence: (previous?.sequence ?? 0) + 1,
      offsetMs: at === undefined ? null : at - log.origin,
      ...this.identities(session, event), tool: publicTool(event.tool), status: statusFor(type, details),
      resultCount: webCount, block: number(event.contentIndex), durationMs: type === "tool_end" ? number(details.durationMs) : undefined,
    };
    const key = streamKey(safe);
    if (key && log.seen.has(key)) return;
    this.push(log, safe);
    if (!this.loaded.has(session)) this.cache(log);
    this.dirty.add(session);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), 500);
      this.timer.unref();
    }
  }

  read(id: string, history: () => HistoryItem[], stats: unknown, options?: { coordinates?: boolean }): DiagnosticTimeline | null {
    const session = this.tag(["session", id]);
    const log = this.load(session) ?? this.fromHistory(session, history());
    return log ? snapshot(log, stats, options?.coordinates) : null;
  }

  private fromHistory(session: string, rows: HistoryItem[]): Stored | undefined {
    let log: Stored | undefined;
    for (const row of rows) {
      const type = row.role === "user" ? "user_observed" : row.role === "assistant" ? "assistant_observed"
        : row.role === "thinking" ? "thinking_observed" : row.role === "tool" ? "tool_observed" : undefined;
      if (!type) continue;
      const detail = type === "tool_observed" ? object(row.detail) : {};
      const start = timestamp(detail.diagnosticAt);
      const end = timestamp(detail.diagnosticEndAt);
      const durationMs = number(detail.durationMs);
      log ??= empty(session, "history", 0);
      const item = { lane: LANES[type], ...this.identities(session, row), block: number(row.contentIndex), tool: publicTool(row.tool), timing: "observed" as const };
      const append = (event: EventType, at: number | undefined, status?: EventStatus, duration?: number) => {
        if (at !== undefined && !log!.origin) log!.origin = at;
        this.push(log!, { ...item, type: event, sequence: (log!.events.at(-1)?.sequence ?? 0) + 1,
          offsetMs: at === undefined ? null : at - log!.origin, status, durationMs: duration });
      };
      if (type === "tool_observed" && (start !== undefined || end !== undefined)) {
        if (start !== undefined) append("tool_start", start, "started");
        if (end !== undefined) append("tool_end", end, detail.ok === true ? "completed" : detail.ok === false ? "failed" : undefined, durationMs);
      } else {
        // An assistant envelope timestamp is not the start of each content block.
        append(type, type === "user_observed" ? timestamp(row.at) : undefined);
      }
    }
    return log;
  }

  /** Resolve previews from existing local history only; never include them in exports or storage. */
  detail(id: string, history: () => HistoryItem[], sequence: number): DiagnosticDetail | null {
    if (!Number.isSafeInteger(sequence) || sequence < 1) return null;
    const session = this.tag(["session", id]);
    let log = this.load(session);
    let rows: HistoryItem[] | undefined;
    if (!log) log = this.fromHistory(session, rows = history());
    const event = log?.events.find((row) => row.sequence === sequence);
    if (!event || event.lane === "thinking" || event.lane === "system") return null;
    const role = event.lane === "tool" ? "tool" : event.role ?? (event.type === "user_observed" ? "user" : event.lane === "assistant" ? "assistant" : undefined);
    if (!role) return null;
    const candidates = (rows ?? history()).filter((row) => {
      if (row.role !== role) return false;
      const identity = this.identities(session, row);
      return role === "tool" ? event.call !== undefined && identity.call === event.call
        : event.message !== undefined && identity.message === event.message && (event.block == null || row.contentIndex === event.block);
    });
    if (role === "tool") {
      const local = candidates[0];
      if (!local) return null;
      const detail = object(local.detail);
      const args = object(detail.args);
      const result = object(detail.result);
      const data: Record<string, unknown> = {};
      if (event.type !== "tool_end") {
        const allowed: Record<string, unknown> = {};
        for (const key of ["offset", "limit", "max_chars"]) {
          const n = number(args[key]);
          if (n !== undefined) allowed[key] = n;
        }
        if (args.redacted === true || Object.keys(args).some((key) => !(key in allowed))) allowed.redacted = true;
        if (Object.keys(allowed).length) data.arguments = allowed;
      }
      if (event.type !== "tool_start") {
        if (typeof detail.ok === "boolean") data.ok = detail.ok;
        if (typeof result.redacted === "boolean") data.redacted = result.redacted;
        if (event.resultCount != null) data.resultCount = event.resultCount;
      }
      return Object.keys(data).length ? { data } : null;
    }
    const text = candidates.slice(0, 20).map(row => row.text.slice(0, 32_768)).join("\n").slice(0, 32_768)
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/gi, "[REDACTED]")
      .replace(/\b(?:Bearer +[\w.~+\/=-]+|sk[-_][\w-]{8,}|(?:gh[pousr]_|github_pat_)[\w]+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/gi, "[REDACTED]")
      .replace(/((?:api[-_ ]?key|access[-_ ]?token|auth[-_ ]?token|token|authorization|password|passwd|secret|cookie|credential)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi, "$1[REDACTED]")
      .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@");
    return text ? { text } : null;
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    let prune = !this.pruned;
    for (const session of this.dirty) {
      const log = this.loaded.get(session);
      if (!log) continue;
      const file = path.join(this.dir, `${session}.json`);
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        const data = JSON.stringify({ ...snapshot(log, null), origin: log.origin });
        if (Buffer.byteLength(data) > MAX_BYTES) continue;
        prune ||= !fs.existsSync(file);
        fs.writeFileSync(temp, data, { mode: 0o600, flag: "wx" });
        fs.renameSync(temp, file);
      } catch { /* Never break chat or expose filesystem errors from diagnostics. */ }
      finally { try { fs.unlinkSync(temp); } catch { /* Not written or already replaced. */ } }
    }
    this.dirty.clear();
    if (!prune) return;
    try {
      const files = fs.readdirSync(this.dir, { withFileTypes: true }).flatMap(entry => {
        if (!entry.isFile() || (!LOG_FILE.test(entry.name) && !TEMP_FILE.test(entry.name))) return [];
        const file = path.join(this.dir, entry.name);
        const at = fs.statSync(file).mtimeMs;
        if (LOG_FILE.test(entry.name)) return [{ file, at }];
        if (Date.now() - at > 86_400_000) fs.unlinkSync(file);
        return [];
      });
      files.sort((a, b) => b.at - a.at);
      for (const { file } of files.slice(MAX_FILES)) fs.unlinkSync(file);
      this.pruned = true;
    } catch { /* The next flush will retry pruning. */ }
  }
}
