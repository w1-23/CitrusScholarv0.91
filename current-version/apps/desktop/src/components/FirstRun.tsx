import { useEffect, useState } from 'react';
import logo from '../../build/icon.png';
import conversation from '../assets/conversation-guide.png';
import scenarios from '../assets/scenarios-guide.png';
import { api, type RuntimeStatus } from '../lib/bridge.js';
import { useLocale, type Translate } from '../lib/locale.js';

const progressMessages: Partial<Record<string, string>> = {
  '正在检查应用的 Python 与 R 科研环境…': 'Checking the app’s Python and R research environments…',
  '正在准备应用专用 Conda Python 环境…': 'Preparing the app’s Conda Python environment…',
  'Conda Python 不可用，正在改用独立虚拟环境…': 'Conda Python is unavailable. Switching to a standalone virtual environment…',
  '正在准备应用专用 R 与 ggplot2 环境…': 'Preparing the app’s R and ggplot2 environment…',
  '本机 Python 无法创建虚拟环境，正在准备应用专用 Python…': 'This computer’s Python could not create a virtual environment. Preparing the app’s own Python…',
  '正在下载并校验应用专用 Python…': 'Downloading and verifying the app’s Python distribution…',
  '正在为应用虚拟环境安装 Python 科研软件包…': 'Installing research packages into the app’s Python environment…',
  '当前软件包镜像不可用，正在切换下载源…': 'The current package mirror is unavailable. Switching download sources…',
  '正在验证 Python、绘图和 PDF 软件包…': 'Checking Python, plotting, and PDF packages…',
};

type Operation = 'check' | 'python' | 'r' | 'installer';
function statusText(status: RuntimeStatus, t: Translate, operation: Operation): string {
  if (status.message === '已取消科研环境准备。') return t('已取消科研环境准备。', 'Research environment setup was canceled.');
  if (operation === 'r' && !status.capabilities?.r) return t('未能准备 R 环境。', 'The R environment could not be prepared.');
  if (status.state === 'error') return operation === 'check' ? t('未能检查科研环境。', 'The research environment could not be checked.') : t('未能准备 Python 科研环境。', 'The Python research environment could not be prepared.');
  if (status.state === 'conda-missing') return t('此平台不能自动准备 Python。请安装 Python 3.11–3.14 后重试。', 'Python cannot be set up automatically on this platform. Install Python 3.11–3.14 and try again.');
  if (status.capabilities?.python && status.capabilities.r) return t('Python 与 R 科研环境均已就绪。', 'The Python and R research environments are ready.');
  if (status.capabilities?.python) return t('Python 科研环境已就绪。R 尚未配置。', 'The Python research environment is ready. R is not configured.');
  if (status.capabilities?.r) return t('R 已就绪。Python 科研环境尚未创建或需要修复。', 'R is ready. The Python environment is missing or needs repair.');
  return t('Python 科研环境尚未创建或需要修复。', 'The Python research environment is missing or needs repair.');
}

function EnglishGuide({ scenariosPage }: { scenariosPage: boolean }) {
  return scenariosPage ? <>
    <h2>Research workflows</h2><p>Choose a research scenario near the message box when it suits the task, or leave it on Auto.</p>
    <ul><li>Use the research knowledge base and public web tools to locate and verify evidence.</li><li>Attach data for analysis and figures. Outputs remain available in your local library.</li><li>You can open this guide again from the compass in the sidebar.</li></ul>
  </> : <>
    <h2>Find your way around</h2><ul><li>Start a new session or open conversation history in the sidebar.</li><li>Drag a local file into the conversation or add it from the message box.</li><li>Open the library to preview files. Use the marks beside the conversation to jump to an earlier round.</li><li>Open the context ring below the message box for context and request usage.</li></ul>
  </>;
}

export function FirstRun({ onClose }: { onClose: () => void }) {
  const { language, t, errorText } = useLocale();
  const [page, setPage] = useState(0);
  const [directory, setDirectory] = useState('');
  const [outcome, setOutcome] = useState<{ status: RuntimeStatus; operation: Operation }>();
  const [busy, setBusy] = useState<Operation | null>(null);
  const [error, setError] = useState<{ cause: unknown; operation: Operation } | null>(null);
  const [progress, setProgress] = useState('');
  const status = outcome?.status;
  useEffect(() => {
    let active = true;
    void api.info().then(info => { if (active) setDirectory(info.dataDir); }).catch(() => undefined);
    const unsubscribe = api.runtime.onProgress(setProgress);
    return () => { active = false; unsubscribe(); };
  }, []);
  async function task(operation: Operation, fn: () => Promise<RuntimeStatus | null | void>) {
    setBusy(operation); setError(null); setProgress('');
    try { const status = await fn(); if (status) setOutcome({ status, operation }); }
    catch (cause) { setError({ cause, operation }); }
    finally { setBusy(null); }
  }
  const processing = t('正在处理，请稍候…', 'Working. Please wait…');
  const summary = outcome && statusText(outcome.status, t, outcome.operation);
  return <div className="modal-backdrop" role="presentation">
    <section className="modal onboarding" role="dialog" aria-modal="true" aria-label={t('使用指南', 'User guide')}>
      <header><img className="brand-logo" src={logo} width={25} height={25} alt="" /><h3>{t('CitrusScholar 使用指南', 'CitrusScholar guide')}</h3><span>{page + 1} / 3</span></header>
      <div className="onboarding-content">
        {page !== 2 ? language === 'en' ? <EnglishGuide scenariosPage={page === 1} /> : <img className="guide-image" src={page === 0 ? conversation : scenarios} alt={page === 0 ? '会话界面指南' : '功能场景指南'} /> : <>
          <h2>{t('本地科研工作区', 'Local research workspace')}</h2>
          <p>{t('附件、会话和生成成果保存在本机。', 'Attachments, conversations, and generated files stay on this device.')}{directory && <> {t('数据目录', 'Data directory')} <code>{directory}</code></>}</p>
          <p>{t('一键创建应用专用 Python 虚拟环境并从镜像安装内置技能的依赖。准备好后，科研任务会自动使用此环境。无需安装 Conda。', 'Set up a dedicated Python virtual environment and install the dependencies for built-in skills from a mirror. Research tasks will use it automatically when it is ready. Conda is not required.')}</p>
          <div className="onboarding-actions">
            <button className="btn primary" type="button" disabled={!!busy || status?.capabilities?.python} onClick={() => void task('python', () => api.runtime.prepare())}>{status?.capabilities?.python ? t('Python 环境已就绪', 'Python is ready') : t('一键安装科研环境', 'Set up the research environment')}</button>
            {status?.canPrepareR && !status.capabilities?.r && <button className="btn" type="button" disabled={!!busy} onClick={() => void task('r', () => api.runtime.prepare('r'))}>{t('安装 R（可选）', 'Install R (optional)')}</button>}
          </div>
          {outcome && !busy && <><p role="status">{summary}</p>{(status?.state === 'error' || (outcome.operation === 'r' && !status?.capabilities?.r)) && status?.message && summary !== status.message && <details className="hint"><summary>{t('诊断详情', 'Diagnostic details')}</summary><pre>{status.message}</pre></details>}</>}
          <details className="hint"><summary>{t('Conda（可选）', 'Conda (optional)')}</summary>
            <p>{t('如果其他工作需要 Conda，可以自行下载安装。CitrusScholar 默认仍使用自己的 Python 虚拟环境。', 'You can install Conda separately if you need it for other work. By default, CitrusScholar uses its own Python virtual environment.')}</p>
            <button className="btn" type="button" disabled={!!busy} onClick={() => void task('installer', api.runtime.openInstaller)}>{t('打开 Conda 下载页', 'Open the Conda download page')}</button>
          </details>
          {(busy === 'python' || busy === 'r') && <button className="btn" type="button" onClick={() => void api.runtime.cancel().catch(cause => setError({ cause, operation: busy }))}>{t('取消准备', 'Cancel setup')}</button>}
          {busy && <p role="status">{language === 'en' ? progressMessages[progress] ?? processing : progress || processing}</p>}
          {error && <p role="alert">{errorText(error.cause, error.operation === 'installer' ? t('无法打开下载页。', 'The download page could not be opened.') : t('科研环境操作失败，请重试。', 'The research environment operation failed. Try again.'))}</p>}
        </>}
      </div>
      <footer className="onboarding-actions">
        {page > 0 && <button className="btn" type="button" disabled={!!busy} onClick={() => setPage(page - 1)}>{t('上一步', 'Back')}</button>}
        <button className="btn" type="button" disabled={!!busy} onClick={onClose}>{page === 2 ? t('完成', 'Done') : t('稍后查看', 'View later')}</button>
        {page < 2 && <button className="btn primary" type="button" onClick={() => { setPage(page + 1); if (page === 1 && !status) void task('check', api.runtime.check); }}>{t('下一步', 'Next')}</button>}
      </footer>
    </section>
  </div>;
}
