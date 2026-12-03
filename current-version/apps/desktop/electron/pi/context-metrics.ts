import { estimateTokens, type AgentSession, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { ContextBreakdown, ContextItem, RequestPage } from '../../src/lib/context-types.js';

type Branch = ReturnType<AgentSession['sessionManager']['getBranch']>;
type Message = Parameters<typeof estimateTokens>[0];
type RequestSample = { id: string; number: number; input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
const LIMIT = 64;
const snapshots = new WeakMap<AgentSession['sessionManager'], ContextBreakdown>();
const number = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Only provider-reported usage persisted in the native Pi session belongs in this series. */
export function requestPage(branch: Branch, before?: number): RequestPage<RequestSample> {
  let count = 0;
  const requests: RequestSample[] = [];
  const upper = before === undefined ? Infinity : Math.max(1, number(before));
  for (const entry of branch) {
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role !== 'assistant' || message.stopReason === 'aborted' || message.stopReason === 'error' || !message.usage) continue;
    const { usage } = message;
    const input = number(usage.input), output = number(usage.output), cacheRead = number(usage.cacheRead), cacheWrite = number(usage.cacheWrite);
    const total = number(usage.totalTokens) || input + output + cacheRead + cacheWrite;
    if (!total) continue;
    if (++count >= upper) continue;
    requests.push({ id: entry.id, number: count, input, output, cacheRead, cacheWrite, total });
    if (requests.length > LIMIT) requests.shift();
  }
  return { requests, requestCount: count, nextBefore: (requests[0]?.number ?? 1) > 1 ? requests[0].number : null };
}
export function requestSamples(branch: Branch) {
  const { requests, requestCount } = requestPage(branch);
  return { requests, requestCount };
}

function toolName(value: unknown) {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,72}$/.test(value) ? value : undefined;
}
function estimate(message: Message) {
  try { return number(estimateTokens(message)); } catch { return 0; }
}

/** Never retain or return the actual message, prompt or tool schema. */
export function contextItems(messages: readonly Message[], branch: Branch): ContextItem[] {
  const rounds = new Map<number, number | null>();
  let ordinal = 0;
  for (const row of branch) {
    if (row.type !== 'message' || row.message.role !== 'user') continue;
    const at = row.message.timestamp;
    ordinal++;
    rounds.set(at, rounds.has(at) ? null : ordinal);
  }
  let round: number | undefined;
  const items: ContextItem[] = [];
  const add = (item: ContextItem) => { if (item.tokens > 0) items.push(item); };
  const occurrences = new Map<string, number>();
  for (const message of messages) {
    // Timestamp and role are metadata only. Occurrence disambiguates repeated timestamp/role pairs.
    const key = `${message.role}:${number(message.timestamp)}`;
    const i = occurrences.get(key) ?? 0;
    occurrences.set(key, i + 1);
    const id = `${key}:${i}`;
    if (message.role === 'user') round = rounds.get(message.timestamp) ?? undefined;
    if (message.role === 'system') {
      const sections = { ...message.sections };
      const { skills, project_context, ...promptSections } = sections;
      const base = estimate({ ...message, sections: promptSections, toolsAdded: undefined });
      add({ id: `${id}:prompt`, kind: 'system', label: 'prompt', tokens: base });
      const withSkills = estimate({ ...message, sections: { ...promptSections, skills }, toolsAdded: undefined });
      add({ id: `${id}:skills`, kind: 'skills', label: 'skills', tokens: Math.max(0, withSkills - base) });
      // Project context is a system-prompt section. It is not the attachment payload.
      const all = estimate({ ...message, toolsAdded: undefined });
      add({ id: `${id}:project`, kind: 'system', label: 'prompt', tokens: Math.max(0, all - withSkills) });
      continue;
    }
    const tokens = estimate(message);
    if (message.role === 'toolResult') {
      add({ id, kind: 'result', label: 'result', tool: toolName(message.toolName), round, tokens });
      continue;
    }
    if (message.role === 'compactionSummary' || message.role === 'branchSummary') {
      add({ id, kind: 'memory', label: 'memory', tokens });
      continue;
    }
    if (message.role === 'user') {
      const noImages = Array.isArray(message.content)
        ? estimate({ ...message, content: message.content.filter(block => block.type !== 'image') }) : tokens;
      add({ id, kind: 'conversation', label: 'user', round, tokens: noImages });
      add({ id: `${id}:images`, kind: 'file', label: 'image', round, tokens: Math.max(0, tokens - noImages) });
      continue;
    }
    if (message.role === 'assistant') add({ id, kind: 'conversation', label: 'assistant', round, tokens });
    else add({ id, kind: 'unknown', label: 'other', round, tokens });
  }
  return items;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function providerTools(payload: unknown) {
  const fields = record(payload);
  if (!Array.isArray(fields.messages)) return undefined;
  if (fields.tools === undefined) return [];
  if (!Array.isArray(fields.tools) || fields.tools.length > 512) return undefined;
  const rows: ContextItem[] = [];
  for (const [index, raw] of fields.tools.entries()) {
    const def = record(raw);
    const name = toolName(record(def.function).name);
    if (def.type !== 'function' || !name) return undefined;
    const serialized = JSON.stringify(def);
    rows.push({ id: `tool:${name}:${index}`, kind: 'tool', label: 'tool', tool: name, tokens: Math.ceil(serialized.length / 4) });
  }
  return rows;
}

function bounded(items: ContextItem[]) {
  const max = 1200;
  if (items.length <= max) return items;
  const rest = new Map<ContextItem['kind'], ContextItem>();
  for (const row of items.slice(0, -max + 8)) {
    const group = rest.get(row.kind) ?? { id: `earlier:${row.kind}`, kind: row.kind, label: 'other', tokens: 0, count: 0 };
    group.tokens += row.tokens;
    group.count = (group.count ?? 0) + (row.count ?? 1);
    rest.set(row.kind, group);
  }
  return [...rest.values(), ...items.slice(-max + 8)];
}

export function contextObserver(manager: AgentSession['sessionManager'], refresh: () => void) {
  return (pi: ExtensionAPI) => {
    pi.on('context_with_system', (event) => {
      snapshots.set(manager, { observedAt: Date.now(), items: bounded(contextItems(event.messages, manager.getBranch())), includesTools: false });
      refresh();
    });
    pi.on('before_provider_request', (event, ctx) => {
      const snapshot = snapshots.get(manager);
      if (!snapshot || snapshot.includesTools || ctx.model?.api !== 'openai-completions') return;
      const tools = providerTools(event.payload);
      if (!tools) return;
      snapshots.set(manager, { ...snapshot, items: bounded([...snapshot.items, ...tools]), includesTools: true });
      refresh();
    });
    pi.on('session_before_compact', () => { snapshots.delete(manager); });
  };
}

export function contextMetrics(session: AgentSession) {
  const usage = session.getContextUsage();
  const samples = requestSamples(session.sessionManager.getBranch());
  return { ...(usage ?? { tokens: null, contextWindow: 0 }), ...samples, breakdown: snapshots.get(session.sessionManager) };
}
