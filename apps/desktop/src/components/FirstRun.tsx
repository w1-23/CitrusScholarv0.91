import { useEffect, useState } from 'react';
import logo from '../../build/icon.png';
import conversation from '../assets/conversation-guide.png';
import scenarios from '../assets/scenarios-guide.png';
import { api, type RuntimeStatus } from '../lib/bridge.js';

export function FirstRun({ onClose }: { onClose: () => void }) {
  const [page, setPage] = useState(0);
  const [directory, setDirectory] = useState('');
  const [status, setStatus] = useState<RuntimeStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  useEffect(() => {
    void api.info().then((info) => setDirectory(info.dataDir)).catch(() => undefined);
    return api.runtime.onProgress(setProgress);
  }, []);
  async function task(fn: () => Promise<RuntimeStatus | null>) {
    setBusy(true); setError(''); setProgress('');
    try { const next = await fn(); if (next) setStatus(next); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  return <div className="modal-backdrop" role="presentation">
    <section className="modal onboarding" role="dialog" aria-modal="true" aria-label="首次使用指南">
      <header><img className="brand-logo" src={logo} width={25} height={25} alt="" /><h3>CitrusScholar · v0.91</h3><span>{page + 1} / 3</span></header>
      <div className="onboarding-content">
        {page !== 2 ? <img className="guide-image" src={page === 0 ? conversation : scenarios} alt={page === 0 ? '会话界面指南' : '功能场景指南'} /> : <>
          <h2>本地科研工作区</h2>
          <p>附件、会话和生成成果保存在本机。选择的本地数据目录为 <code>{directory}</code>。</p>
          <p>一键创建应用专用 Python 虚拟环境并从镜像安装内置技能的依赖。准备好后，科研任务会自动使用此环境。无需安装 Conda。</p>
          <div className="onboarding-actions">
            <button className="btn primary" disabled={busy || status?.capabilities?.python} onClick={() => void task(() => api.runtime.prepare())}>{status?.capabilities?.python ? 'Python 环境已就绪' : '一键安装科研环境'}</button>
            {status?.canPrepareR && !status.capabilities?.r && <button className="btn" disabled={busy} onClick={() => void task(() => api.runtime.prepare('r'))}>安装 R（可选）</button>}
          </div>
          {status && !busy && <p role="status">{status.message}</p>}
          <details className="hint"><summary>Conda（可选）</summary>
            <p>如果其他工作需要 Conda，可以自行下载安装。CitrusScholar 默认仍使用自己的 Python 虚拟环境。</p>
            <button className="btn" type="button" onClick={() => void api.runtime.openInstaller().catch(cause => setError(String(cause)))}>打开 Conda 下载页</button>
          </details>
          {busy && <button className="btn" onClick={() => void api.runtime.cancel().catch(() => undefined)}>取消准备</button>}
          {busy && <p role="status">{progress || '正在处理，请稍候…'}</p>}
          {error && <p role="alert">{error}</p>}
        </>}
      </div>
      <footer className="onboarding-actions">
        {page > 0 && <button className="btn" disabled={busy} onClick={() => setPage(page - 1)}>上一步</button>}
        <button className="btn" disabled={busy} onClick={onClose}>{page === 2 ? '完成' : '稍后查看'}</button>
        {page < 2 && <button className="btn primary" onClick={() => { setPage(page + 1); if (page === 1 && !status) void task(api.runtime.check); }}>下一步</button>}
      </footer>
    </section>
  </div>;
}
