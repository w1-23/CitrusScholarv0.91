import { useMemo, useState } from 'react';
import type { ContextBreakdown, ContextItem, ContextKind } from '../lib/context-types.js';
import { contextKinds, groupContext, layoutContext, usedFraction, type Bubble } from '../lib/context-layout.js';
import { usePlotSize } from '../lib/use-plot-size.js';
import { ChoiceMenu } from './ActionMenu.js';

const kindTitles: Record<ContextKind, [string, string]> = {
  system:['系统提示词','System prompt'], tool:['工具','Tools'], skills:['技能','Skills'], memory:['记忆','Memory'], file:['文件','Files'],
  result:['工具结果','Tool results'], conversation:['会话内容','Conversation'], unknown:['未归因','Unattributed'],
};
const labels: Record<ContextItem['label'], [string,string]> = {
  prompt:['系统提示词','System prompt'], tool:['工具','Tool'], skills:['技能','Skills'], memory:['压缩或分支摘要','Context summary'], image:['图片','Image'],
  result:['工具结果','Tool result'], user:['用户消息','User message'], assistant:['助手消息','Assistant message'], other:['其他','Other'],
};
function itemTitle(row: ContextItem, lang: 0|1) { return row.tool ?? labels[row.label][lang]; }
function title(row: Bubble, lang: 0|1) {
  if (row.mode === 'other') return lang ? 'Other' : '其他';
  if (row.mode === 'older') return lang ? `Earlier ${kindTitles[row.kind][1].toLowerCase()}` : `早期${kindTitles[row.kind][0]}`;
  if (row.mode === 'round') return lang ? `Round ${row.round}` : `第 ${row.round} 轮`;
  if (row.mode === 'middle') return row.tool ?? kindTitles[row.kind][lang];
  return itemTitle(row.items[0], lang);
}

export function ContextTreemap({ used, capacity, breakdown, english, onJump }: { used: number | null | undefined; capacity: number; breakdown?: ContextBreakdown; english: boolean; onJump?: (round: number) => void }) {
  const lang = english ? 1 : 0;
  const nf = new Intl.NumberFormat(english ? 'en' : 'zh-CN');
  const compact = new Intl.NumberFormat(english ? 'en' : 'zh-CN', { notation:'compact', maximumFractionDigits:1 });
  const [ref, size] = usePlotSize();
  const [filter, setFilter] = useState<ContextKind | 'all'>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHover] = useState<string | null>(null);
  const [expanded, expand] = useState(false);
  const known = used != null && Number.isFinite(used) && used >= 0 && Number.isFinite(capacity) && capacity > 0;
  const fraction = known ? usedFraction(used, capacity, size.width) : 0;
  const remaining = known ? Math.max(0, capacity - used) : 0;
  const usedWidth = size.width * fraction;
  const estimated = breakdown?.items.reduce((n, item) => n + item.tokens, 0) ?? 0;
  const comparable = known && estimated > 0 && estimated <= used;
  const groups = useMemo(() => {
    if (!breakdown) return [];
    const items = [...breakdown.items];
    if (comparable && used > estimated) items.push({ id:'remainder', kind:'unknown', label:'other', tokens:used - estimated });
    return groupContext(items, comparable ? usedWidth : size.width, size.height);
  }, [breakdown, comparable, estimated, size.width, size.height, used, usedWidth]);
  const cells = comparable ? layoutContext(groups, usedWidth, size.height) : [];
  const focused = groups.find(row => row.id === hovered || (!hovered && row.id === selected));
  const open = groups.find(row => row.id === selected && (filter === 'all' || filter === row.kind));
  const visible = groups.filter(row => filter === 'all' || filter === row.kind);
  const choose = (id: string) => { setSelected(old => old === id ? null : id); expand(false); };
  const units = (row: Bubble) => (row.id === 'remainder' ? '' : '≈') + nf.format(row.tokens) + ' tokens';
  return <section className="cs-capacity" aria-label={english ? 'Context capacity map' : '上下文容量气泡'}>
    <div className="cs-context-map" ref={ref}>
      {!known && <div className="cs-context-free" style={{ inset:0 }}>{english ? 'Capacity or usage unknown' : '容量或用量未知'}</div>}
      {known && remaining > 0 && <div className="cs-context-free" style={{ left:`${fraction * 100}%` }} title={`${nf.format(remaining)} tokens`}>
        {size.width * (1 - fraction) > 62 && <><span>{english ? 'Remaining capacity' : '剩余空间'}</span><b>{compact.format(remaining)}</b></>}
      </div>}
      {known && used > 0 && !comparable && <div className="cs-context-used" style={{ width:`${fraction * 100}%` }}>{english ? 'Used' : '已用'}</div>}
      {cells.map(row => <button key={row.id} type="button" className="cs-context-cell" data-kind={row.kind} aria-label={`${title(row, lang)} · ${units(row)}`} aria-pressed={selected === row.id}
        disabled={filter !== 'all' && row.kind !== filter} data-dim={filter !== 'all' && row.kind !== filter || undefined}
        onClick={() => choose(row.id)} onMouseEnter={() => setHover(row.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(row.id)} onBlur={() => setHover(null)}
        style={{ left:`${row.x / size.width * 100}%`, top:`${row.y / size.height * 100}%`, width:`${row.width / size.width * 100}%`, height:`${row.height / size.height * 100}%` }}>
        {row.width > 49 && row.height > 28 && <span><b>{title(row, lang)}</b>{row.height > 42 && <small>{compact.format(row.tokens)}</small>}</span>}
      </button>)}
    </div>
    <div className="cs-context-legend"><span data-kind="used">{english ? 'Used' : '已用'} {known ? nf.format(used) : '—'}</span><span data-kind="free">{english ? 'Remaining' : '剩余'} {known ? nf.format(remaining) : '—'}</span>
      {known && used > capacity && <span role="status">{english ? 'Over capacity by' : '超容量'} {nf.format(used - capacity)}</span>}
    </div>
    {breakdown && <div className="cs-context-snapshot">
      <p className="cs-context-sub">{english ? 'Estimated breakdown of the last observed request input; not billed usage.' : '最近一次观测请求的输入分类估算，不是计费用量。'}{!breakdown.includesTools && (english ? ' Tool declarations not observed.' : ' 未观测到工具声明。')}
        {!comparable && estimated > 0 && (english ? ' Estimates do not reconcile with current capacity; shown separately.' : ' 分类估算与当前占用不可直接对账，下方单独列示。')}</p>
      {groups.length > 0 && <div className="cs-context-legend" aria-label={english ? 'Estimated totals by category' : '分类估算合计'}>{contextKinds.map(kind => {
        const total = groups.filter(row => row.kind === kind).reduce((n,row) => n + row.tokens, 0);
        return total > 0 && <span key={kind} data-kind={kind} title={`${nf.format(total)} tokens`}>{kindTitles[kind][lang]} {compact.format(total)}</span>;
      })}</div>}
      <div className="cs-context-heading"><h3>{english ? 'Contents' : '内容'}</h3><ChoiceMenu label={english ? 'Context category' : '上下文分类'} placement="bottom" value={filter} onChange={value => { setFilter(value); setHover(null); }}
        options={[{ value:'all', label:english ? 'All categories' : '全部' }, ...contextKinds.map(kind => ({ value:kind, label:kindTitles[kind][lang] }))]} /></div>
      {focused && <p className="cs-context-peek" data-kind={focused.kind}><b>{title(focused,lang)}</b> · {units(focused)}{focused.round !== undefined && ` · ${english ? `Round ${focused.round}` : `第 ${focused.round} 轮`}`}{focused.items.length > 1 && ` · ${focused.items.slice(0, 4).map(item => itemTitle(item,lang)).join('、')}`}</p>}
      {open && <div className="cs-context-members" aria-label={english ? 'Group members' : '气泡组成'}>
        <header><strong>{title(open,lang)} · {units(open)}</strong><button type="button" className="btn" onClick={() => setSelected(null)}>{english ? 'Close' : '关闭'}</button></header>
        <ul>{open.items.slice(0, expanded ? undefined : 10).map(item => <li key={item.id}>
          <span>{itemTitle(item,lang)}{item.count && item.count > 1 ? ` ×${item.count}` : ''}</span><small>{item.id === 'remainder' ? '' : '≈'}{nf.format(item.tokens)}</small>
          {item.round !== undefined && (onJump ? <button className="btn" type="button" onClick={() => onJump(item.round!)}>{english ? `Round ${item.round}` : `第 ${item.round} 轮`}</button> : <small>{english ? `Round ${item.round}` : `第 ${item.round} 轮`}</small>)}
        </li>)}</ul>
        {open.items.length > 10 && <button className="btn" type="button" onClick={() => expand(!expanded)}>{expanded ? (english ? 'Show fewer' : '收起') : (english ? `Show all ${open.items.length}` : `显示全部 ${open.items.length} 项`)}</button>}
      </div>}
      <div className="cs-context-bubblelist">{visible.map(row => <button key={row.id} type="button" data-kind={row.kind} aria-pressed={row.id === selected} onClick={() => choose(row.id)}>
        <span>{title(row,lang)}{row.items.length > 1 ? ` ×${row.items.length}` : ''}</span><small>{units(row)}</small>
      </button>)}</div>
    </div>}
    {!breakdown && <p className="cs-context-sub">{english ? 'No request classification snapshot was recorded for this session.' : '本会话暂无请求分类快照。'}</p>}
  </section>;
}
