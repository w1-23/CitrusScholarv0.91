import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type DiagnosticDetail, type DiagnosticEvent } from '../lib/bridge.js';
import { useLocale } from '../lib/locale.js';
import { durationLabel, eventKind, eventLabel, offsetLabel, statusLabel } from './trace-labels.js';
import { laneFor, type TraceMark } from './trace-model.js';

function JsonValue({ value, label }: { value:unknown; label?:string }): ReactNode {
  if (value===null || typeof value!=='object') return <div>{label && <strong>{label}: </strong>}{JSON.stringify(value)}</div>;
  const items=Array.isArray(value)? value.map((item,index)=>[String(index),item] as const) : Object.entries(value);
  return <details className="cs-trace-json"><summary>{label ? `${label} ` : ''}{Array.isArray(value)?`[${items.length}]`:`{${items.length}}`}</summary>
    {items.map(([key,item])=><JsonValue key={key} label={key} value={item} />)}
  </details>;
}

function EventDetail({sessionId,row}: {sessionId:string;row:DiagnosticEvent}) {
  const loc=useLocale();
  const {t,language}=loc;
  const [detail,setDetail]=useState<DiagnosticDetail|null>(null);
  const [pending,setPending]=useState(true);
  const [failure,setFailure]=useState<unknown>(null);
  useEffect(()=>{
    let active=true;
    void api.diagnostics.detail(sessionId,row.sequence).then(value=>{if(active)setDetail(value);},error=>{if(active)setFailure(error);}).finally(()=>{if(active)setPending(false);});
    return ()=>{active=false;};
  },[sessionId,row.sequence]);
  const summary:Record<string,unknown>={sequence:row.sequence,type:row.type};
  if (row.resultCount!=null) summary.resultCount=row.resultCount;
  if (row.timing==='legacy') summary.timing='legacy';
  const at=offsetLabel(row.offsetMs,t,language);
  return <div className="cs-trace-log-detail">
    <small>{at} · {eventKind(row,t)} · #{row.sequence}</small>
    {pending && <p role="status">{t('正在读取本地详情…','Reading local detail…')}</p>}
    {failure!=null && <p role="status">{loc.errorText(failure,t('无法读取本地详情。','Could not read local detail.'))}</p>}
    {!pending && failure==null && !detail && <p>{t('此事件只有元数据，正文未保留、已脱敏或不可读取。','Only metadata is available. Content was not retained, was redacted, or cannot be read.')}</p>}
    {detail?.text && <details className="cs-trace-text"><summary>{detail.text.slice(0,110).replace(/\s+/g,' ')}{detail.text.length>110?'…':''}</summary><pre>{detail.text}</pre></details>}
    {detail?.data && <><p>{t('只显示可安全查看的工具字段。','Only safe tool fields are shown.')}</p><JsonValue label={t('工具记录','Tool record')} value={detail.data} /></>}
    <JsonValue label={t('事件元数据','Event metadata')} value={summary} />
  </div>;
}

export function TraceEventList({sessionId,rows,selected,navigate,marks}: {
  sessionId:string; rows:readonly DiagnosticEvent[]; selected:number|null; navigate:number;
  marks:readonly TraceMark[];
}) {
  const {t,language}=useLocale();
  const [expanded,setExpanded]=useState<ReadonlySet<number>>(new Set());
  const host=useRef<HTMLOListElement>(null);
  useEffect(()=>{
    if (selected==null || !host.current) return;
    const row=host.current.querySelector<HTMLElement>(`[data-sequence="${selected}"]`);
    if (!row) return;
    const area=host.current.getBoundingClientRect(), bounds=row.getBoundingClientRect();
    if (bounds.top < area.top || bounds.bottom > area.bottom) host.current.scrollTop+=bounds.top-area.top-12;
  },[selected,navigate,rows]);
  const durations=new Map<number,number>();
  for (const mark of marks) if (mark.end!=null && mark.timing!=='open') durations.set(mark.event.sequence,mark.end-mark.start);
  function toggle(sequence:number) {
    setExpanded(previous=>{
      const next=new Set(previous);
      if (next.has(sequence)) next.delete(sequence);
      else next.add(sequence);
      return next;
    });
  }
  return <ol className="cs-trace-list cs-scroll" ref={host} aria-label={t('事件详情','Event details')}>
    {rows.map(row=>{
      const open=expanded.has(row.sequence), lane=laneFor(row);
      const duration=durations.get(row.sequence) ?? row.durationMs;
      const label=eventLabel(row,t);
      const kind=eventKind(row,t);
      return <li className="cs-trace-row" key={row.sequence} data-lane={lane} data-status={row.status} data-sequence={row.sequence} data-selected={selected===row.sequence}>
        <button type="button" className="cs-trace-row-toggle" aria-expanded={open} onClick={()=>toggle(row.sequence)}>
          <span className="cs-trace-log-time">{offsetLabel(row.offsetMs,t,language)}</span>
          <span className="cs-trace-log-name"><strong>{label}</strong>{kind!==label && <small>{kind}</small>}</span>
          <span className="cs-trace-log-status">{statusLabel(row.status,t)}{duration!=null && <small>{durationLabel(duration,t,language)}</small>}</span>
          <span className="cs-trace-caret" aria-hidden="true">›</span>
        </button>
        {open && <EventDetail key={row.sequence} sessionId={sessionId} row={row} />}
      </li>;
    })}
  </ol>;
}
