import { useEffect, useRef, useState } from 'react';
import type { ProjectMode, ProjectRecord, ProjectRuntimeStatus, ProjectUpdate } from '../../electron/projects.js';
import { ChoiceMenu } from './ActionMenu.js';
import './project-workspace.css';

export interface ProjectWorkspaceActions {
  list: () => Promise<ProjectRecord[]>;
  select: () => Promise<ProjectRecord | null>;
  update: (id: string, patch: ProjectUpdate) => Promise<ProjectRecord>;
  check: (id: string) => Promise<ProjectRuntimeStatus>;
  prepare: (id: string, restore: boolean) => Promise<ProjectRuntimeStatus>;
  cancel: (id: string) => Promise<unknown>;
  onProgress?: (callback: (update: { id: string; message: string }) => void) => () => void;
}

const copy = {
  'zh-CN': {
    heading:'项目工作区', desc:'为新会话选择授权目录。会话、附件和交付文件仍保存在应用数据目录。正在运行的会话不会受影响。',
    select:'选择项目目录…', label:'新会话工作区', legacy:'应用默认会话目录', mode:'权限档位', read:'只读', write:'工作区修改', full:'完全权限',
    readHelp:'仅允许在授权目录和会话输入中使用受控文件读取。', writeHelp:'允许使用受控文件工具修改项目目录和会话输出；输入快照不可修改。',
    fullHelp:'允许当前版本提供的全部项目能力，不等于系统管理员权限。',
    limited:'当前版本没有通过验证的系统隔离，项目 Shell 和本地脚本执行未启用。MCP 没有已授权工具。应用的公网检索设置单独生效。',
    confirm:'确认授予此项目完全权限', keep:'保留原权限', env:'项目 Python 环境', check:'检查环境', install:'一键创建项目 venv', restore:'从锁定记录恢复', cancel:'取消安装',
    pending:'正在准备项目虚拟环境…', cancelling:'正在取消…', ready:'已验证可用', missing:'尚未创建', repair:'需要修复', unknown:'尚未检查',
    unavailable:'此平台暂不支持自动准备应用管理的 Python。', pins:'个锁定依赖', failure:'工作区操作未完成。', detail:'查看原始诊断', working:'正在处理…',
  },
  en: {
    heading:'Project workspace', desc:'Authorize a folder for new sessions. Sessions, attachments, and deliverables stay in application storage. Running sessions are unchanged.',
    select:'Choose a project folder…', label:'Workspace for new sessions', legacy:'Default session folder', mode:'Permission level', read:'Read only', write:'Workspace write', full:'Full access',
    readHelp:'Controlled file tools can read the authorized folder and session inputs.', writeHelp:'Controlled file tools can modify the project and session outputs. Input snapshots stay read-only.',
    fullHelp:'Allows all project capabilities supported by this build. Does not elevate to an administrator.',
    limited:'Project Shell and local script execution are unavailable because OS isolation has not been verified. No MCP tools are authorized. Public web search has separate app settings.',
    confirm:'Grant full access to this project', keep:'Keep previous access', env:'Project Python environment', check:'Check environment', install:'Create project venv', restore:'Restore from lock', cancel:'Cancel setup',
    pending:'Preparing the project virtual environment…', cancelling:'Cancelling…', ready:'Verified and ready', missing:'Not created', repair:'Repair required', unknown:'Not checked',
    unavailable:'This platform does not support automatic setup of app-managed Python.', pins:'locked dependencies', failure:'The workspace operation did not complete.', detail:'View original diagnostic', working:'Working…',
  },
} as const;

export function ProjectWorkspace({ language, selectedId, onSelectId, actions }: {
  language: 'zh-CN' | 'en';
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
  actions: ProjectWorkspaceActions;
}) {
  const t = copy[language];
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [runtime, setRuntime] = useState<{ id: string; status: ProjectRuntimeStatus } | null>(null);
  const [busy, setBusy] = useState<'check'|'prepare'|'update'|'select'|null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const gate = useRef(false);
  const checkRevision = useRef(0);
  const selected = projects.find(item => item.id === selectedId);
  const status = selected?.id === runtime?.id ? runtime?.status : null;
  useEffect(() => {
    let alive = true;
    void actions.list().then(rows => { if (alive) setProjects(current => [...new Map([...rows, ...current].map(row=>[row.id,row])).values()]); }, cause => { if (alive) setError(errorText(cause)); });
    return () => { alive = false; };
  }, [actions.list]);
  useEffect(() => {
    if (!selectedId) return;
    let alive = true;
    const revision = ++checkRevision.current;
    const current = () => alive && revision === checkRevision.current;
    void actions.check(selectedId).then(result => { if (current()) setRuntime({ id:selectedId, status:result }); }, cause => { if (current()) setError(errorText(cause)); });
    return () => { alive = false; };
  }, [selectedId, actions.check]);
  useEffect(() => actions.onProgress?.(update => { if (update.id === selectedId) setProgress(update.message); }), [selectedId, actions.onProgress]);
  const upsert = (record: ProjectRecord) => setProjects(rows => rows.some(row => row.id === record.id) ? rows.map(row => row.id === record.id ? record : row) : [...rows, record]);
  async function work(kind: NonNullable<typeof busy>, task: () => Promise<void>) {
    if (gate.current) return;
    gate.current = true;
    if (kind === 'check' || kind === 'prepare' || kind === 'select') checkRevision.current++;
    setError(''); setBusy(kind); setProgress('');
    try { await task(); } catch (cause) { setError(errorText(cause)); }
    finally { gate.current = false; setBusy(null); setCancelling(false); }
  }
  function mode(value: ProjectMode) {
    if (!selected || value === selected.mode || gate.current) return;
    if (value === 'full') { setConfirm(selected.id); return; }
    setConfirm(null);
    void work('update', async () => upsert(await actions.update(selected.id, { mode:value })));
  }
  return <section className="cs-project-workspace" aria-label={t.heading}>
    <h3>{t.heading}</h3><p className="hint">{t.desc}</p>
    <div className="cs-project-actions">
      <ChoiceMenu label={t.label} value={selectedId ?? ''} onChange={id=>{if(!gate.current) { setConfirm(null); setError(''); onSelectId(id || null); }}}
        options={[{ value:'', label:t.legacy }, ...projects.map(item=>({value:item.id,label:item.label}))]} />
      <button type="button" className="btn" disabled={!!busy} onClick={()=>void work('select', async()=>{
        const picked = await actions.select(); if (picked) { upsert(picked); onSelectId(picked.id); }
      })}>{t.select}</button>
    </div>
    {selected && <>
      <div className="cs-project-location" title={selected.directory}>{selected.directory}</div>
      <div className="cs-project-actions"><span>{t.mode}</span><ChoiceMenu label={t.mode} value={selected.mode} onChange={mode}
        options={[{value:'read-only',label:t.read},{value:'workspace',label:t.write},{value:'full',label:t.full}]} /></div>
      {confirm === selected.id && <div className="cs-project-confirm" role="group" aria-label={t.confirm}><p>{t.fullHelp}</p><div className="cs-project-actions">
        <button type="button" className="btn primary" onClick={()=>{setConfirm(null);void work('update', async()=>upsert(await actions.update(selected.id, { mode:'full' })));}}>{t.confirm}</button>
        <button type="button" className="btn" onClick={()=>setConfirm(null)}>{t.keep}</button>
      </div></div>}
      <p className="hint">{selected.mode === 'read-only' ? t.readHelp : selected.mode === 'workspace' ? t.writeHelp : t.fullHelp} {t.limited}</p>
      <h4>{t.env}</h4>
      <p role="status">{cancelling ? t.cancelling : busy === 'prepare' ? (language === 'zh-CN' && progress ? progress : t.pending) : status ? t[status.state] : t.unknown}
        {busy !== 'prepare' && status?.lock ? ` · Python ${status.lock.pythonVersion} · ${status.lock.packages.length} ${t.pins}` : ''}</p>
      {status && !status.canPrepare && status.state !== 'ready' && <p className="hint">{t.unavailable}</p>}
      <div className="cs-project-actions">
        <button className="btn" type="button" disabled={!!busy} onClick={()=>void work('check', async()=>setRuntime({id:selected.id,status:await actions.check(selected.id)}))}>{t.check}</button>
        {status?.state !== 'ready' && !status?.lock && <button className="btn primary" type="button" disabled={!!busy || status?.canPrepare === false}
          onClick={()=>void work('prepare', async()=>setRuntime({id:selected.id,status:await actions.prepare(selected.id,false)}))}>{t.install}</button>}
        {status?.lock && <button className="btn" type="button" disabled={!!busy || !status.canPrepare}
          onClick={()=>void work('prepare', async()=>setRuntime({id:selected.id,status:await actions.prepare(selected.id,true)}))}>{t.restore}</button>}
        {busy === 'prepare' && <button className="btn" type="button" disabled={cancelling} onClick={()=>{
          setCancelling(true); void actions.cancel(selected.id).catch(cause=>{setError(errorText(cause));setCancelling(false);});
        }}>{t.cancel}</button>}
      </div>
    </>}
    {error && <div role="alert"><span>{t.failure}</span><details><summary>{t.detail}</summary><p>{error}</p></details></div>}
  </section>;
}

function errorText(cause: unknown) { return cause instanceof Error ? cause.message : String(cause); }
