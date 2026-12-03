import { useEffect, useState } from 'react';
import logo from '../../build/icon.png';
import { api } from '../lib/bridge.js';
import { useLocale } from '../lib/locale.js';

const project = 'https://github.com/w1-23/CitrusScholarv0.91';
const components = [
  ['Electron', 'MIT'], ['React', 'MIT'], ['Pi SDK', 'MIT'], ['Marked', 'MIT'],
  ['DOMPurify', 'MPL-2.0 OR Apache-2.0'], ['PDF.js', 'Apache-2.0'], ['SheetJS CE', 'Apache-2.0'], ['sql.js', 'MIT'],
] as const;

export function About({ onClose }: { onClose: () => void }) {
  const { t, errorText } = useLocale();
  const [version, setVersion] = useState('0.91');
  const [platform, setPlatform] = useState<string>();
  const [update, setUpdate] = useState<{ current: string; latest?: string } | null>(null);
  const [status, setStatus] = useState<'idle' | 'checking' | 'failed'>('idle');
  const [linkError, setLinkError] = useState<{ cause: unknown } | null>(null);
  useEffect(() => {
    let active = true;
    void api.info().then(info => {
      if (active) { setVersion(info.version); setPlatform(info.platform); }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  async function check() {
    setStatus('checking');
    setUpdate(null);
    try {
      const result = await api.checkUpdate();
      setUpdate({ current: result.current, latest: result.updateAvailable ? result.latest?.version : undefined });
      setStatus('idle');
    } catch { setStatus('failed'); }
  }
  function open(url: string) {
    setLinkError(null);
    void api.citation.openExternal(url).catch(cause => setLinkError({ cause }));
  }

  return <div className="modal-backdrop" role="presentation">
    <section className="modal onboarding" role="dialog" aria-modal="true" aria-label={t('关于 CitrusScholar', 'About CitrusScholar')}>
      <header><img className="brand-logo" src={logo} width={25} height={25} alt="" /><h3>{t('帮助 / 关于', 'Help / About')}</h3></header>
      <div className="onboarding-content">
        <h2>CitrusScholar</h2>
        <p>v0.91 · {t('科研智能助手', 'Research assistant')}<br />{t('作者：王自强', 'Author: Wang Ziqiang (王自强)')}</p>
        <section className="card" aria-label={t('版本信息', 'Version information')}>
          <div className="row between"><strong>{t('版本信息', 'Version information')}</strong><button className="btn" type="button" onClick={() => void check()} disabled={status === 'checking'}>{t('检查更新', 'Check for updates')}</button></div>
          <p>{t('已安装版本', 'Installed version')} {version}{platform && <> · {platform}</>}</p>
          <p role="status">{status === 'checking' ? t('正在检查更新…', 'Checking for updates…') : status === 'failed' ? t('未能检查更新。', 'Could not check for updates.') : update?.latest ? t(`发现新版本 ${update.latest}（当前 ${update.current}）`, `Version ${update.latest} is available (installed: ${update.current}).`) : update ? t(`已是最新版本 ${update.current}`, `Version ${update.current} is up to date.`) : t('从服务器发布通道检查新版本。', 'Checks the server release channel for new versions.')}</p>
        </section>
        <section className="card" aria-label={t('开源信息', 'Open-source information')}>
          <div className="btn-row">
            <button type="button" className="btn" onClick={() => open(`${project}/releases`)}>{t('更新日志', 'Release notes')}</button>
            <button type="button" className="btn" onClick={() => open(`${project}/blob/main/LICENSE`)}>{t('许可证', 'License')}</button>
          </div>
          {linkError && <p role="alert">{errorText(linkError.cause, t('无法打开链接。', 'Could not open the link.'))}</p>}
          <details className="hint"><summary>{t('第三方组件说明', 'Third-party components')}</summary>
            <ul>{components.map(([name, license]) => <li key={name}>{name} · {license}</li>)}</ul>
            <p>{t('以上为主要组件，其他依赖适用各自的开源许可证。', 'These are the main components. Other dependencies retain their own licenses.')}</p>
          </details>
        </section>
      </div>
      <footer className="onboarding-actions"><button type="button" className="btn" autoFocus onClick={onClose}>{t('关闭', 'Close')}</button></footer>
    </section>
  </div>;
}
