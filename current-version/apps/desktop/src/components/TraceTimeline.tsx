import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from '../lib/locale.js';
import { durationLabel, eventLabel, laneLabel, offsetLabel, statusLabel } from './trace-labels.js';
import { traceLanes, visibleTrace, type TraceMark, type TraceRange } from './trace-model.js';

export function TraceTimeline({range,marks,origin,selected,onPick}: {
  range:TraceRange; marks:readonly TraceMark[]; origin?:number; selected:number|null;
  onPick:(mark:TraceMark)=>void;
}) {
  const { t, language }=useLocale();
  const measure=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(300);
  const [view,setView]=useState({start:0,end:1});
  const [cluster,setCluster]=useState<string|null>(null);
  const [tooltip,setTooltip]=useState<{ key:string; label:string }|null>(null);
  useEffect(()=>{
    if (!measure.current || typeof ResizeObserver==='undefined') return;
    const observer=new ResizeObserver(([entry])=>setWidth(Math.max(8,entry.contentRect.width)));
    observer.observe(measure.current);
    return ()=>observer.disconnect();
  },[]);
  const span=range.end-range.start;
  const fraction=view.end-view.start;
  const display={start:range.start+view.start*span,end:range.start+view.end*span};
  const layers=useMemo(()=>visibleTrace(marks,{ start:display.start, end:display.end },width),[marks,display.start,display.end,width]);
  const absolute = (ms:number) => {
    if (origin == null || !Number.isFinite(new Date(origin+ms).getTime())) return offsetLabel(ms,t,language);
    const date = new Intl.DateTimeFormat(language, {year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'numeric',second:'numeric',fractionalSecondDigits:3}).format(origin+ms);
    return `${date} (${offsetLabel(ms,t,language)})`;
  };
  function describe(mark:TraceMark) {
    const state = mark.timing==='open' ? t('进行中','Running') : mark.timing==='incomplete' ? t('未记录结束','End not recorded') : statusLabel(mark.event.status,t);
    const approximate=mark.timing==='inferred' ? t('起点由 SDK 耗时推算','Start derived from SDK duration') : mark.event.timing==='legacy' ? t('旧日志记录位置','Legacy log position') : '';
    const duration=mark.end == null ? '' : durationLabel(mark.end-mark.start,t,language);
    return [eventLabel(mark.event,t), state, approximate, mark.timing==='point' ? absolute(mark.start) : `${t('开始','Start')} ${absolute(mark.start)}`,
      mark.end!=null && mark.timing!=='open' ? `${t('结束','End')} ${absolute(mark.end)}` : '',
      duration ? `${mark.timing==='open'?t('已持续','Elapsed'):t('耗时','Duration')} ${duration}` : ''].filter(Boolean).join('\n');
  }
  function transform(start:number,size:number) {
    const fit=Math.max(0,Math.min(1-size,start));
    setView({start:fit,end:fit+size});setCluster(null);setTooltip(null);
  }
  const zoom = (scale:number) => {
    const size=Math.min(1,Math.max(0.005,fraction*scale));
    transform((view.start+view.end-size)/2,size);
  };
  const totals = (lane:'thinking'|'tool') => marks.filter(mark=>mark.lane===lane && mark.end!=null && (mark.timing==='interval'||mark.timing==='inferred')).map(mark=>mark.end!-mark.start);
  const tools=totals('tool'); const reasoning=totals('thinking');
  const cycles=new Set(marks.map(m=>m.event.turn).filter(Boolean)).size;
  return <section className="cs-trace-map" aria-label={t('执行轨迹时间轴','Execution timeline')}>
    <header className="cs-trace-map-head">
      <h3>{t('执行轨迹','Execution timeline')}</h3>
      <div className="cs-trace-zoom" aria-label={t('时间轴控制','Timeline controls')}>
        <button type="button" className="btn" disabled={view.start===0} onClick={()=>transform(view.start-fraction/2,fraction)} aria-label={t('移向更早','Pan earlier')}>←</button>
        <button type="button" className="btn" disabled={view.end>=1} onClick={()=>transform(view.start+fraction/2,fraction)} aria-label={t('移向更晚','Pan later')}>→</button>
        <button type="button" className="btn" disabled={fraction>=1} onClick={()=>zoom(2)} aria-label={t('缩小时间轴','Zoom out')}>−</button>
        <button type="button" className="btn" disabled={fraction<=0.005} onClick={()=>zoom(0.5)} aria-label={t('放大时间轴','Zoom in')}>+</button>
        <button type="button" className="btn" disabled={fraction>=1} onClick={()=>transform(0,1)}>{t('全程','Fit')}</button>
      </div>
    </header>
    <p className="cs-trace-stats">{t('时间跨度','Time span')} {durationLabel(span===1 && marks.every(m=>m.start===range.start && (m.end??m.start)===range.start) ? 0 : span,t,language)} · {t(`${cycles} 轮`,`${cycles} turns`)} · {t(`${tools.length} 次有耗时的工具调用`,`${tools.length} timed tool calls`)}</p>
    <p className="cs-trace-stats" title={t('区间相加，并发部分可能重叠。推理只统计客户端观察到的推理块，不代表服务端计算时长。','Intervals are added together and may overlap. Reasoning covers only blocks observed by the client, not provider compute time.')}>
      {t('工具累计','Tool time')} {tools.length ? durationLabel(tools.reduce((a,b)=>a+b,0),t,language) : '—'} · {t('推理累计','Reasoning time')} {reasoning.length ? durationLabel(reasoning.reduce((a,b)=>a+b,0),t,language) : '—'}
    </p>
    <div className="cs-trace-axis">
      {traceLanes.map((lane,index)=>{
        const layer=layers.get(lane)!;
        return <div className="cs-trace-lane" key={lane} data-lane={lane}>
          <span className="cs-trace-lane-name">{laneLabel(lane,t)}</span>
          <div ref={index===0?measure:undefined} className="cs-trace-lane-track" style={{minHeight:Math.max(21,layer.ends.length*13+6)}}>
            {layer.slots.map(({mark,row,cluster:members,left,right})=>{
              const point=mark.end==null || mark.end===mark.start;
              const label=members ? t(`${members.length} 条重叠记录，点击查看`,`${members.length} overlapping records. Show choices.`) : describe(mark);
              const key=mark.key;
              return <button type="button" key={key} data-status={mark.event.status} data-timing={mark.timing} data-point={point} data-cluster={Boolean(members)}
                className="cs-trace-mark" style={{left:`${left*100}%`,width:`${(right-left)*100}%`,top:row*13+3}} title={label} aria-label={label}
                aria-pressed={Boolean(selected!=null && (members??[mark]).some(entry=>entry.members.includes(selected)))}
                aria-expanded={members ? cluster===key : undefined}
                onFocus={()=>setTooltip({key,label})} onBlur={()=>setTooltip(current=>current?.key===key?null:current)}
                onPointerEnter={()=>setTooltip({key,label})} onPointerLeave={()=>setTooltip(current=>current?.key===key?null:current)}
                onClick={()=>{ if (members) setCluster(cluster===key?null:key); else { setCluster(null);onPick(mark); } }}>
                {members ? <span>{members.length}</span> : <span style={!point ? {width:`${Math.min(100, ((Math.min(display.end,mark.end!)-Math.max(display.start,mark.start))/(display.end-display.start))/(right-left)*100)}%`} : undefined} />}
              </button>;
            })}
          </div>
        </div>;
      })}
      <div className="cs-trace-ruler"><span>{offsetLabel(display.start,t,language)}</span><span>{offsetLabel(display.end,t,language)}</span></div>
    </div>
    {tooltip && <div className="cs-trace-tip" aria-hidden="true">{tooltip.label}</div>}
    {cluster && <div className="cs-trace-cluster" role="group" aria-label={t('重叠事件','Overlapping events')}>
      {Array.from(layers.values()).flatMap(layer=>layer.slots).find(slot=>slot.mark.key===cluster)?.cluster?.map(mark=><button type="button" className="btn" key={mark.key} onClick={()=>{ onPick(mark);setCluster(null); }}>
        {offsetLabel(mark.start,t,language)} · {eventLabel(mark.event,t)}
      </button>)}
    </div>}
  </section>;
}
