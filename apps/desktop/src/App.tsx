import { useCallback, useEffect, useRef, useState } from 'react';
import logo from '../build/icon.png';
import { api } from './lib/bridge.js';
import type { AppSettings, Citation, Conversation, LibraryFile, User } from './lib/types.js';
import { EMPTY_SESSION, reduceConversation, restoreConversation, type ConversationState } from './lib/conversation-state.js';
import Login from './components/Login.js';
import { Library } from './components/Library.js';
import { Settings } from './components/Settings.js';
import { SourceModal } from './components/SourceModal.js';
import { Admin } from './components/Admin.js';
import { WorkspaceMenu } from './components/WorkspaceMenu.js';
import { SessionStatusBar } from './components/SessionStatusBar.js';
import { WorkspaceShell } from './components/workspace-shell/index.js';
import { Composer, EMPTY_DRAFT, type Draft } from './components/Composer.js';
import { ConversationView, type ScrollPosition } from './components/ConversationView.js';
import { FirstRun } from './components/FirstRun.js';
import { SessionInspector } from './components/SessionInspector.js';

function historyGroups(rows: Conversation[]) {
  const now = new Date(); now.setHours(0,0,0,0);
  const previous = new Date(now); previous.setDate(now.getDate() - 1);
  const week = new Date(now); week.setDate(now.getDate() - 6);
  const groups = ['今天', '昨天', '最近七天', '更早'].map(label => ({ id: label, label, items: [] as {id:string;title:string}[] }));
  for (const row of rows) groups[row.updatedAt >= +now ? 0 : row.updatedAt >= +previous ? 1 : row.updatedAt >= +week ? 2 : 3].items.push(row);
  return groups.filter(group => group.items.length);
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [settings, setSettings] = useState<AppSettings>();
  const [rows, setRows] = useState<Conversation[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [view, setView] = useState<'chat'|'settings'|'admin'>('chat');
  const [sessions, setSessions] = useState<Record<string, ConversationState>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const opening = useRef(0);
  const scrollBySession = useRef<Record<string, ScrollPosition>>({});
  const [citation, setCitation] = useState<Citation | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [inspectMode, setInspectMode] = useState<'context'|'trace'>('context');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewFile = useCallback((file: LibraryFile) => { setPreviewId(file.id); setLibraryOpen(true); }, []);
  const [showGuide, setShowGuide] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [error, setError] = useState('');
  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason));
  const session = active ? sessions[active] ?? EMPTY_SESSION : EMPTY_SESSION;
  const key = active ?? 'draft';
  const draft = drafts[key] ?? EMPTY_DRAFT;
  const reference = useCallback((file: LibraryFile) => {
    setDrafts(previous => {
      const item = previous[key] ?? EMPTY_DRAFT;
      return { ...previous, [key]: { ...item, files: [...new Map([...item.files, file].map(row => [row.id,row])).values()] } };
    });
  }, [key]);

  useEffect(() => {
    if (!api.available) { setBooting(false); return; }
    const stop = api.onEvent(event => {
      setSessions(previous => {
        const id = event.conversationId;
        return { ...previous, [id]: reduceConversation(previous[id] ?? EMPTY_SESSION, event) };
      });
      if (event.type === 'done') void api.listConversations().then(setRows).catch(() => undefined);
    });
    void Promise.all([api.me().catch(() => null), api.settings.get()]).then(([me, saved]) => {
      setSettings(saved); if (!me?.user) return; setUser(me.user); return api.listConversations().then(setRows);
    }).catch(() => undefined).finally(() => setBooting(false));
    return stop;
  }, []);
  useEffect(() => {
    if (!settings) return;
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.setProperty('--font-size', `${settings.fontSize}px`);
  }, [settings]);

  async function open(id: string) {
    const generation = ++opening.current;
    setPreviewId(null);
    setActive(id); setView('chat'); setError('');
    try {
      await api.openConversation(id);
      const [history, usage] = await Promise.all([api.history(id), api.usage(id).catch(() => null)]);
      const restored = restoreConversation(id, history);
      setSessions(previous => previous[id]?.version ? previous : { ...previous, [id]: { ...restored, usage, version: 1 } });
    } catch (cause) { if (generation === opening.current) fail(cause); }
  }
  async function send(text: string, files: string[], scene: string) {
    if (sending.current) return;
    sending.current = true; setPending(true); setError('');
    try {
      let id = active;
      if (!id) {
        const row = await api.createConversation(); id = row.id;
        setRows(previous => [row, ...previous]);
        setActive(id);
      }
      await api.send(id, text, files, scene);
      setDrafts(previous => ({ ...previous, [key]: EMPTY_DRAFT }));
    } finally { sending.current = false; setPending(false); }
  }
  async function update(patch: Partial<AppSettings>) {
    setSettings(await api.settings.set(patch));
    void api.prefs.apply().catch(() => undefined);
  }
  async function logout() {
    await api.logout(); setUser(null); scrollBySession.current = {}; setSessions({}); setRows([]); setDrafts({}); setActive(null); setShowGuide(false); setLibraryOpen(false); setContextOpen(false); setPreviewId(null); setView('chat');
  }
  if (booting) return <div className="empty">正在启动 CitrusScholar…</div>;
  if (!user || !settings) return <Login onDone={async (next) => {
    try { const [saved, conversations] = await Promise.all([api.settings.get(), api.listConversations()]); setSettings(saved); setRows(conversations); setUser(next as User); }
    catch (cause) { fail(cause); throw cause; }
  }} />;

  const newSession = () => { ++opening.current; setPreviewId(null); setActive(null); setView('chat'); setError(''); };
  const zoom = (action: 'in'|'out'|'reset') => () => { void api.window.zoom(action).catch(fail); };
  const edit = (action: 'cut'|'copy'|'paste'|'selectAll') => () => { void api.window.edit(action).catch(fail); };
  return <div className="csws-layout">
    <WorkspaceMenu menus={[
      {label:'文件',commands:[{label:'新会话',action:newSession},{label:'设置',action:()=>setView('settings')}]},
      {label:'编辑',commands:[{label:'剪切',shortcut:'Ctrl+X',action:edit('cut')},{label:'复制',shortcut:'Ctrl+C',action:edit('copy')},{label:'粘贴',shortcut:'Ctrl+V',action:edit('paste')},{label:'全选',shortcut:'Ctrl+A',action:edit('selectAll')}]},
      {label:'视图',commands:[{label:'放大',shortcut:'Ctrl++',action:zoom('in')},{label:'缩小',shortcut:'Ctrl+−',action:zoom('out')},{label:'实际大小',shortcut:'Ctrl+0',action:zoom('reset')}]},
      {label:'帮助',commands:[{label:'关于 CitrusScholar',action:()=>setShowAbout(true)}]},
    ]} />
    <WorkspaceShell historyGroups={historyGroups(rows)} activeSessionId={active} onSelectSession={id => void open(id)} onNewSession={newSession}
      account={{ name: user.display_name || user.username, detail: user.role === 'admin' ? '管理员' : '个人账户', actions: [
        { id:'settings', label:'设置', onSelect:()=>setView('settings') },
        ...(user.role === 'admin' ? [{ id:'admin', label:'系统管理', onSelect:()=>setView('admin') }] : []),
        { id:'logout', label:'退出登录', danger:true, onSelect:()=>void logout().catch(fail) },
      ] }}
      libraryOpen={libraryOpen} onLibraryOpenChange={open => { setLibraryOpen(open); if (!open) setPreviewId(null); }} contextOpen={contextOpen} onContextOpenChange={setContextOpen}
      library={<Library sessionId={active} visible={libraryOpen} refreshKey={draft.files.length} onReference={reference} previewId={previewId} onClearPreview={() => setPreviewId(null)} />}
      context={contextOpen ? <SessionInspector key={active ?? 'none'} id={active} version={session.version} running={session.running} usage={session.usage} mode={inspectMode} onMode={setInspectMode} /> : <div />}
      brand={<div className="csws-brand-lockup"><img src={logo} width={23} height={23} alt="" draggable={false} /><strong>CitrusScholar</strong></div>}
      railActions={[{id:'guide',label:'使用指南与科研环境',onSelect:()=>setShowGuide(true),icon:<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5z" strokeLinejoin="round"/></svg>}]}
      header={error ? <div className="csws-work-error" role="alert">{error}</div> : undefined}
      contextInComposer>
      {view === 'chat' && <ConversationView key={key} rounds={session.rounds} position={scrollBySession.current[key]} savePosition={value => { scrollBySession.current[key] = value; }} onCitation={setCitation} onReference={reference} onPreview={previewFile}>
        {session.queued > 0 && <div className="queue-caption">任务队列 · {session.queued} 条</div>}
        <Composer draft={draft} onDraft={patch => setDrafts(previous => ({ ...previous, [key]: { ...(previous[key] ?? EMPTY_DRAFT), ...patch } }))}
          status={<SessionStatusBar usage={session.usage} rounds={session.rounds.length} active={!!active} expanded={contextOpen && inspectMode==='context'}
        onContext={()=>{setContextOpen(!contextOpen || inspectMode!=='context');setInspectMode('context');}}
        onTrace={()=>{setInspectMode('trace');setContextOpen(true);}}
        onLog={()=>{if(active) void api.diagnostics.export(active).then(out=>{if(out.status==='unavailable')setError('当前没有可导出的会话日志');}).catch(fail);}} />}
          running={session.running} pending={pending} onSend={send} onStop={() => { if (active) void api.abort(active).catch(fail); }}
          autoWeb={settings.autoWeb} onWeb={()=>void update({autoWeb:!settings.autoWeb}).catch(fail)} onLibrary={()=>setLibraryOpen(true)} onPreview={previewFile} />
      </ConversationView>}
      {view === 'settings' && <div className="workspace-page"><Settings settings={settings} onChange={setSettings} /></div>}
      {view === 'admin' && user.role === 'admin' && <div className="workspace-page"><Admin /></div>}
    </WorkspaceShell>
    {citation && <SourceModal citation={citation} onClose={() => setCitation(null)} />}
    {(showGuide || !settings.onboardingComplete) && <FirstRun onClose={() => { setShowGuide(false); void update({ onboardingComplete:true }).catch(fail); }} />}
    {showAbout && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-label="关于 CitrusScholar"><h3>CitrusScholar v0.91</h3><p>科研桌面工作台</p><button type="button" className="btn" autoFocus onClick={()=>setShowAbout(false)}>关闭</button></section></div>}
  </div>;
}
