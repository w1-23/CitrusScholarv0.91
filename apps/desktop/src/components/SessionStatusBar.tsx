import { useRef } from 'react';
import { ContextRing } from './ContextRing.js';
import type { Usage } from '../lib/conversation-state.js';

const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
export function SessionStatusBar({ usage, rounds, active, expanded, onContext, onTrace, onLog }: {
  usage: Usage | null; rounds: number; active: boolean; expanded: boolean;
  onContext: () => void; onTrace: () => void; onLog: () => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const last = usage?.requests?.at(-1);
  const input = last ? last.input + last.cacheRead + last.cacheWrite : 0;
  const hit = input && last ? Math.round(100 * last.cacheRead / input) : null;
  const choose = (action: () => void) => { menu.current?.removeAttribute('open'); menu.current?.querySelector('summary')?.focus(); action(); };
  return <footer className="csws-status" aria-label="会话状态">
    <span>{rounds} 轮{usage?.requestCount != null && ` · ${usage.requestCount} 次请求`}</span>
    {last && <span title="最近一次请求的实际用量">{compact.format(last.total)} tokens{hit !== null && ` · 缓存命中 ${hit}%`}</span>}
    <button type="button" className="context-button" title="上下文概览" aria-label="上下文概览" aria-expanded={expanded} onClick={onContext}><ContextRing used={usage?.tokens ?? null} total={usage?.contextWindow ?? 0} /></button>
    <details className="cs-session-menu" ref={menu} onKeyDown={e=>{if(e.key==='Escape') choose(()=>{});}}>
      <summary aria-label="会话操作" title="会话操作">⋯</summary><div>
        <button disabled={!active} onClick={() => choose(onTrace)}>查看会话轨迹</button>
        <button disabled={!active} onClick={() => choose(onLog)}>会话日志…</button>
      </div>
    </details>
  </footer>;
}
