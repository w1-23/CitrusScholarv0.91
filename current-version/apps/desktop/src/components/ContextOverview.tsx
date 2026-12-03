import { useEffect, useMemo, useRef, useState } from 'react';
import type { RequestSample, Usage } from '../lib/conversation-state.js';
import { api, type SessionDiagnostic } from '../lib/bridge.js';
import { ContextTreemap } from './ContextTreemap.js';
import { RequestTrend } from './RequestTrend.js';
import { useLocale } from '../lib/locale.js';
import './context-overview.css';

const percent = (n: number) => `${n.toFixed(n < 1 && n > 0 ? 2 : 1)}%`;

export function ContextOverview({ usage, running, cumulative, sessionId, onJump }: {
  usage: Usage | null; running: boolean; cumulative: SessionDiagnostic['usage']; sessionId?: string | null;
  onJump?: (round: number) => void;
}) {
  const english = useLocale().language === 'en';
  const [selected, select] = useState<string | null>(null);
  const [archived, setArchived] = useState<RequestSample[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    setArchived([]); select(null); setLoading(false); setError(false);
    return () => { generation.current++; };
  }, [sessionId]);
  const samples = useMemo(() => {
    const latest = usage?.requests ?? [];
    const first = latest[0]?.number;
    // Keep previously downloaded pages but do not present old overlapping records as current.
    const records = new Map([...archived.filter(item => first !== undefined && item.number < first), ...latest].map(item => [item.id,item]));
    return [...records.values()].sort((a,b) => a.number - b.number);
  }, [usage?.requests, archived]);
  const count = usage?.requestCount ?? samples.length;
  const latest = samples.at(-1);
  const sample = samples.find(item => item.id === selected) ?? latest;
  const tokens = usage?.tokens;
  const capacity = usage?.contextWindow ?? 0;
  const known = tokens != null && Number.isFinite(tokens) && tokens >= 0 && capacity > 0;
  const ratio = known ? tokens / capacity * 100 : null;
  const locale = english ? 'en' : 'zh-CN';
  const nf = new Intl.NumberFormat(locale);
  const compact = new Intl.NumberFormat(locale,{ notation:'compact', maximumFractionDigits:2 });
  const f = (n: number) => nf.format(n);
  const partList = sample ? [
    { name:english ? 'Uncached input' : '输入（未缓存）', value:sample.input, kind:'input' },
    { name:english ? 'Output' : '输出', value:sample.output, kind:'output' },
    { name:english ? 'Cache read' : '缓存读取', value:sample.cacheRead, kind:'read' },
    { name:english ? 'Cache write' : '缓存写入', value:sample.cacheWrite, kind:'write' },
  ] : [];
  const partsTotal = partList.reduce((sum,item) => sum+item.value,0);
  const cacheHit = sample && sample.input + sample.cacheRead + sample.cacheWrite > 0
    ? sample.cacheRead / (sample.input + sample.cacheRead + sample.cacheWrite) * 100 : null;
  const gapBefore = samples.find((item,index) => item.number > (samples[index-1]?.number ?? 0) + 1)?.number;
  const load = async () => {
    if (!sessionId || loading || !gapBefore) return;
    const ticket = generation.current;
    setLoading(true); setError(false);
    try {
      const page = await api.requestPage(sessionId, gapBefore);
      if (ticket !== generation.current) return;
      if (!page.requests.length) { setError(true); return; }
      setArchived(previous => [...new Map([...previous,...page.requests].map(item => [item.id,item])).values()]);
    } catch { if (ticket === generation.current) setError(true); }
    finally { if (ticket === generation.current) setLoading(false); }
  };
  return <div className="cs-context-overview">
    <div className="cs-context-metrics">
      <div><small>{english ? 'Used context · estimated' : '已用上下文 · 估算'}</small><strong title={known ? `${f(tokens)} / ${f(capacity)} tokens` : undefined}>{known ? compact.format(tokens) : '—'}</strong><span>{capacity > 0 ? ` / ${compact.format(capacity)} tokens` : ''}</span><div className="cs-context-sub">{ratio !== null ? `${percent(ratio)} ${english ? 'used' : '已用'}` : (english ? 'Usage unavailable' : '暂无用量数据')}</div></div>
      <div><small>{english ? 'Prompt cache hit' : '提示词缓存命中'}</small><strong>{cacheHit == null ? '—' : percent(cacheHit)}</strong><div className="cs-context-sub">{sample ? (english ? `Request #${sample.number}` : `第 ${sample.number} 个有记录的请求`) : (english ? 'No requests recorded' : '暂无请求数据')}</div></div>
    </div>
    <ContextTreemap used={tokens} capacity={capacity} breakdown={usage?.breakdown} english={english} onJump={onJump} />
    {running && <span className="cs-context-running" role="status">{english ? 'Request in progress' : '请求处理中'}</span>}
    {sample && <>
      <div className="cs-context-heading"><h3>{english ? 'Request usage breakdown' : '请求用量构成'}</h3><span>#{sample.number} · {f(sample.total)} tokens</span></div>
      <div className="cs-context-parts" role="img" aria-label={partList.map(x=>`${x.name} ${f(x.value)}`).join(', ')}>
        {partList.map(x=><span key={x.kind} data-kind={x.kind} style={{width:`${partsTotal ? x.value / partsTotal * 100 : 0}%`}} title={`${x.name} · ${f(x.value)}`}/>)}
      </div>
      <div className="cs-context-legend">{partList.map(part=><span key={part.kind} data-kind={part.kind}>{part.name} {f(part.value)}</span>)}</div>
      <p className="cs-context-sub">{english ? 'These values come from the model response, independently of context categories.' : '请求用量来自模型响应，与当前上下文分类分别统计。'}</p>
      <RequestTrend samples={samples} selected={sample.id} onSelect={select} english={english} count={count} canLoad={!!sessionId && !!gapBefore} loading={loading} load={()=>void load()} error={error} />
      {selected && sample.id !== latest?.id && <button type="button" className="btn" onClick={()=>select(null)}>{english ? 'Latest request' : '返回最新请求'}</button>}
    </>}
    {cumulative?.totalTokens != null && <p className="cs-context-sub">{english ? 'Cumulative session usage' : '会话累计用量'} {f(cumulative.totalTokens)} tokens</p>}
  </div>;
}
