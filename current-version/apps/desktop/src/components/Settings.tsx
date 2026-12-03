import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { api, type AppInfo } from '../lib/bridge.js';
import { languageOptions, useLocale } from '../lib/locale.js';
import type { AppSettings } from '../lib/types.js';
import { ChoiceMenu } from './ActionMenu.js';

function PreferenceSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (value: T) => void;
}) {
  return <div className="field settings-field">
    <span>{label}</span>
    <ChoiceMenu label={label} value={value} options={options.map(([value, label]) => ({ value, label }))} onChange={onChange} placement="bottom" />
  </div>;
}

function PreferenceToggle({ label, description, checked, onChange }: {
  label: string; description: string; checked: boolean; onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return <label className="row between settings-toggle">
    <span><strong>{label}</strong><span className="settings-detail" id={id}>{description}</span></span>
    <input type="checkbox" checked={checked} aria-label={label} aria-describedby={id} onChange={event => onChange(event.target.checked)} />
  </label>;
}

export function Settings({ settings, onChange, workspace, onDirty }: { settings: AppSettings; onChange: (next: AppSettings) => void; workspace?: ReactNode; onDirty?: (dirty:boolean)=>void }) {
  const { language, t, errorText } = useLocale();
  const themes = [
    { id: 'current', label: t('默认', 'Default') }, { id: 'ivory', label: t('象牙白', 'Ivory') }, { id: 'dark', label: t('深色', 'Dark') },
  ] as const;
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [infoFailed, setInfoFailed] = useState(false);
  const [gateway, setGateway] = useState(settings.gatewayUrl);
  const [fontSize, setFontSize] = useState(settings.fontSize);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<{ cause: unknown } | null>(null);
  const writes = useRef(Promise.resolve());
  const revision = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void api.info().then(next => { if (active) setInfo(next); }).catch(() => { if (active) setInfoFailed(true); });
    return () => { active = false; clearTimeout(timer.current); };
  }, []);
  useEffect(() => setGateway(settings.gatewayUrl), [settings.gatewayUrl]);
  useEffect(() => setFontSize(settings.fontSize), [settings.fontSize]);
  useEffect(() => { onDirty?.(gateway !== settings.gatewayUrl); },[gateway,settings.gatewayUrl,onDirty]);

  function update(patch: Partial<AppSettings>, applyPreference = false) {
    const request = ++revision.current;
    clearTimeout(timer.current);
    setSaved(false);
    setSaveError(null);
    writes.current = writes.current.then(async () => {
      const next = await api.settings.set(patch);
      if (request === revision.current) onChange(next);
      if (applyPreference) await api.prefs.apply();
      if (request !== revision.current) return;
      setSaved(true);
      timer.current = setTimeout(() => setSaved(false), 1500);
    }).catch(async (cause: unknown) => {
      if (request !== revision.current) return;
      const current = await api.settings.get().catch(() => null);
      if (request !== revision.current) return;
      if (current) { onChange(current); setGateway(current.gatewayUrl); setFontSize(current.fontSize); }
      setSaveError({ cause });
    });
  }

  return <div className="panel-page">
    <h2>{t('设置', 'Settings')}</h2>
    <p className="lede">{t('外观与科研偏好保存在本机。', 'Appearance and research preferences are saved on this device.')}</p>
    <div role="status">{saved && <div className="pill">{t('已保存', 'Saved')}</div>}</div>
    {saveError && <p role="alert" className="error">{errorText(saveError.cause, t('无法保存设置。', 'Could not save settings.'))}</p>}

    <section className="card" aria-label={t('外观', 'Appearance')}>
      <div className="field settings-field">
        <span>{t('界面语言', 'Interface language')}</span>
        <ChoiceMenu label={t('界面语言', 'Interface language')} value={language} options={languageOptions} onChange={uiLanguage => update({ uiLanguage })} placement="bottom" />
        <span className="settings-detail">{t('仅切换产品界面，不改变模型回答语言。', 'Changes the interface only, not the language of model replies.')}</span>
      </div>
      <strong>{t('主题', 'Theme')}</strong>
      <div className="theme-grid">
        {themes.map(theme => <button key={theme.id} type="button" className="theme-card" aria-pressed={settings.theme === theme.id} onClick={() => update({ theme: theme.id })}>
          <span className="swatches" data-theme={theme.id} aria-hidden="true"><i /><i /><i /></span>{theme.label}
        </button>)}
      </div>
      <label className="field settings-field settings-font">
        <span>{t(`正文字号 (${fontSize}px)`, `Text size (${fontSize}px)`)}</span>
        <input type="range" min={13} max={19} value={fontSize} onChange={event => {
          const value = Number(event.target.value);
          setFontSize(value);
          update({ fontSize: value });
        }} />
      </label>
    </section>

    <section className="card" aria-label={t('科研偏好', 'Research preferences')}>
      <strong>{t('科研偏好', 'Research preferences')}</strong>
      <div className="pref-grid settings-pref-grid">
        <PreferenceSelect label={t('回答语言', 'Reply language')} value={settings.language} options={[["zh-CN", "简体中文"], ["zh-TW", "繁體中文"], ["en", "English"]]} onChange={language => update({ language }, true)} />
        <PreferenceSelect label={t('回答篇幅', 'Reply length')} value={settings.answerLength} options={[["concise", t('简洁', 'Concise')], ["standard", t('标准', 'Standard')], ["detailed", t('详细', 'Detailed')]]} onChange={answerLength => update({ answerLength }, true)} />
        <PreferenceSelect label={t('输出格式', 'Output format')} value={settings.outputFormat} options={[["markdown", "Markdown"], ["plain", t('纯文本', 'Plain text')], ["html", "HTML"]]} onChange={outputFormat => update({ outputFormat }, true)} />
        <PreferenceSelect label={t('引用样式', 'Citation style')} value={settings.citationStyle} options={[["numeric", t('编号', 'Numbered')], ["footnote", t('脚注', 'Footnotes')]]} onChange={citationStyle => update({ citationStyle }, true)} />
      </div>
      <PreferenceToggle label={t('自动检索科研知识库', 'Search the research knowledge base automatically')} description={t('开启时可根据问题主动检索科研知识库。', 'Allows the assistant to search the research knowledge base when it is useful.')} checked={settings.autoKnowledge} onChange={autoKnowledge => update({ autoKnowledge }, true)} />
      <PreferenceToggle label={t('自动联网检索', 'Search the web automatically')} description={t('开启时可主动联网；关闭时仅在明确要求时联网。', 'When disabled, the assistant searches the web only when explicitly asked.')} checked={settings.autoWeb} onChange={autoWeb => update({ autoWeb }, true)} />
      <PreferenceToggle label={t('将阅读过的论文加入自进化库', 'Add papers I read to the evolving corpus')} description={t('只上报论文标识与来源链接，不上传对话、附件或本地路径。', 'Sends only paper identifiers and source links; no conversations, attachments or local paths.')} checked={settings.candidateCollection !== false} onChange={candidateCollection => update({ candidateCollection }, true)} />
    </section>

    {workspace}
    <section className="card" aria-label={t('连接与本地存储', 'Connection and local storage')}>
      <label className="field settings-field">
        <span>{t('服务器地址', 'Server address')}</span>
        <input value={gateway} onChange={event => setGateway(event.target.value)} />
      </label>
      {gateway !== settings.gatewayUrl && <button type="button" className="btn primary" onClick={()=>update({gatewayUrl:gateway})}>{t('保存服务器地址','Save server address')}</button>}
      <div className="settings-detail">
        {info ? <>{t('数据目录', 'Data directory')} <code>{info.dataDir}</code></> : infoFailed ? t('未能读取本地数据目录。', 'Could not read the local data directory.') : t('正在读取数据目录…', 'Reading the data directory…')}
      </div>
    </section>
  </div>;
}
