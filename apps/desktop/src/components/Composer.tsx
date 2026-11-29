import type { ReactNode } from "react";
import { useLayoutEffect, useRef, useState } from 'react';
import type { LibraryFile } from '../lib/types.js';
import { api } from '../lib/bridge.js';
import { AttachmentCards } from './ArtifactFiles.js';
import { ChoiceMenu } from './ActionMenu.js';
import { SCENARIOS } from '../lib/scenarios.js';

export interface Draft { text: string; files: LibraryFile[]; scene: string }
export const EMPTY_DRAFT: Draft = { text: '', files: [], scene: '' };

export function Composer({ draft, onDraft, running, pending, onSend, onStop, autoWeb, onWeb, onLibrary, onPreview, status }: {
  status?: ReactNode;
  draft: Draft; onDraft: (patch: Partial<Draft>) => void; running: boolean; pending: boolean;
  onSend: (text: string, ids: string[], scene: string) => Promise<void>; onStop: () => void;
  autoWeb: boolean; onWeb: () => void; onLibrary: () => void; onPreview: (file: LibraryFile) => void;
}) {
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const importInFlight = useRef(false);
  const latestFiles = useRef(draft.files);
  useLayoutEffect(() => { latestFiles.current = draft.files; }, [draft.files]);
  async function attach(operation: () => Promise<LibraryFile[]>) {
    if (importInFlight.current) return;
    importInFlight.current = true;
    setImporting(true); setError('');
    try {
      const rows = await operation();
      if (rows.length) {
        latestFiles.current = [...new Map([...latestFiles.current, ...rows].map(file => [file.id, file])).values()];
        onDraft({ files: latestFiles.current });
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { importInFlight.current = false; setImporting(false); }
  }
  useLayoutEffect(() => api.library.onDrop(importFiles => void attach(importFiles)));
  async function send() {
    if (pending || importing || !(draft.text.trim() || draft.files.length)) return;
    setError('');
    const scene = SCENARIOS.find(item => item.id === draft.scene);
    const text = draft.text.trim() || '请查看随本轮附上的资料。';
    try { await onSend(scene ? `${text}\n\n【科研场景：${scene.title}】\n${scene.prompt}` : text, draft.files.map(file => file.id), draft.scene); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }
  return <div className="compose-region"><div className="compose-dock"><form className="compose-box" onSubmit={event => { event.preventDefault(); void send(); }}>
    <AttachmentCards files={draft.files} compact onPreview={onPreview} onRemove={file => onDraft({ files: draft.files.filter(item => item.id !== file.id) })} />
    <textarea aria-label="消息" placeholder="有什么想做的？" rows={2} value={draft.text} onChange={event => onDraft({ text: event.target.value })}
      onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); } }} />
    <div className="compose-actions">
      <button className="compose-icon" type="button" disabled={importing} title="添加本地附件" aria-label="添加本地附件" onClick={() => void attach(() => api.library.add('attachment'))}><Glyph name="plus" /></button>
      <button className="compose-icon" type="button" title="从资料库引用" aria-label="从资料库引用" onClick={onLibrary}><Glyph name="folder" /></button>
      <ChoiceMenu label="科研场景" value={draft.scene} onChange={scene => onDraft({ scene })} options={[{ value: '', label: '科研场景 · 自动' }, ...SCENARIOS.map(scene => ({ value: scene.id, label: scene.title }))]} />
      <button className="compose-icon" type="button" title="允许主动公网搜索和网页浏览" aria-label="允许主动公网检索" aria-pressed={autoWeb} onClick={onWeb}><Glyph name="web" /></button>
      <div className="compose-spacer" />
      {running && <button className="compose-icon" type="button" aria-label="停止" title="停止" onClick={onStop}><Glyph name="stop" /></button>}
      <button className="compose-send" type="submit" disabled={pending || importing || !(draft.text.trim() || draft.files.length)} aria-label={running ? '加入队列' : '发送'} title={running ? '加入任务队列' : '发送'}><Glyph name="up" /></button>
    </div>
    {error && <p role="alert" className="compose-error">{error}</p>}
  </form>{status}</div></div>;
}

function Glyph({ name }: { name: string }) {
  const paths: Record<string, string> = { plus: 'M12 5v14M5 12h14', up: 'M12 19V5m-6 6 6-6 6 6', stop: 'M7 7h10v10H7z', x: 'm6 6 12 12M18 6 6 18', folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', web: 'M2 12h20M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 0a5 10 0 1 0 0 20 5 10 0 0 0 0-20Z' };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
