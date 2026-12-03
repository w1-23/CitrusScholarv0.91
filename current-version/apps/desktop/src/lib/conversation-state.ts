import type { Citation, LibraryFile } from './types.js';
import type { ResearchProcessItem, ResearchProcessState } from '../components/ResearchProcess.js';

export interface UiEvent {
  conversationId: string; seq?: number; at?: number; type: string; runId?: string; turnId?: string;
  messageId?: string; toolCallId?: string; contentIndex?: number; text?: string; tool?: string; detail?: any;
}
export interface HistoryRow {
  role: string; text: string; id?: string; at?: number; turnId?: string; messageId?: string; toolCallId?: string; contentIndex?: number; tool?: string; detail?: any;
}
export type Block = { id: string; kind: 'answer'; text: string } | { id: string; kind: 'process'; items: ResearchProcessItem[]; reasoning: string };
export interface WebSource { ref: string; url: string; title: string }
export interface Round { id: string; text: string; blocks: Block[]; citations: Citation[]; files: LibraryFile[]; attachments: LibraryFile[]; sources: WebSource[]; state: ResearchProcessState; error?: string; turnIds: string[] }
export interface ConversationState { rounds: Round[]; running: boolean; seq: number; version: number; queued: number; usage: Usage | null }
export interface RequestSample { id: string; number: number; input: number; output: number; cacheRead: number; cacheWrite: number; total: number }
export interface Usage { tokens: number | null; contextWindow: number; requests?: RequestSample[]; requestCount?: number; breakdown?: import('./context-types.js').ContextBreakdown }
export const EMPTY_SESSION: ConversationState = { rounds: [], running: false, seq: 0, version: 0, queued: 0, usage: null };
const newRound = (id: string, text: string): Round => ({ id, text, blocks: [], citations: [], files: [], attachments: [], sources: [], state: 'running', turnIds: [] });

function processBlock(round: Round, id: string, update: (block: Extract<Block,{kind:'process'}>) => void) {
  const last = round.blocks.at(-1);
  const block = last?.kind === 'process' ? { ...last, items: [...last.items] } : { kind: 'process' as const, id, items: [], reasoning: '' };
  update(block);
  if (last?.kind === 'process') round.blocks[round.blocks.length - 1] = block;
  else round.blocks.push(block);
}

function answerBlock(round: Round, id: string, text: string) {
  if (!text) return;
  const last = round.blocks.at(-1);
  if (last?.kind === 'answer' && last.id === id) round.blocks[round.blocks.length - 1] = { ...last, text: last.text + text };
  else round.blocks.push({ id, kind: 'answer', text });
}

function addCitations(round: Round, raw: unknown) {
  if (!Array.isArray(raw)) return;
  const rows = raw.filter((item): item is Citation => !!item && Number.isInteger(item.n) && typeof item.citation_id === 'string');
  round.citations = [...new Map([...round.citations, ...rows].map(item => [item.n, item])).values()];
}

export function reduceConversation(current: ConversationState, event: UiEvent): ConversationState {
  if (event.seq !== undefined && event.seq <= current.seq) return current;
  const next = { ...current, seq: event.seq ?? current.seq, version: current.version + 1 };
  const identifier = event.messageId ?? `${event.seq ?? next.version}`;
  const id = `${identifier}:${event.contentIndex ?? 0}`;
  if (event.type === 'usage' && event.detail) { next.usage = event.detail; return next; }
  if (event.type === 'queue') { next.queued = (event.detail?.followUp?.length ?? 0) + (event.detail?.steering?.length ?? 0); return next; }
  if (event.type === 'run_start' || event.type === 'turn_start') next.running = true;
  if (event.type === 'done') next.running = false;
  if (event.type === 'message_start' && event.detail?.role === 'user') {
    const prior = current.rounds.at(-1);
    const prefix = prior?.state === 'running' ? [...current.rounds.slice(0, -1), { ...prior, state: 'completed' as const }] : current.rounds;
    next.rounds = [...prefix, { ...newRound(identifier, (event.text ?? '').split('\n\n本轮本地附件（相对于会话目录）：')[0]), attachments: event.detail?.files ?? [], turnIds: event.turnId ? [event.turnId] : [] }];
    return next;
  }
  let index = current.rounds.length - 1;
  if (event.type === 'artifact' && event.turnId) {
    const owner = current.rounds.findIndex(round => round.turnIds.includes(event.turnId!));
    if (owner >= 0) index = owner;
  }
  if (index < 0) return next;
  const existing = current.rounds[index];
  const round = { ...existing, blocks: [...existing.blocks], turnIds: [...existing.turnIds] };
  if (event.turnId && !round.turnIds.includes(event.turnId)) round.turnIds.push(event.turnId);
  switch (event.type) {
    case 'delta': answerBlock(round, id, event.text ?? ''); break;
    case 'thinking': processBlock(round, `trace-${id}`, block => { block.reasoning += event.text ?? ''; }); break;
    case 'status': if (event.text) processBlock(round, `trace-${id}`, block => block.items.push({ kind: 'phase', id, label: event.text })); break;
    case 'tool_start': {
      const key = `${event.turnId ?? ''}:${event.toolCallId ?? id}`;
      processBlock(round, `trace-${id}`, block => block.items.push({ kind: 'tool', id: key, name: event.tool ?? 'tool', args: event.detail, status: 'running' }));
      break;
    }
    case 'tool_end': {
      const key = `${event.turnId ?? ''}:${event.toolCallId ?? id}`;
      const row = { kind: 'tool' as const, id: key, name: event.tool ?? 'tool', output: event.detail?.result?.summary, status: event.detail?.ok === true ? 'completed' as const : 'failed' as const, durationMs: event.detail?.durationMs };
      const owner = round.blocks.findIndex(block => block.kind === 'process' && block.items.some(item => item.id === key));
      const block = round.blocks[owner];
      if (block?.kind === 'process') round.blocks[owner] = { ...block, items: block.items.map(item => item.id === key ? { ...item, ...row } : item) };
      else processBlock(round, `trace-${id}`, current => current.items.push(row));
      addCitations(round, event.detail?.result?.details?.citations);
      const web = event.detail?.result?.details?.web;
      if (Array.isArray(web)) round.sources = [...new Map([...round.sources, ...web.filter((item): item is WebSource => typeof item?.title === 'string' && /^W[a-f0-9]{12}$/.test(item?.ref) && /^https?:\/\//.test(item?.url))].map(item => [item.ref,item])).values()];
      break;
    }
    case 'artifact': {
      const files = new Map(round.files.map(file => [file.id,file]));
      for (const file of (event.detail?.files ?? []) as LibraryFile[]) {
        const old = files.get(file.id);
        files.set(file.id, old?.artifactRole && !file.artifactRole ? { ...file, artifactRole: old.artifactRole, artifactLabel: old.artifactLabel, artifactTurnId: old.artifactTurnId } : file);
      }
      round.files = [...files.values()];
      break;
    }
    case 'done': round.state = event.detail?.aborted ? 'terminated' : event.detail?.failed ? 'failed' : 'completed'; break;
    case 'error': round.state = 'failed'; round.error = event.text; break;
  }
  next.rounds = [...current.rounds]; next.rounds[index] = round;
  return next;
}

export function restoreConversation(id: string, rows: HistoryRow[]): ConversationState {
  let state = EMPTY_SESSION;
  rows.forEach((row, index) => {
    const base: UiEvent = { conversationId: id, turnId: row.turnId, messageId: row.messageId ?? row.id ?? `history-${index}`, contentIndex: row.contentIndex, type: '', text: row.text, tool: row.tool, toolCallId: row.toolCallId };
    if (row.role === 'user') state = reduceConversation(state, { ...base, type: 'message_start', detail: { role: 'user', files: row.detail?.files } });
    else if (row.role === 'assistant') state = reduceConversation(state, { ...base, type: 'delta' });
    else if (row.role === 'thinking') state = reduceConversation(state, { ...base, type: 'thinking' });
    else if (row.role === 'tool') {
      state = reduceConversation(state, { ...base, type: 'tool_start', detail: row.detail?.args });
      if (typeof row.detail?.ok === 'boolean') state = reduceConversation(state, { ...base, type: 'tool_end', detail: row.detail });
    } else if (row.role === 'artifact') state = reduceConversation(state, { ...base, type: 'artifact', detail: row.detail });
  });
  return reduceConversation(state, { conversationId: id, type: 'done' });
}
