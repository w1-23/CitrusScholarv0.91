import { useWorkspaceLayers } from "./lib/workspace-layers.js";
import { SubmissionCards, type SubmissionCard } from "./components/SubmissionCards.js";
import { ProjectWorkspace } from "./components/ProjectWorkspace.js";
import { About } from "./components/About.js";
import { LocaleProvider, resolveUiLanguage, useLocale, type UiLanguage } from "./lib/locale.js";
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
import { Composer, EMPTY_DRAFT, sendDraft, type Delivery, type Draft } from './components/Composer.js';
import { ConversationView, type ScrollPosition } from './components/ConversationView.js';
import { FirstRun } from './components/FirstRun.js';
import { SessionInspector } from './components/SessionInspector.js';

function historyGroups(rows: Conversation[], t: (zh:string,en:string)=>string) {
  const now = new Date(); now.setHours(0,0,0,0);
  const previous = new Date(now); previous.setDate(now.getDate() - 1);
  const week = new Date(now); week.setDate(now.getDate() - 6);
  const groups = [['today',t('今天','Today')],['yesterday',t('昨天','Yesterday')],['week',t('最近七天','Last 7 days')],['older',t('更早','Earlier')]].map(([id,label]) => ({ id, label, items: [] as {id:string;title:string}[] }));
  for (const row of rows) groups[row.updatedAt >= +now ? 0 : row.updatedAt >= +previous ? 1 : row.updatedAt >= +week ? 2 : 3].items.push(row);
  return groups.filter(group => group.items.length);
}

export default function App() {
  const [language, setLanguage] = useState<UiLanguage>(resolveUiLanguage);
  return <LocaleProvider language={language}><DesktopApp setLanguage={setLanguage} /></LocaleProvider>;
}

function DesktopApp({setLanguage}:{setLanguage:(value:UiLanguage)=>void}) {
  const {t,language,errorText} = useLocale();
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [settings, setSettings] = useState<AppSettings>();
  const [rows, setRows] = useState<Conversation[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [view, setView] = useState<'chat'|'settings'|'admin'>('chat');
  const [sessions, setSessions] = useState<Record<string, ConversationState>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [submissions,setSubmissions] = useState<Record<string,SubmissionCard[]>>({});
  const [editId,setEditId] = useState<string>();
  const queueSnapshot = useRef(new Map<string, Set<string>>());
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const opening = useRef(0);
  const scrollBySession = useRef<Record<string, ScrollPosition>>({});
  const baseLayers = useRef<HTMLDivElement>(null);
  const [modal, setModal] = useState<'guide'|'about'|'discard'|Citation|null>(null);
  const [settingsDirty,setSettingsDirty] = useState(false);
  const afterDiscard = useRef<(() => void) | null>(null);
  const proceed = (action:()=>void) => {
    if (view==='settings' && settingsDirty) { afterDiscard.current=action; setModal('discard'); } else action();
  };
  const setCitation = (item: Citation|null) => setModal(item);
  const citation = typeof modal==='object' ? modal : null;
  const [jump,setJump] = useState<{id:string;revision:number;session:string|null}>();
  const [projectId,setProjectId] = useState<string|null>(null);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [pane, setPane] = useState<'library'|'context'|null>(null);
  const libraryOpen = pane==='library', contextOpen = pane==='context';
  const setLibraryOpen = useCallback((open:boolean) => setPane(previous => open ? 'library' : previous==='library' ? null : previous),[]);
  const setContextOpen = (open:boolean) => setPane(previous => open ? 'context' : previous==='context' ? null : previous);
  const [inspectMode, setInspectMode] = useState<'context'|'trace'>('context');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewFile = useCallback((file: LibraryFile) => { setPreviewId(file.id); setLibraryOpen(true); }, []);
  const setShowGuide = (open:boolean) => setModal(open ? 'guide' : null);
  const setShowAbout = (open:boolean) => setModal(open ? 'about' : null);
  useEffect(() => { if(user && settings && !settings.onboardingComplete) setModal(value => value ?? 'guide'); },[user,settings?.onboardingComplete]);
  const [error, setError] = useState('');
  const fail = (reason: unknown) => setError(errorText(reason));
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
    const offRevision = api.library.onRevision(setLibraryRevision);
    const stop = api.onEvent(event => {
      if (event.type === 'conversation_updated') {
        const title = event.detail?.title;
        if (typeof title === 'string') setRows(previous => previous.map(row => row.id === event.conversationId ? { ...row, title } : row));
        return;
      }
      const id = event.conversationId;
      if (event.type === 'queue') {
        const followUp = new Set<string>(event.detail?.followUp ?? []), steering = new Set<string>(event.detail?.steering ?? []);
        queueSnapshot.current.set(id, new Set([...followUp,...steering]));
        setSubmissions(previous=>({...previous,[id]:(previous[id]??[]).map(item=>steering.has(item.id)?{...item,state:'steer'}:followUp.has(item.id)?{...item,state:'followUp'}:item)}));
      }
      if (event.type === 'message_start' && event.detail?.role==='user' && event.detail.submissionId) {
        setSubmissions(previous=>({...previous,[id]:(previous[id]??[]).filter(item=>item.id!==event.detail.submissionId)}));
      }
      if (event.type === 'done' && event.detail?.aborted) {
        const retained = queueSnapshot.current.get(id);
        setSubmissions(previous=>({...previous,[id]:(previous[id]??[]).map(item=>['steer','followUp'].includes(item.state) && !retained?.has(item.id) ? {...item,state:'draft'} : item)}));
      }
      setSessions(previous => {
        const id = event.conversationId;
        return { ...previous, [id]: reduceConversation(previous[id] ?? EMPTY_SESSION, event) };
      });
      if (event.type === 'done') void api.listConversations().then(setRows).catch(() => undefined);
    });
    void Promise.all([api.me().catch(() => null), api.settings.get()]).then(([me, saved]) => {
      setSettings(saved); if (!me?.user) return; setUser(me.user); return api.listConversations().then(setRows);
    }).catch(() => undefined).finally(() => setBooting(false));
    return () => { stop(); offRevision(); };
  }, []);
  useEffect(() => {
    if (!settings) return;
    setLanguage(resolveUiLanguage(settings.uiLanguage));
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.style.setProperty('--font-size', `${settings.fontSize}px`);
  }, [settings]);

  async function open(id: string) {
    const generation = ++opening.current;
    setPreviewId(null);
    setEditId(undefined); setActive(id); setView('chat'); setError('');
    try {
      await api.openConversation(id);
      const [history, usage] = await Promise.all([api.history(id), api.usage(id).catch(() => null)]);
      const restored = restoreConversation(id, history);
      setSessions(previous => previous[id]?.version ? previous : { ...previous, [id]: { ...restored, usage, version: 1 } });
    } catch (cause) { if (generation === opening.current) fail(cause); }
  }
  async function send(text: string, files: string[], scene: string, delivery: Delivery, displayText?: string, existingId?: string) {
    if (sending.current) throw new Error('Submission in progress');
    sending.current = true; setPending(true); setError('');
    let id = active;
    const submissionId = existingId ?? crypto.randomUUID();
    const snapshot = existingId ? (submissions[key] ?? []).find(item=>item.id===existingId)?.draft ?? draft : draft;
    try {
      if (!id) {
        const row = await api.createConversation(projectId ?? undefined); id = row.id;
        setRows(previous => [row, ...previous]);
        setDrafts(previous=>({...previous,[row.id]:previous[key]??EMPTY_DRAFT}));
        setActive(id);
      }
      const target = id;
      setSubmissions(previous=>{
        const source = previous[key] ?? [];
        const list = key===target ? source : [...(previous[target]??[]),...source];
        const item:SubmissionCard = {id:submissionId,draft:snapshot,state:'sending'};
        return {...previous,...(key===target?{}:{[key]:[]}),[target]:list.some(row=>row.id===submissionId)?list.map(row=>row.id===submissionId?item:row):[...list,item]};
      });
      await api.send(target, text, files, scene, delivery, submissionId, displayText);
      if (!existingId) setDrafts(previous => ({ ...previous, [key]: EMPTY_DRAFT, [target]:EMPTY_DRAFT }));
    } catch(cause) {
      if (id) setSubmissions(previous=>({...previous,[id!]: (previous[id!]??[]).flatMap(item=>item.id!==submissionId?[item]:existingId?[{...item,state:'failed',error:errorText(cause)}]:[])}));
      throw cause;
    } finally { sending.current = false; setPending(false); }
  }
  const cardList = submissions[key] ?? [];
  const updateCards = (transform:(items:SubmissionCard[])=>SubmissionCard[]) => setSubmissions(previous=>({...previous,[key]:transform(previous[key]??[])}));
  const replaceDraft = (value:Draft) => setDrafts(previous=>({...previous,[key]:value}));
  const stage = (value:Draft) => {
    const item: SubmissionCard = {id:editId ?? crypto.randomUUID(),draft:value,state:'draft'};
    updateCards(items=>editId ? items.map(row=>row.id===editId?item:row):[...items,item]);
    setEditId(undefined); replaceDraft(EMPTY_DRAFT);
  };
  const editCard = (id:string) => {
    const item = cardList.find(row=>row.id===id);
    if (!item || (item.state!=='draft' && item.state!=='failed')) return;
    if (!editId && (draft.text.trim() || draft.files.length)) {
      const saved:SubmissionCard={id:crypto.randomUUID(),draft,state:'draft'};
      updateCards(items=>[...items,saved]);
    }
    replaceDraft(item.draft); setEditId(id);
  };
  const moveCard = (id:string,direction:-1|1) => updateCards(items=>{
    const indexes = items.flatMap((item,index)=>item.state==='draft'||item.state==='failed'?[index]:[]);
    const from = indexes.findIndex(index=>items[index].id===id), a=indexes[from], b=indexes[from+direction];
    if (from<0 || b===undefined) return items;
    const next=items.slice(); [next[a],next[b]]=[next[b],next[a]]; return next;
  });
  const submitCard = (id:string,delivery:Delivery) => {
    const item=cardList.find(row=>row.id===id);
    if(!item || (item.state!=='draft' && item.state!=='failed')) return;
    void sendDraft(item.draft,send,delivery,id,t('请查看随本轮附上的资料。','Please review the attached files.')).catch(fail);
  };
  async function update(patch: Partial<AppSettings>) {
    setSettings(await api.settings.set(patch));
    void api.prefs.apply().catch(() => undefined);
  }
  async function logout() {
    await api.logout(); setUser(null); scrollBySession.current = {}; setSessions({}); setRows([]); setDrafts({}); setSubmissions({}); queueSnapshot.current.clear(); setEditId(undefined); setActive(null); setShowGuide(false); setLibraryOpen(false); setContextOpen(false); setPreviewId(null); setView('chat');
  }
  useWorkspaceLayers(baseLayers, !!modal, () => {
    if (modal) { afterDiscard.current=null; setModal(null); return true; }
    if (pane) { setPane(null); return true; }
    if (view!=='chat') { proceed(()=>setView('chat')); return true; }
    return false;
  });
  if (booting) return <div className="empty">{t("正在启动 CitrusScholar…","Starting CitrusScholar…")}</div>;
  if (!user || !settings) return <Login onLanguageChange={value=>{setLanguage(value);if(api.available)void api.settings.set({uiLanguage:value}).then(setSettings).catch(fail);}} onDone={async (next) => {
    try { const [saved, conversations] = await Promise.all([api.settings.get(), api.listConversations()]); setSettings(saved); setRows(conversations); setUser(next as User); }
    catch (cause) { fail(cause); throw cause; }
  }} />;

  const newSession = () => proceed(() => { ++opening.current; setPreviewId(null); setEditId(undefined); setActive(null); setView('chat'); setError(''); });
  const zoom = (action: 'in'|'out'|'reset') => () => { void api.window.zoom(action).catch(fail); };
  const edit = (action: 'cut'|'copy'|'paste'|'selectAll') => () => { void api.window.edit(action).catch(fail); };
  return <>
    <div className="csws-layout" ref={baseLayers}>
    <WorkspaceMenu menus={[
      {label:t('文件','File'),commands:[{label:t('新会话','New conversation'),action:newSession},{label:t('设置','Settings'),action:()=>(setPane(null),setView('settings'))}]},
      {label:t('编辑','Edit'),commands:[{label:t('剪切','Cut'),shortcut:'Ctrl+X',action:edit('cut')},{label:t('复制','Copy'),shortcut:'Ctrl+C',action:edit('copy')},{label:t('粘贴','Paste'),shortcut:'Ctrl+V',action:edit('paste')},{label:t('全选','Select all'),shortcut:'Ctrl+A',action:edit('selectAll')}]},
      {label:t('视图','View'),commands:[{label:t('放大','Zoom in'),shortcut:'Ctrl++',action:zoom('in')},{label:t('缩小','Zoom out'),shortcut:'Ctrl+−',action:zoom('out')},{label:t('实际大小','Actual size'),shortcut:'Ctrl+0',action:zoom('reset')}]},
      {label:t('帮助','Help'),commands:[{label:t('关于 CitrusScholar','About CitrusScholar'),action:()=>setShowAbout(true)}]},
    ]} />
    <WorkspaceShell historyGroups={historyGroups(rows,t)} activeSessionId={active} onSelectSession={id=>proceed(()=>void open(id))} onNewSession={newSession}
      account={{ name: user.display_name || user.username, detail: user.role === 'admin' ? t('管理员','Administrator') : t('个人账户','Personal account'), actions: [
        { id:'settings', label:t('设置','Settings'), onSelect:()=>(setPane(null),setView('settings')) },
        ...(user.role === 'admin' ? [{ id:'admin', label:t('系统管理','Administration'), onSelect:()=>proceed(()=>{setPane(null);setView('admin');}) }] : []),
        { id:'logout', label:t('退出登录','Sign out'), danger:true, onSelect:()=>proceed(()=>void logout().catch(fail)) },
      ] }}
      libraryOpen={libraryOpen} onLibraryOpenChange={open=>proceed(()=>{if(open)setView('chat');setLibraryOpen(open);if(!open)setPreviewId(null);})} contextOpen={contextOpen} onContextOpenChange={setContextOpen}
      library={<Library sessionId={active} visible={libraryOpen} refreshKey={libraryRevision} onReference={reference} previewId={previewId} onClearPreview={() => setPreviewId(null)} />}
      context={<SessionInspector key={active ?? 'none'} id={active} version={session.version} visible={contextOpen} running={session.running} usage={session.usage} mode={inspectMode} onMode={setInspectMode} onJump={ordinal=>{const row=session.rounds[ordinal-1];if(row)setJump(previous=>({id:row.id,revision:(previous?.revision ?? 0)+1,session:active}));}} />}
      brand={<div className="csws-brand-lockup"><img src={logo} width={23} height={23} alt="" draggable={false} /><strong>CitrusScholarRSI</strong></div>}
      railActions={[{id:'guide',label:t('使用指南与科研环境','Guide and research environment'),onSelect:()=>setShowGuide(true),icon:<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5z" strokeLinejoin="round"/></svg>}]}
      header={error ? <div className="csws-work-error" role="alert">{error}</div> : undefined}
      contextInComposer>
      {view === 'chat' && <ConversationView key={key} jump={jump?.session===active ? jump : undefined} onMark={(file, delivery)=>active && file.artifactTurnId ? api.markArtifact(active,file.artifactTurnId,file.id,delivery) : Promise.reject(new Error('Artifact unavailable'))} rounds={session.rounds} position={scrollBySession.current[key]} savePosition={value => { scrollBySession.current[key] = value; }} onCitation={setCitation} onReference={reference} onPreview={previewFile}>
        {session.queued > 0 && <div className="queue-caption">{t(`任务队列 · ${session.queued} 条`,`Queued · ${session.queued}`)}</div>}
        <Composer draft={draft} editId={editId} onCancelEdit={()=>{setEditId(undefined);replaceDraft(EMPTY_DRAFT);}} onStage={stage}
          submissions={<SubmissionCards items={cardList} onEdit={editCard} onMove={moveCard} onDelete={id=>updateCards(items=>items.filter(item=>item.id!==id || !['draft','failed'].includes(item.state)))} onSubmit={submitCard} running={session.running} disabled={pending || !!editId} />} onDraft={patch => setDrafts(previous => ({ ...previous, [key]: { ...(previous[key] ?? EMPTY_DRAFT), ...patch } }))}
          status={<SessionStatusBar usage={session.usage} rounds={session.rounds.length} active={!!active} expanded={contextOpen && inspectMode==='context'}
        onContext={()=>{setContextOpen(!contextOpen || inspectMode!=='context');setInspectMode('context');}}
        onTrace={()=>{setInspectMode('trace');setContextOpen(true);}}
        onLog={()=>{if(active) void api.diagnostics.export(active).then(out=>{if(out.status==='unavailable')setError(t('当前没有可导出的会话日志','No conversation log to export'));}).catch(fail);}} />}
          running={session.running} pending={pending} onSend={send} onStop={() => { if (active) void api.abort(active).catch(fail); }}
          autoWeb={settings.autoWeb} onWeb={()=>void update({autoWeb:!settings.autoWeb}).catch(fail)} onLibrary={()=>setLibraryOpen(true)} onPreview={previewFile} />
      </ConversationView>}
      {view === 'settings' && <div className="workspace-page"><Settings settings={settings} onChange={setSettings} onDirty={setSettingsDirty} workspace={<ProjectWorkspace language={language} selectedId={projectId} onSelectId={setProjectId} actions={api.project} />} /></div>}
      {view === 'admin' && user.role === 'admin' && <div className="workspace-page"><Admin /></div>}
    </WorkspaceShell>
    </div>
    {citation && <SourceModal citation={citation} onClose={() => setCitation(null)} />}
    {modal === 'guide' && <FirstRun onClose={() => { setShowGuide(false); void update({ onboardingComplete:true }).catch(fail); }} />}
    {modal === 'discard' && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-label={t('未保存的设置','Unsaved settings')}><h3>{t('放弃未保存的设置？','Discard unsaved settings?')}</h3><p>{t('服务器地址尚未保存。','The server address has not been saved.')}</p><div className="row"><button className="btn" onClick={()=>{afterDiscard.current=null;setModal(null);}}>{t('继续编辑','Keep editing')}</button><button className="btn primary" onClick={()=>{const action=afterDiscard.current;afterDiscard.current=null;setModal(null);setSettingsDirty(false);action?.();}}>{t('放弃并离开','Discard and leave')}</button></div></section></div>}
    {modal === 'about' && <About onClose={() => setShowAbout(false)} />}
  </>;
}
