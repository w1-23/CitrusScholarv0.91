import { useEffect, useRef, useState } from 'react';
import { api, type SessionDiagnostic, type DiagnosticEvent } from '../lib/bridge.js';
import type { Usage } from '../lib/conversation-state.js';
import './session-inspector.css';
import { ContextOverview } from './ContextOverview.js';

const labels: Record<string,string> = { turn:'轮次', assistant:'正文', thinking:'模型推理时段', tool:'工具', system:'系统', run_start:'任务开始', turn_start:'轮次开始', turn_end:'轮次结束', message_start:'消息开始', message_end:'消息结束', delta:'正文输出', thinking_delta:'推理输出', tool_start:'调用工具', tool_update:'工具执行中', tool_end:'工具返回', done:'任务结束', error:'错误', usage:'上下文用量', compaction:'上下文整理', queue:'队列变化' };
const toolLabels: Record<string, string> = { web_search: "公网搜索", web_browse: "网页浏览" };
const states: Record<string,string> = { started:'开始', completed:'完成', failed:'失败', aborted:'取消' };
const time = (ms: number) => `+${(ms / 1000).toFixed(2)} 秒`;

export function SessionInspector({ id, version, running, usage, mode, onMode }: { id: string | null; version: number; running: boolean; usage: Usage | null; mode: 'context'|'trace'; onMode: (mode: 'context'|'trace') => void }) {
  const [data, setData] = useState<SessionDiagnostic | null>(null);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const serial = useRef(0);
  useEffect(() => { setData(null); setNotice(''); }, [id]);
  useEffect(() => {
    if (!id) return;
    const ticket = ++serial.current;
    let obsolete = false;
    const load = () => void api.diagnostics.read(id).then(out => {
      if (!obsolete && ticket === serial.current) setData(out);
    }).catch((error: unknown) => { if (!obsolete && ticket === serial.current) setNotice(String(error instanceof Error ? error.message : error)); });
    // During streaming, update the pane without dispatching one IPC per token.
    const timer = window.setTimeout(load, 100);
    return () => { obsolete = true; clearTimeout(timer); };
  }, [id, running ? Math.floor(version / 20) : version, running]);
  const rows = (data?.events ?? []).filter(item => [item.type, labels[item.type], item.lane, labels[item.lane], item.tool, toolLabels[item.tool ?? ""], states[item.status ?? '']].some(part => part?.toLowerCase().includes(query.trim().toLowerCase())));
  const stats = data?.usage;
  return <section className="cs-session-inspector" aria-label="会话诊断">
    <div className="cs-inspector-bar"><button className="btn" aria-pressed={mode === 'trace'} onClick={() => onMode('trace')}>轨迹</button><button className="btn" aria-pressed={mode === 'context'} onClick={() => onMode('context')}>上下文</button></div>
    {!id && <p>先打开一个会话。</p>}
    {id && mode === 'context' && <ContextOverview usage={usage} running={running} cumulative={stats} />}
    {id && mode === 'trace' && <>
      <p className="hint">{data?.source === 'history' ? '旧会话根据 会话历史重建，未记录的事件不会补写。' : '按实际执行顺序显示。日志默认不包含消息内容和附件，不会自动上传。'}</p>
      <input className="cs-trace-search" aria-label="筛选轨迹" placeholder="筛选工具、事件或状态" value={query} onChange={e=>setQuery(e.target.value)} />
      {data?.dropped ? <p className="hint">已省略 {data.dropped} 条早期事件。</p> : null}
      {rows.length > 0 && <TraceOverview events={rows} />}
      {rows.length ? <ol className="cs-trace-list">{rows.slice(-500).map(item => <TraceRow key={item.sequence} item={item} />)}</ol> : <p>没有匹配的轨迹事件。</p>}
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}

function TraceRow({ item }: { item: DiagnosticEvent }) {
  return <li className="cs-trace-row" data-lane={item.lane} data-status={item.status}><span>{time(item.offsetMs)}</span><strong>{(item.tool && (toolLabels[item.tool] ?? item.tool)) || labels[item.type] || item.type}</strong><small>{labels[item.lane]}{item.status ? ` · ${states[item.status] ?? item.status}` : ''}{item.resultCount != null ? ` · ${item.resultCount} 条结果` : ''}{item.durationMs != null ? ` · ${item.durationMs} ms` : ''}</small></li>;
}

const lanes = ['turn','assistant','thinking','tool','system'] as const;
function TraceOverview({events}: {events: DiagnosticEvent[]}) {
  const end = Math.max(1, ...events.map(item => item.offsetMs + (item.durationMs ?? 0)));
  const buckets = new Map<string, DiagnosticEvent>();
  for (const event of events) {
    const key = `${event.lane}:${Math.floor(event.offsetMs / end * 280)}`;
    const previous = buckets.get(key);
    if (!previous || event.status === 'failed' || (previous.status !== 'failed' && (event.durationMs ?? 0) > (previous.durationMs ?? 0))) buckets.set(key,event);
  }
  return <svg className="cs-trace-overview" viewBox="0 0 360 84" role="img" aria-label={`轨迹概览，共 ${events.length} 条事件，跨度 ${(end/1000).toFixed(1)} 秒`}>
    {lanes.map((lane,index)=><g key={lane}><text x="3" y={index*16+13}>{lane === 'thinking' ? '推理' : labels[lane]}</text><line x1="44" x2="353" y1={index*16+10} y2={index*16+10}/></g>)}
    {[...buckets.values()].map(event=><rect key={event.sequence} data-lane={event.lane} data-status={event.status} x={44+event.offsetMs/end*305} y={lanes.indexOf(event.lane)*16+6} width={Math.max(2,(event.durationMs ?? 0)/end*305)} height="7" rx="2"><title>{time(event.offsetMs)} {(event.tool && (toolLabels[event.tool] ?? event.tool)) || labels[event.type] || event.type}</title></rect>)}
  </svg>;
}
