import { useState } from 'react';
import type { Usage } from '../lib/conversation-state.js';
import type { SessionDiagnostic } from '../lib/bridge.js';
import './context-overview.css';

const pretty = (n: number) => Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2, compactDisplay: 'short' }).format(n);
const exact = (n: number) => n.toLocaleString('zh-CN');
const percent = (n: number) => `${n.toFixed(n < 1 && n > 0 ? 2 : 1)}%`;

export function ContextOverview({ usage, running, cumulative }: { usage: Usage | null; running: boolean; cumulative: SessionDiagnostic['usage'] }) {
  const [selected, select] = useState<string | null>(null);
  const samples = usage?.requests ?? [];
  const latest = samples.at(-1);
  const sample = samples.find(item => item.id === selected) ?? latest;
  const tokens = usage?.tokens;
  const capacity = usage?.contextWindow ?? 0;
  const known = tokens != null && Number.isFinite(tokens) && tokens >= 0 && capacity > 0;
  const remaining = known ? Math.max(0, capacity - tokens) : 0;
  const ratio = known ? tokens / capacity * 100 : 0;
  const partList = sample ? [
    { name:'输入（未缓存）', value:sample.input, kind:'input' }, { name:'输出', value:sample.output, kind:'output' },
    { name:'缓存读取', value:sample.cacheRead, kind:'read' }, { name:'缓存写入', value:sample.cacheWrite, kind:'write' },
  ] : [];
  const partsTotal = partList.reduce((sum,item) => sum+item.value,0);
  const cacheHit = sample && sample.input + sample.cacheRead + sample.cacheWrite > 0
    ? sample.cacheRead / (sample.input + sample.cacheRead + sample.cacheWrite) * 100 : null;
  return <div className="cs-context-overview">
    <div className="cs-context-metrics">
      <div><small>已用上下文 · 估算</small><strong title={known ? `${exact(tokens)} / ${exact(capacity)} tokens` : undefined}>{known ? pretty(tokens) : '—'}</strong><span>{capacity > 0 ? ` / ${pretty(capacity)} tokens` : ''}</span><div className="cs-context-sub">{known ? `已用 ${percent(ratio)}` : '暂无用量数据'}</div></div>
      <div><small>提示词缓存</small><strong>{cacheHit == null ? '—' : percent(cacheHit)}</strong><div className="cs-context-sub">{sample ? `第 ${sample.number} 个有记录的请求` : '暂无请求数据'}</div></div>
    </div>
    <div className="cs-context-map" role="img" aria-label={known ? `当前上下文已用 ${exact(tokens)}，剩余 ${exact(remaining)} tokens` : '当前上下文用量未知'}>
      <div className="cs-context-free"><span>{known ? '剩余空间' : '用量未知'}</span>{known && <b>{pretty(remaining)}</b>}</div>
      <div className="cs-context-used" style={{ width:`${Math.min(100, ratio)}%` }} title={known ? `已用 ${exact(tokens)} tokens` : undefined}>{known && ratio >= 27 && <span>已用 <b>{pretty(tokens)}</b></span>}</div>
    </div>
    <div className="cs-context-legend"><span data-kind="used">已用 {known ? exact(tokens) : '—'}</span><span data-kind="free">剩余 {known ? exact(remaining) : '—'}</span>{running && <span className="cs-context-running" role="status">请求处理中</span>}</div>
    {sample && <>
      <div className="cs-context-heading"><h3>请求用量构成</h3><span>第 {sample.number} 个请求 · {exact(sample.total)} tokens</span></div>
      <div className="cs-context-parts" role="img" aria-label={partList.map(x=>`${x.name} ${exact(x.value)}`).join('，')}>
        {partList.map(x=><span key={x.kind} data-kind={x.kind} style={{width:`${partsTotal ? x.value / partsTotal * 100 : 0}%`}} title={`${x.name} · ${exact(x.value)}`}/>)}
      </div>
      <div className="cs-context-legend">{partList.map(part=><span key={part.kind} data-kind={part.kind}>{part.name} {exact(part.value)}</span>)}</div>
      <p className="cs-context-sub">请求用量来自模型响应，不是当前上下文的分类占比。</p>
      <div className="cs-context-heading"><h3>本会话请求趋势</h3><span>{usage?.requestCount ?? samples.length} 个有用量的请求{samples.length < (usage?.requestCount ?? 0) ? ` · 最近 ${samples.length} 个` : ''}</span></div>
      <RequestTrend samples={samples} selected={sample.id} onSelect={select} />
      {selected && sample.id !== latest?.id && <button className="btn" onClick={()=>select(null)}>返回最新请求</button>}
    </>}
    {cumulative?.totalTokens != null && <p className="cs-context-sub">会话累计用量 {exact(cumulative.totalTokens)} tokens</p>}
  </div>;
}

function RequestTrend({ samples, selected, onSelect }: {samples: NonNullable<Usage['requests']>; selected: string; onSelect:(id: string)=>void}) {
  const max = Math.max(1, ...samples.map(item=>item.total));
  return <div className="cs-context-trend" role="group" aria-label="按请求查看 token 用量">
    {samples.map(item=><button key={item.id} type="button" aria-pressed={selected === item.id} onClick={()=>onSelect(item.id)} title={`请求 ${item.number} · ${exact(item.total)} tokens`} aria-label={`请求 ${item.number}，${exact(item.total)} tokens`}><span style={{height:`${item.total/max*100}%`}} /></button>)}
  </div>;
}
