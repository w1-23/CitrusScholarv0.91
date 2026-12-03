import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { LibraryFile } from '../lib/types.js';
import { api } from '../lib/bridge.js';
import { useLocale } from '../lib/locale.js';
import { SCENARIOS } from '../lib/scenarios.js';
import { AttachmentCards } from './ArtifactFiles.js';
import { ActionMenu, ChoiceMenu } from './ActionMenu.js';
import './composer-submissions.css';

export interface Draft { text: string; files: LibraryFile[]; scene: string }
export const EMPTY_DRAFT: Draft = { text: '', files: [], scene: '' };
export type Delivery = 'steer' | 'followUp';
export type SendDraft = (text: string, ids: string[], scene: string, delivery: Delivery, displayText?: string, submissionId?: string) => Promise<void>;

export function sendDraft(draft: Draft, onSend: SendDraft, delivery: Delivery, submissionId?: string, attachmentOnly = '请查看随本轮附上的资料。') {
  const scene = SCENARIOS.find(item => item.id === draft.scene);
  const text = draft.text.trim() || attachmentOnly;
  const prompt = scene ? `${text}\n\n【科研场景：${scene.title}】\n${scene.prompt}` : text;
  return onSend(prompt, draft.files.map(file => file.id), draft.scene, delivery, text, submissionId);
}

const sceneTitles: Record<string, string> = {
  'data-audit': 'Data audit', 'reference-verification': 'Reference verification',
  figure: 'Figure preparation', integrity: 'Research integrity',
};

export function Composer({ draft, onDraft, running, pending, onSend, onStop, autoWeb, onWeb, onLibrary, onPreview, status,
  onStage, editId, onCancelEdit, submissions }: {
  status?: ReactNode;
  submissions?: ReactNode;
  draft: Draft; onDraft: (patch: Partial<Draft>) => void; running: boolean; pending: boolean;
  onSend: SendDraft; onStop: () => void; onStage?: (draft: Draft) => void;
  editId?: string; onCancelEdit?: () => void;
  autoWeb: boolean; onWeb: () => void; onLibrary: () => void; onPreview: (file: LibraryFile) => void;
}) {
  const { t, errorText } = useLocale();
  const [error, setError] = useState<{ cause: unknown; operation: 'send' | 'import' }>();
  const [importing, setImporting] = useState(false);
  const importInFlight = useRef(false);
  const sendInFlight = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const latestFiles = useRef(draft.files);
  useLayoutEffect(() => { latestFiles.current = draft.files; }, [draft.files]);
  useLayoutEffect(() => { if (editId) editor.current?.focus(); }, [editId]);

  async function attach(operation: () => Promise<LibraryFile[]>) {
    if (importInFlight.current || sendInFlight.current) return;
    importInFlight.current = true;
    setImporting(true); setError(undefined);
    try {
      const rows = await operation();
      if (rows.length) {
        latestFiles.current = [...new Map([...latestFiles.current, ...rows].map(file => [file.id, file])).values()];
        onDraft({ files: latestFiles.current });
      }
    } catch (cause) { setError({ cause, operation: 'import' }); }
    finally { importInFlight.current = false; setImporting(false); }
  }
  useLayoutEffect(() => api.library.onDrop(importFiles => void attach(importFiles)));

  const blocked = pending || importing || !(draft.text.trim() || draft.files.length);
  const stageLabel = editId ? t('保存改动', 'Save changes') : t('保存为待提交', 'Save for submission');
  const deliveryLabel = t('消息投递方式', 'Message delivery options');
  const stage = () => { if (!blocked && !importInFlight.current && !sendInFlight.current) onStage?.({ ...draft, files: [...draft.files] }); };
  async function send(delivery: Delivery) {
    if (blocked || editId || importInFlight.current || sendInFlight.current) return;
    sendInFlight.current = true;
    setError(undefined);
    try { await sendDraft(draft, onSend, delivery, undefined, t('请查看随本轮附上的资料。', 'Please review the files attached to this message.')); }
    catch (cause) { setError({ cause, operation: 'send' }); }
    finally { sendInFlight.current = false; }
  }
  const errorLabel = error && errorText(error.cause, error.operation === 'send'
    ? t('消息提交失败，请重试。', 'The message could not be submitted. Try again.')
    : t('无法添加附件，请重试。', 'The attachments could not be added. Try again.'));

  return <div className="compose-region"><div className="compose-dock">{submissions}<form className="compose-box" onSubmit={event => {
    event.preventDefault();
    if (editId || running) stage(); else void send('followUp');
  }}>
    {editId && <div className="cs-compose-edit" role="status">
      {t('正在编辑待提交消息', 'Editing a pending message')}
      <button type="button" className="btn" onClick={onCancelEdit}>{t('取消编辑', 'Cancel edit')}</button>
    </div>}
    <AttachmentCards files={draft.files} compact onPreview={onPreview} onRemove={file => onDraft({ files: draft.files.filter(item => item.id !== file.id) })} />
    <textarea ref={editor} aria-label={t('消息', 'Message')} placeholder={t('有什么想做的？', 'What would you like to do?')} rows={2}
      value={draft.text} onChange={event => onDraft({ text: event.target.value })}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey) return;
        const modified = event.ctrlKey || event.metaKey;
        if (event.shiftKey && !modified) return;
        if (editId || (running && !modified)) {
          if (!onStage) return;
          event.preventDefault(); stage(); return;
        }
        event.preventDefault();
        void send(running && event.shiftKey ? 'steer' : 'followUp');
      }} />
    <div className="compose-actions">
      <button className="compose-icon" type="button" disabled={importing} title={t('添加本地附件', 'Add local attachments')} aria-label={t('添加本地附件', 'Add local attachments')} onClick={() => void attach(() => api.library.add('attachment'))}><Glyph name="plus" /></button>
      <button className="compose-icon" type="button" title={t('从资料库引用', 'Attach from library')} aria-label={t('从资料库引用', 'Attach from library')} onClick={onLibrary}><Glyph name="folder" /></button>
      <ChoiceMenu label={t('科研场景', 'Research scenario')} value={draft.scene} onChange={scene => onDraft({ scene })} options={[{ value: '', label: t('科研场景 · 自动', 'Research scenario · Auto') }, ...SCENARIOS.map(scene => ({ value: scene.id, label: t(scene.title, sceneTitles[scene.id] ?? scene.id) }))]} />
      <button className="compose-icon" type="button" title={t('允许主动公网搜索和网页浏览', 'Allow proactive public web search and browsing')} aria-label={t('允许主动公网检索', 'Allow proactive public web search')} aria-pressed={autoWeb} onClick={onWeb}><Glyph name="web" /></button>
      <div className="compose-spacer" />
      {editId && onStage ? <button className="cs-compose-save btn" type="button" disabled={blocked} onClick={stage}>{stageLabel}</button>
        : (running || onStage) && <ActionMenu label={deliveryLabel} align="end" placement="top" triggerClassName="cs-compose-delivery-trigger"
          trigger={<><Glyph name="deliver" /><span className="cs-compose-delivery-text">{t('投递', 'Delivery')}</span></>}
          items={[
            ...(running ? [
              { id: 'steer', label: <>{t('插入当前任务', 'Steer current task')} <kbd>Ctrl/⌘+⇧+↵</kbd></>, disabled: blocked, onSelect: () => void send('steer') },
              { id: 'followUp', label: <>{t('完成后追加', 'Send after current task')} <kbd>Ctrl/⌘+↵</kbd></>, disabled: blocked, onSelect: () => void send('followUp') },
            ] : []),
            ...(onStage ? [{ id: 'stage', label: stageLabel, disabled: blocked, onSelect: stage }] : []),
          ]} />}
      <div className="cs-compose-primary-slot">{running
        ? <button className="compose-send cs-compose-stop" type="button" aria-label={t('停止', 'Stop')} title={t('停止当前任务', 'Stop current task')} onClick={onStop}><Glyph name="stop" /></button>
        : <button className="compose-send" type="submit" disabled={blocked || !!editId} aria-label={t('发送', 'Send')} title={t('发送', 'Send')}><Glyph name="up" /></button>}</div>
    </div>
    {errorLabel && <p role="alert" className="compose-error">{errorLabel}</p>}
  </form>{status}</div></div>;
}

function Glyph({ name }: { name: string }) {
  const paths: Record<string, string> = { plus: 'M12 5v14M5 12h14', up: 'M12 19V5m-6 6 6-6 6 6', stop: 'M7 7h10v10H7z', deliver: 'M4 7h16M4 12h16M4 17h10m3-1 2 2 2-2', folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', web: 'M2 12h20M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 0a5 10 0 1 0 0 20 5 10 0 0 0 0-20Z' };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
