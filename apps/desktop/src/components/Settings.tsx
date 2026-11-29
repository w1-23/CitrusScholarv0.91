import { useEffect, useId, useRef, useState } from "react";
import { api, type AppInfo } from "../lib/bridge.js";
import type { AppSettings } from "../lib/types.js";

const THEMES: ReadonlyArray<{ id: AppSettings["theme"]; label: string }> = [
  { id: "current", label: "默认" },
  { id: "ivory", label: "象牙白" },
  { id: "dark", label: "深色" },
];

function PreferenceSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (value: T) => void;
}) {
  return (
    <label className="field settings-field">
      <span>{label}</span>
      <select value={value} onChange={(event) => {
        const selected = options.find(([value]) => value === event.target.value);
        if (selected) onChange(selected[0]);
      }}>
        {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
}

function PreferenceToggle({ label, description, checked, onChange }: {
  label: string; description: string; checked: boolean; onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <label className="row between settings-toggle">
      <span><strong>{label}</strong><span className="settings-detail" id={id}>{description}</span></span>
      <input type="checkbox" checked={checked} aria-label={label} aria-describedby={id} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function Settings({ settings, onChange }: { settings: AppSettings; onChange: (next: AppSettings) => void }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [infoFailed, setInfoFailed] = useState(false);
  const [gateway, setGateway] = useState(settings.gatewayUrl);
  const [fontSize, setFontSize] = useState(settings.fontSize);
  const [message, setMessage] = useState("");
  const [saveError, setSaveError] = useState("");
  const [updateNote, setUpdateNote] = useState("");
  const writes = useRef(Promise.resolve());
  const revision = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void api.info().then((next) => { if (active) setInfo(next); }).catch(() => { if (active) setInfoFailed(true); });
    return () => { active = false; clearTimeout(timer.current); };
  }, []);
  useEffect(() => setGateway(settings.gatewayUrl), [settings.gatewayUrl]);
  useEffect(() => setFontSize(settings.fontSize), [settings.fontSize]);

  function update(patch: Partial<AppSettings>, applyPreference = false) {
    const request = ++revision.current;
    clearTimeout(timer.current);
    setMessage("");
    setSaveError("");
    writes.current = writes.current.then(async () => {
      const next = await api.settings.set(patch);
      if (request === revision.current) onChange(next);
      if (applyPreference) await api.prefs.apply();
      if (request !== revision.current) return;
      setMessage("已保存");
      timer.current = setTimeout(() => setMessage(""), 1500);
    }).catch(async (error: unknown) => {
      if (request !== revision.current) return;
      const saved = await api.settings.get().catch(() => null);
      if (request !== revision.current) return;
      if (saved) { onChange(saved); setGateway(saved.gatewayUrl); setFontSize(saved.fontSize); }
      setSaveError(error instanceof Error ? error.message : "保存设置失败");
    });
  }

  return (
    <div className="panel-page">
      <h2>设置</h2>
      <p className="lede">外观与科研偏好保存在本机。</p>
      <div role="status">{message && <div className="pill">{message}</div>}</div>
      {saveError && <p role="alert" className="error">{saveError}</p>}

      <section className="card" aria-label="外观">
        <strong>主题</strong>
        <div className="theme-grid">
          {THEMES.map((theme) => (
            <button key={theme.id} type="button" className="theme-card" aria-pressed={settings.theme === theme.id} onClick={() => update({ theme: theme.id })}>
              <span className="swatches" data-theme={theme.id} aria-hidden="true"><i /><i /><i /></span>
              {theme.label}
            </button>
          ))}
        </div>
        <label className="field settings-field settings-font">
          <span>正文字号 ({fontSize}px)</span>
          <input type="range" min={13} max={19} value={fontSize} onChange={(event) => {
            const value = Number(event.target.value);
            setFontSize(value);
            update({ fontSize: value });
          }} />
        </label>
      </section>

      <section className="card" aria-label="科研偏好">
        <strong>科研偏好</strong>
        <div className="pref-grid settings-pref-grid">
          <PreferenceSelect label="回答语言" value={settings.language} options={[["zh-CN", "简体中文"], ["zh-TW", "繁體中文"], ["en", "English"]]} onChange={(language) => update({ language }, true)} />
          <PreferenceSelect label="回答篇幅" value={settings.answerLength} options={[["concise", "简洁"], ["standard", "标准"], ["detailed", "详细"]]} onChange={(answerLength) => update({ answerLength }, true)} />
          <PreferenceSelect label="输出格式" value={settings.outputFormat} options={[["markdown", "Markdown"], ["plain", "纯文本"], ["html", "HTML"]]} onChange={(outputFormat) => update({ outputFormat }, true)} />
          <PreferenceSelect label="引用样式" value={settings.citationStyle} options={[["numeric", "编号"], ["footnote", "脚注"]]} onChange={(citationStyle) => update({ citationStyle }, true)} />
        </div>
        <PreferenceToggle label="自动检索科研知识库" description="开启时可根据问题主动检索科研知识库。" checked={settings.autoKnowledge} onChange={(autoKnowledge) => update({ autoKnowledge }, true)} />
        <PreferenceToggle label="自动联网检索" description="开启时可主动联网；关闭时仅在明确要求时联网。" checked={settings.autoWeb} onChange={(autoWeb) => update({ autoWeb }, true)} />
      </section>

      <section className="card" aria-label="连接与运行">
        <label className="field settings-field">
          <span>服务器地址</span>
          <input value={gateway} onChange={(event) => setGateway(event.target.value)} onBlur={() => { if (gateway !== settings.gatewayUrl) update({ gatewayUrl: gateway }); }} />
        </label>
        <div className="row between">
          <div><strong>版本更新</strong><div className="settings-detail" role="status">{updateNote || "从服务器发布通道检查新版本"}</div></div>
          <button type="button" className="btn" onClick={async () => {
            try {
              const result = await api.checkUpdate();
              setUpdateNote(result.updateAvailable ? `发现新版本 ${result.latest.version}（当前 ${result.current}）` : `已是最新版本 ${result.current}`);
            } catch (error) {
              setUpdateNote(error instanceof Error ? error.message : "检查更新失败");
            }
          }}>检查更新</button>
        </div>
      </section>

      <section className="card" aria-label="运行信息">
        <strong>运行信息</strong>
        <div className="settings-detail">
          {info ? <>版本 {info.version} · 平台 {info.platform}<br />数据目录 {info.dataDir}<br />网关 {info.gateway}</> : infoFailed ? "未能读取运行信息" : "读取中…"}
        </div>
      </section>
    </div>
  );
}
