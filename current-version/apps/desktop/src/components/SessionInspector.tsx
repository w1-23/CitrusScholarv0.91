import { useEffect, useMemo, useState } from 'react';
import { api, type SessionDiagnostic } from '../lib/bridge.js';
import type { Usage } from '../lib/conversation-state.js';
import { useLocale } from '../lib/locale.js';
import './session-inspector.css';
import { ContextOverview } from './ContextOverview.js';
import { ChoiceMenu } from './ActionMenu.js';
import { TraceEventList } from './TraceEventList.js';
import { TraceTimeline } from './TraceTimeline.js';
import { buildTrace, laneFor, scopeCoordinates, traceRuns, type TraceMark } from './trace-model.js';
import { eventKind, eventLabel, laneLabel, statusLabel } from './trace-labels.js';

export function SessionInspector({ id, version, running, usage, mode, onMode, onJump, visible = true }: {
  id:string|null; version:number; running:boolean; usage:Usage|null; mode:'context'|'trace';
  onMode:(mode:'context'|'trace')=>void; visible?: boolean; onJump?:(round:number)=>void;
}) {
  const {t,errorText}=useLocale();
  const [result,setResult]=useState<{id:string;data:SessionDiagnostic|null}|null>(null);
  const [failure,setFailure]=useState<{id:string;cause:unknown}|null>(null);
  const idleVersion=running?0:version;
  useEffect(()=>{
    if (!id || !visible) return;
    let obsolete=false, busy=false;
    const load=async()=>{
      if (busy) return;
      busy=true;
      try { const data=await api.diagnostics.read(id); if(!obsolete){setResult({id,data});setFailure(null);} }
      catch(cause) { if(!obsolete)setFailure({id,cause}); }
      finally { busy=false; }
    };
    void load();
    const timer=running && mode==='trace' ? window.setInterval(()=>void load(),800):undefined;
    return ()=>{obsolete=true;window.clearInterval(timer);};
  },[id,idleVersion,running,mode,visible]);
  const data=result?.id===id?result?.data??null:null;
  return <section className="cs-session-inspector" aria-label={t('会话诊断','Session diagnostics')}>
    <div className="cs-inspector-bar"><button type="button" className="btn" aria-pressed={mode==='trace'} onClick={()=>onMode('trace')}>{t('轨迹','Trace')}</button><button type="button" className="btn" aria-pressed={mode==='context'} onClick={()=>onMode('context')}>{t('上下文','Context')}</button></div>
    {!id && <p>{t('先打开一个会话。','Open a conversation first.')}</p>}
    {id && <div hidden={mode!=='context'}><ContextOverview usage={usage} running={running} cumulative={data?.usage} sessionId={id} onJump={onJump} /></div>}
    {id && <div hidden={mode!=='trace'}><TracePanel key={id} id={id} data={data} running={running} /></div>}
    {failure?.id===id && <p role="status">{errorText(failure.cause,t('无法读取会话诊断。','Could not read session diagnostics.'))}</p>}
  </section>;
}

function TracePanel({id,data,running}: {id:string;data:SessionDiagnostic|null;running:boolean}) {
  const {t,language}=useLocale();
  const [query,setQuery]=useState('');
  const [run,setRun]=useState<string|null>(null);
  const [selection,select]=useState({sequence:null as number|null, revision:0});
  const runs=useMemo(()=>traceRuns(data?.events??[]),[data]);
  const newest=[...runs].reverse().find(r=>r.id)??runs.at(-1);
  const current=runs.find(r=>r.id===run)??newest;
  const live=running && current===newest && data?.source==='live';
  const {range,marks}=useMemo(()=>buildTrace(current?.rows??[],scopeCoordinates(data),live),[current,data,live]);
  const needle=query.trim().toLocaleLowerCase(language);
  const rows=(current?.rows??[]).filter(item=>[item.type,eventKind(item,t),eventLabel(item,t),laneLabel(laneFor(item),t),statusLabel(item.status,t)].some(x=>x?.toLocaleLowerCase(language).includes(needle)));
  const visible=new Set(rows.map(row=>row.sequence));
  const visibleMarks=marks.filter(mark=>mark.members.some(sequence=>visible.has(sequence)));
  const unknown=rows.filter(row=>row.offsetMs==null).length;
  function pick(mark:TraceMark) {
    const sequence=visible.has(mark.event.sequence)?mark.event.sequence:[...mark.members].reverse().find(value=>visible.has(value));
    if(sequence!=null)select(prev=>({sequence,revision:prev.revision+1}));
  }
  return <>
    <p className="hint">{data?.source==='history'?t('旧会话根据历史重建，未记录的时间不会补写。','Reconstructed from session history. Unrecorded timestamps are not inferred.'):
      t('日志导出只含元数据，不会自动上传。','Exported logs contain metadata only and are never uploaded automatically.')}</p>
    <div className="cs-trace-controls">
      {runs.length>1 && <ChoiceMenu label={t('任务','Run')} placement="bottom" value={current?.id??''} onChange={value=>{setRun(value);select({sequence:null,revision:0});}}
        options={runs.map(({id},index)=>({value:id,label:id?t(`任务 ${index+1}`,`Run ${index+1}`):t('未关联任务','Unassigned events')}))} />}
      <input type="search" className="cs-trace-search" aria-label={t('筛选轨迹','Filter trace')} placeholder={t('筛选工具、事件或状态','Filter by tool, event, or status')} value={query} onChange={e=>setQuery(e.target.value)} />
    </div>
    {data?.dropped ? <p className="hint">{t(`诊断日志保留上限已省略 ${data.dropped} 条早期记录。`,`The diagnostic retention limit dropped ${data.dropped} earlier records.`)}</p> : null}
    {range && <TraceTimeline key={`timeline:${current?.id ?? "unassigned"}`} range={range} marks={visibleMarks} origin={data?.originMs} selected={selection.sequence} onPick={pick} />}
    {unknown>0 && <p className="hint">{t(`${unknown} 条记录时间未知，未放到时间轴。`,`${unknown} records have unknown timestamps and are not plotted.`)}</p>}
    {rows.length ? <TraceEventList key={`events:${current?.id ?? "unassigned"}`} sessionId={id} rows={rows} selected={selection.sequence} navigate={selection.revision} marks={marks} /> : <p>{t('没有匹配的轨迹事件。','No matching trace events.')}</p>}
  </>;
}
