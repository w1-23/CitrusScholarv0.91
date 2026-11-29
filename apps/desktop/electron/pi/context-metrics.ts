import type { AgentSession } from '@earendil-works/pi-coding-agent';

type Branch = ReturnType<AgentSession['sessionManager']['getBranch']>;
const LIMIT = 64;

/** Numeric-only projection of usage blocks persisted by Pi. No prompt or tool data. */
export function requestSamples(branch: Branch) {
  let count = 0;
  const requests: Array<{ id: string; number: number; input: number; output: number; cacheRead: number; cacheWrite: number; total: number }> = [];
  const number = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  for (const entry of branch) {
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (message.role !== 'assistant' || message.stopReason === 'aborted' || message.stopReason === 'error' || !message.usage) continue;
    const { usage } = message;
    const input = number(usage.input), output = number(usage.output), cacheRead = number(usage.cacheRead), cacheWrite = number(usage.cacheWrite);
    const total = number(usage.totalTokens) || input + output + cacheRead + cacheWrite;
    if (!total) continue;
    requests.push({ id: entry.id, number: ++count, input, output, cacheRead, cacheWrite, total });
    if (requests.length > LIMIT) requests.shift();
  }
  return { requests, requestCount: count };
}

export function contextMetrics(session: AgentSession) {
  const usage = session.getContextUsage();
  const samples = requestSamples(session.sessionManager.getBranch());
  return usage ? { ...usage, ...samples } : { tokens: null, contextWindow: 0, ...samples };
}
