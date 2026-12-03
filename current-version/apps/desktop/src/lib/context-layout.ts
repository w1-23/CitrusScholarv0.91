import type { ContextItem, ContextKind } from './context-types.js';

export const contextKinds = ['system', 'tool', 'skills', 'memory', 'file', 'result', 'conversation', 'unknown'] as const;
export type Rect = { x: number; y: number; width: number; height: number };
export type Bubble = { id: string; kind: ContextKind; mode: 'item' | 'round' | 'middle' | 'older' | 'other'; tokens: number; weight: number; items: ContextItem[]; round?: number; tool?: string };
export type Cell = Bubble & Rect;
const MAX_RECENCY_WEIGHT = 1.25;

export function usedFraction(used: number, capacity: number, width: number) {
  if (!Number.isFinite(used) || used <= 0 || capacity <= 0) return 0;
  if (used >= capacity) return 1;
  const ratio = used / capacity;
  const minimum = Math.min(.1, 18 / Math.max(width, 180));
  const weighted = ratio < .5 ? ratio + .2 * ratio * (1 - 2 * ratio) : ratio - .2 * (1 - ratio) * (2 * ratio - 1);
  return Math.min(1 - minimum, Math.max(minimum, weighted));
}

function bubble(item: ContextItem, mode: Bubble['mode'], boost: number, id = item.id): Bubble {
  return { id, kind: item.kind, mode, tokens: item.tokens, weight: item.tokens * boost, items: [item], ...(mode === 'item' || mode === 'round' ? { round: item.round } : {}), tool: mode === 'older' || mode === 'other' ? undefined : item.tool };
}
function merge(target: Bubble, source: Bubble) {
  target.tokens += source.tokens;
  target.weight += source.weight;
  target.items.push(...source.items);
}

/** Deterministic grouping. Quantized layout area reduces churn during pointer resizing. */
export function groupContext(items: readonly ContextItem[], width: number, height: number): Bubble[] {
  const area = Math.max(1, Math.floor(width / 32) * 32 * Math.floor(height / 24) * 24);
  const total = items.reduce((n, row) => n + row.tokens, 0);
  if (!total) return [];
  const slots = Math.max(1, Math.floor(area / 3600));
  const roundDensity = new Map<number, number>();
  for (const item of items) if (item.round !== undefined) roundDensity.set(item.round, (roundDensity.get(item.round) ?? 0) + 1);
  const ranking = [...roundDensity.keys()].sort((a, b) => b - a);
  const tier = new Map<number, 'recent' | 'middle' | 'old'>();
  let budget = 0;
  for (const round of ranking) {
    budget += Math.min(6, roundDensity.get(round) ?? 1);
    tier.set(round, round === ranking[0] || budget <= Math.max(3, slots * .34) ? 'recent' : budget <= Math.max(7, slots * .85) ? 'middle' : 'old');
  }
  const groups = new Map<string, Bubble>();
  for (const row of items) {
    if (row.tokens <= 0) continue;
    const age = row.round === undefined ? undefined : tier.get(row.round);
    const mode = !age ? (row.count ? 'older' : 'item') : age === 'old' ? 'older' : age === 'middle' ? 'middle' : row.kind === 'conversation' ? 'round' : 'item';
    const key = mode === 'older' ? `older:${row.kind}` : mode === 'middle' ? `middle:${row.kind}:${row.tool ?? ''}` : mode === 'round' ? `round:${row.round}` : row.id;
    const unit = bubble(row, mode, age === 'recent' ? MAX_RECENCY_WEIGHT : mode === 'middle' ? 1.1 : 1, key);
    const existing = groups.get(key);
    if (existing) merge(existing, unit); else groups.set(key, unit);
  }
  const buckets = new Map<ContextKind, Bubble>();
  const out: Bubble[] = [];
  for (const group of groups.values()) {
    if (group.weight / total * area >= 820) { out.push(group); continue; }
    let other = buckets.get(group.kind);
    if (!other) {
      other = { id: `other:${group.kind}`, kind: group.kind, mode: 'other', tokens: 0, weight: 0, items: [] };
      buckets.set(group.kind, other);
    }
    merge(other, group);
  }
  return [...out, ...buckets.values()];
}

function partition<T extends { weight: number }>(rows: readonly T[], rect: Rect, add: (row: T, rect: Rect) => void): void {
  if (!rows.length) return;
  if (rows.length === 1) { add(rows[0], rect); return; }
  const total = rows.reduce((n, row) => n + row.weight, 0);
  let sum = rows[0].weight;
  let cut = 1;
  for (; cut < rows.length - 1; cut++) {
    const candidate = sum + rows[cut].weight;
    if (Math.abs(candidate - total / 2) >= Math.abs(sum - total / 2)) break;
    sum = candidate;
  }
  const fraction = total ? sum / total : cut / rows.length;
  if (rect.width >= rect.height) {
    const left = rect.width * fraction;
    partition(rows.slice(0, cut), { ...rect, width: left }, add);
    partition(rows.slice(cut), { ...rect, x: rect.x + left, width: rect.width - left }, add);
  } else {
    const top = rect.height * fraction;
    partition(rows.slice(0, cut), { ...rect, height: top }, add);
    partition(rows.slice(cut), { ...rect, y: rect.y + top, height: rect.height - top }, add);
  }
}

export function layoutContext(groups: readonly Bubble[], width: number, height: number): Cell[] {
  if (width <= 0 || height <= 0) return [];
  const bands = contextKinds.map(kind => {
    const rows = groups.filter(row => row.kind === kind);
    return { rows, weight: rows.reduce((n, row) => n + row.weight, 0) };
  }).filter(band => band.weight > 0);
  const result: Cell[] = [];
  partition(bands, { x: 0, y: 0, width, height }, (band, rect) => partition(band.rows, rect, (row, target) => result.push({ ...row, ...target })));
  return result;
}

export function requestBuckets<T>(samples: readonly T[], width: number, minimum = 8): T[][] {
  const slots = Math.max(1, Math.floor(width / minimum));
  const group = Math.max(1, Math.ceil(samples.length / slots));
  const out: T[][] = [];
  for (let i = 0; i < samples.length; i += group) out.push(samples.slice(i, i + group));
  return out;
}
