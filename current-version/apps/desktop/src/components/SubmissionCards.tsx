import { useId } from 'react';
import type { Delivery, Draft } from './Composer.js';
import { useLocale, type Translate } from '../lib/locale.js';
import { ActionMenu } from './ActionMenu.js';
import './composer-submissions.css';

export interface SubmissionCard {
  id: string;
  draft: Draft;
  state: 'draft' | 'sending' | 'steer' | 'followUp' | 'sent' | 'failed';
  error?: string;
}

const mutable = (item: SubmissionCard) => item.state === 'draft' || item.state === 'failed';
const stateLabel = (state: SubmissionCard['state'], t: Translate) => ({
  draft: t('待提交', 'Not submitted'), sending: t('提交中', 'Submitting'),
  steer: t('等待插入', 'Steering queued'), followUp: t('已排入后续', 'Follow-up queued'),
  sent: t('已投递', 'Delivered'), failed: t('提交失败', 'Submission failed'),
})[state];

export function SubmissionCards({ items, onEdit, onDelete, onMove, onSubmit, running = true, disabled = false }: {
  items: readonly SubmissionCard[];
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onSubmit: (id: string, delivery: Delivery) => void;
  running?: boolean;
  disabled?: boolean;
}) {
  const { t, language } = useLocale();
  const id = useId();
  if (!items.length) return null;
  const drafts = items.filter(mutable);
  const positions = new Map(drafts.map((item, i) => [item.id, i]));
  return <section className="cs-submissions" aria-labelledby={id}>
    <h3 id={id}>{t('消息投递', 'Message submissions')}</h3>
    <ol className="cs-submissions-list">
      {items.map((item, index) => {
        const { id, draft, state, error } = item;
        const position = positions.get(id);
        const count = draft.files.length;
        const number = (index + 1).toLocaleString(language);
        const itemLabel = t(`消息 ${number} 的操作`, `Actions for message ${number}`);
        const tooltip = draft.text.trim() || (count ? draft.files.map(file => file.name).join(', ') : '');
        return <li key={id} className="cs-submission" data-state={state}>
          <div className="cs-submission-copy">
            <div className="cs-submission-message" title={tooltip}>{tooltip || t('空草稿', 'Empty draft')}</div>
            {count > 0 && <small title={draft.files.map(file => file.name).join('\n')}>{t(`${count} 个附件`, `${count} ${count === 1 ? 'attachment' : 'attachments'}`)}</small>}
          </div>
          <span className="cs-submission-state" title={error}>{stateLabel(state, t)}</span>
          {position !== undefined && <ActionMenu label={itemLabel} placement="top" triggerClassName="cs-submission-menu-trigger"
            trigger={<span aria-hidden="true">⋯</span>}
            items={disabled ? [] : [
              ...(running ? [
                { id: 'steer', label: t('插入当前任务', 'Steer current task'), onSelect: () => onSubmit(id, 'steer') },
                { id: 'followUp', label: t('完成后追加', 'Send after current task'), onSelect: () => onSubmit(id, 'followUp') },
              ] : [{ id: 'send', label: t('发送', 'Send'), onSelect: () => onSubmit(id, 'followUp') }]),
              { id: 'edit', label: t('编辑', 'Edit'), onSelect: () => onEdit(id) },
              { id: 'up', label: t('上移', 'Move up'), disabled: position === 0, onSelect: () => onMove(id, -1) },
              { id: 'down', label: t('下移', 'Move down'), disabled: position === drafts.length - 1, onSelect: () => onMove(id, 1) },
              { id: 'delete', label: t('删除待提交消息', 'Delete pending message'), danger: true, onSelect: () => onDelete(id) },
            ]} />}
        </li>;
      })}
    </ol>
  </section>;
}
