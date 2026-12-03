import type { DiagnosticEvent, SessionDiagnostic } from '../lib/bridge.js';

export const traceLanes = ['user', 'assistant', 'thinking', 'tool', 'system'] as const;
export type TraceLane = typeof traceLanes[number];
export interface TraceMark {
  key: string; event: DiagnosticEvent; lane: TraceLane; start: number; end?: number;
  members: readonly number[]; timing: 'point'|'interval'|'inferred'|'open'|'incomplete';
}
export interface TraceRange { start: number; end: number }
export interface TraceSlot { mark: TraceMark; row: number; cluster?: TraceMark[]; left: number; right: number }

export const sortedTrace = (events: readonly DiagnosticEvent[]) => [...events].sort((a,b) => (
  a.offsetMs == null ? (b.offsetMs == null ? 0 : 1) : b.offsetMs == null ? -1 : a.offsetMs - b.offsetMs
) || a.sequence - b.sequence);

export function laneFor(event: DiagnosticEvent): TraceLane {
  if (event.role === 'user' || event.type === 'user_observed') return 'user';
  return event.lane === 'turn' ? 'system' : event.lane;
}

export function traceRuns(events: readonly DiagnosticEvent[]) {
  const runs = new Map<string, DiagnosticEvent[]>();
  for (const event of events) {
    const key = event.run ?? '';
    const group = runs.get(key);
    if (group) group.push(event);
    else runs.set(key, [event]);
  }
  return Array.from(runs, ([id, rows]) => ({ id, rows: sortedTrace(rows) }));
}

function spanIdentity(event: DiagnosticEvent) {
  if (event.type === 'tool_start' || event.type === 'tool_end') return event.call && `tool:${event.call}`;
  if (!event.message || event.block == null) return undefined;
  if (event.type === 'thinking_start' || event.type === 'thinking_end') return `thinking:${event.message}:${event.block}`;
  if (event.type === 'text_start' || event.type === 'text_end') return `text:${event.message}:${event.block}`;
  return undefined;
}

export function buildTrace(events: readonly DiagnosticEvent[], observedOffset: number | undefined, running: boolean) {
  const points: TraceMark[] = [];
  const starts = new Map<string, DiagnosticEvent>();
  const finished = new Set(events.filter(e=>e.type === 'done' && e.run).map(e=>e.run));
  const finishedTurns = new Set(events.filter(e=>e.type === 'turn_end' && e.turn).map(e=>e.turn));
  const point = (event: DiagnosticEvent) => {
    if (event.offsetMs == null) return;
    points.push({ key: `event-${event.sequence}`, event, lane: laneFor(event), start: event.offsetMs, members: [event.sequence], timing: 'point' });
  };
  for (const event of [...events].sort((a,b)=>a.sequence-b.sequence)) {
    const key = spanIdentity(event);
    if (!key || event.timing === 'legacy') { point(event); continue; }
    if (event.type.endsWith('_start')) {
      const previous = starts.get(key);
      if (previous) point(previous);
      starts.set(key,event);
      continue;
    }
    const start = starts.get(key);
    starts.delete(key);
    const end = event.offsetMs;
    const measuredStart = start?.offsetMs;
    // Only SDK tool duration supports reconstruction. No inferred text/thinking spans.
    const inferred = measuredStart == null && event.type === 'tool_end' && end != null && event.durationMs != null;
    const from = measuredStart ?? (inferred ? end! - event.durationMs! : undefined);
    if (from !== undefined && end != null && from <= end) {
      points.push({ key: `span-${event.sequence}`, event, lane: laneFor(event), start: from, end,
        members: start ? [start.sequence,event.sequence] : [event.sequence], timing: inferred ? 'inferred' : 'interval' });
    } else {
      if (start?.offsetMs != null) points.push({ key: `event-${start.sequence}`, event: start, lane:laneFor(start), start:start.offsetMs, members:[start.sequence,event.sequence], timing: 'incomplete' });
      point(event);
    }
  }
  for (const event of starts.values()) {
    if (event.offsetMs == null) continue;
    const open = running && !finished.has(event.run) && !finishedTurns.has(event.turn);
    const now = open && observedOffset != null && observedOffset >= event.offsetMs ? observedOffset : undefined;
    points.push({ key:`event-${event.sequence}`, event, lane:laneFor(event), start:event.offsetMs, end:now,
      members:[event.sequence], timing:open?'open':'incomplete' });
  }
  const range: TraceRange = { start: Infinity, end: -Infinity };
  for (const mark of points) { range.start = Math.min(range.start,mark.start); range.end = Math.max(range.end,mark.end ?? mark.start); }
  if (!Number.isFinite(range.start)) return { marks: points, range: null };
  if (range.start === range.end) range.end = range.start + 1;
  return { marks: points.sort((a,b)=>a.start-b.start || a.event.sequence-b.event.sequence), range };
}

export function visibleTrace(marks: readonly TraceMark[], range: TraceRange, width: number) {
  const minimum = 8 / Math.max(8,width);
  const span = Math.max(1e-6,range.end-range.start);
  const lanes = new Map<TraceLane, { slots: TraceSlot[]; ends: number[] }>(traceLanes.map(x=>[x,{slots:[],ends:[]}]));
  for (const mark of marks) {
    if (mark.start > range.end || (mark.end ?? mark.start) < range.start) continue;
    const norm = (n:number) => Math.min(1,Math.max(0,(n-range.start)/span));
    const left = Math.min(1-minimum,norm(mark.start));
    const right = Math.max(left+minimum,norm(mark.end ?? mark.start));
    const lane = lanes.get(mark.lane)!;
    const available = lane.ends.findIndex(end=>end+minimum/3<=left);
    if (available >= 0 || lane.ends.length < 4) {
      const row = available < 0 ? lane.ends.length : available;
      lane.ends[row] = right;
      lane.slots.push({ mark, row, left, right });
    } else {
      // Dense overlaps share an interactive cluster; each original mark remains inspectable.
      const row = lane.ends.length - 1;
      let index = lane.slots.length - 1;
      while (lane.slots[index].row !== row) index--;
      const last = lane.slots[index];
      last.right = Math.max(last.right,right);
      lane.ends[row] = last.right;
      (last.cluster ??= [last.mark]).push(mark);
    }
  }
  return lanes;
}

export function scopeCoordinates(data: SessionDiagnostic | null) {
  return data?.originMs != null && data.observedAtMs != null ? data.observedAtMs - data.originMs : undefined;
}
