import { useMemo } from 'react';
import { ContextRing } from './ContextRing.js';
import { ActionMenu } from './ActionMenu.js';
import type { Usage } from '../lib/conversation-state.js';
import { useLocale } from '../lib/locale.js';

export function SessionStatusBar({ usage, rounds, active, expanded, onContext, onTrace, onLog }: {
  usage: Usage | null; rounds: number; active: boolean; expanded: boolean;
  onContext: () => void; onTrace: () => void; onLog: () => void;
}) {
  const { t, language } = useLocale();
  const compact = useMemo(() => new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }), [language]);
  const requestCount = usage?.requestCount;
  const last = usage?.requests?.at(-1);
  const input = last ? last.input + last.cacheRead + last.cacheWrite : 0;
  const hit = input && last ? Math.round(100 * last.cacheRead / input) : null;
  const context = t('上下文概览', 'Context overview');
  return <footer className="csws-status" aria-label={t('会话状态', 'Conversation status')}>
    <span>{t(`${rounds} 轮`, `${rounds} ${rounds === 1 ? 'round' : 'rounds'}`)}{requestCount != null && t(` · ${requestCount} 次请求`, ` · ${requestCount} ${requestCount === 1 ? 'request' : 'requests'}`)}</span>
    {last && <span title={t('最近一次请求的实际用量', 'Reported usage for the latest request')}>{compact.format(last.total)} tokens{hit !== null && t(` · 缓存命中 ${hit}%`, ` · ${hit}% cache hit`)}</span>}
    <button type="button" className="context-button" title={context} aria-label={context} aria-expanded={expanded} onClick={onContext}><ContextRing used={usage?.tokens ?? null} total={usage?.contextWindow ?? 0} /></button>
    <ActionMenu className="cs-session-actions" label={t('会话操作', 'Conversation actions')} trigger="⋯" placement="top" items={[
      { id: 'trace', label: t('查看会话轨迹', 'View conversation trace'), disabled: !active, onSelect: onTrace },
      { id: 'log', label: t('会话日志…', 'Export conversation log…'), disabled: !active, onSelect: onLog },
    ]} />
  </footer>;
}
