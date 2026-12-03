import { useState } from 'react';
import type { RequestSample } from '../lib/conversation-state.js';
import { requestBuckets } from '../lib/context-layout.js';
import { usePlotSize } from '../lib/use-plot-size.js';

export function RequestTrend({ samples, selected, onSelect, english, count, canLoad, loading, load, error }: {
  samples: RequestSample[]; selected: string; onSelect: (id:string) => void; english: boolean;
  count: number; canLoad: boolean; loading: boolean; load: () => void; error: boolean;
}) {
  const [ref, { width }] = usePlotSize();
  const [focus, setFocus] = useState<string|null>(null);
  const [expanded, expand] = useState<string|null>(null);
  const bins = requestBuckets(samples, width);
  const max = samples.reduce((n,sample) => Math.max(n,sample.total), 1);
  const peek = bins.find(items => items[0].id === focus);
  const open = bins.find(items => items[0].id === expanded);
  const exact = new Intl.NumberFormat(english ? 'en' : 'zh-CN');
  return <>
    <div className="cs-context-heading"><h3>{english ? 'Request trend' : '本会话请求趋势'}</h3><span>{english ? `Showing ${samples.length} of ${count}` : `已显示 ${samples.length} / ${count} 个有用量的请求`}</span></div>
    <div className="cs-context-trend" ref={ref} role="group" aria-label={english ? 'Request usage timeline' : '按请求查看 token 用量'}>
      {(width > 0 ? bins : []).map(items => {
        const first = items[0], last = items.at(-1)!;
        const minimum = items.reduce((n, item) => Math.min(n, item.total), Infinity);
        const maximum = items.reduce((n, item) => Math.max(n, item.total), 0);
        const average = items.reduce((n, item) => n + item.total, 0) / items.length;
        const range = first === last ? `#${first.number}` : `#${first.number}–${last.number}`;
        return <button type="button" key={first.id} aria-pressed={items.some(item => item.id === selected)} aria-expanded={items.length > 1 ? expanded === first.id : undefined}
          aria-label={`${range} · ${exact.format(minimum)}${minimum !== maximum ? '–'+exact.format(maximum) : ''} tokens`}
          onMouseEnter={() => setFocus(first.id)} onMouseLeave={() => setFocus(null)} onFocus={() => setFocus(first.id)} onBlur={() => setFocus(null)}
          onClick={() => items.length === 1 ? (onSelect(first.id), expand(null)) : expand(expanded === first.id ? null : first.id)}>
          <span style={{height:`${maximum / max * 100}%`}}><i style={{height:`${maximum ? average / maximum * 100 : 0}%`}}/></span>
        </button>;
      })}
    </div>
    {canLoad && <button type="button" className="btn" disabled={loading} onClick={load}>{loading ? (english ? 'Loading…' : '读取中…') : (english ? 'Load earlier requests' : '读取更早的请求')}</button>}
    {error && <p className="cs-context-sub" role="status">{english ? 'Earlier request usage could not be loaded. Try again.' : '未能读取更早的请求用量，请重试。'}</p>}
    {(open || peek) && <div className="cs-trend-members">
      <p className="cs-context-sub">{english ? 'Requests in this group' : '本组原始请求'} · #{(open || peek)![0].number}–#{(open || peek)!.at(-1)!.number}</p>
      <div>{(open || peek)!.slice(0, open ? undefined : 8).map(item => <button type="button" className="btn" key={item.id} aria-pressed={item.id===selected} onClick={() => onSelect(item.id)}>#{item.number} · {exact.format(item.total)} tok</button>)}</div>
      {!open && peek && peek.length > 8 && <small>{english ? 'Select group to view all requests' : '点击分组查看全部请求'}</small>}
    </div>}
  </>;
}
