import { useEffect, useState } from "react";
import { api } from "../lib/bridge.js";

import { useLocale } from '../lib/locale.js';

/** Admin console: integrations (masked), users, invites, audit, model probe. */
const integrationLabels: Record<string, readonly [string, string]> = {
  OPENCODE_API_KEY: ['模型通道凭据', 'Model gateway credentials'], BRAVE_SEARCH_API_KEY: ['公网搜索通道 1', 'Public search channel 1'], TAVILY_API_KEY: ['公网搜索通道 2', 'Public search channel 2'],
  DEEPSEEK_API_KEY: ['公网检索和网页浏览备用通道', 'Fallback public search and browsing'], RAGFLOW_API_KEY: ['知识库凭据', 'Knowledge base credentials'], RAGFLOW_BASE: ['知识库地址', 'Knowledge base address'], RAGFLOW_DATASET: ['知识库数据集', 'Knowledge base dataset'],
};

const auditActions: Partial<Record<string, readonly [string, string]>> = {
  'model.probe': ['模型探测', 'Model check'], 'model.chat': ['模型请求', 'Model request'],
  'knowledge.search': ['知识库检索', 'Knowledge search'], 'web.search': ['公网搜索', 'Public search'],
  'web.browse': ['网页浏览', 'Browse a page'], 'web.fetch': ['网页读取', 'Read a page'], 'web.academic': ['学术检索', 'Academic search'],
  'account.register': ['注册账号', 'Account registration'], 'account.login': ['登录', 'Sign in'],
  'account.password': ['修改密码', 'Change password'], 'account.recovery.generate': ['生成恢复码', 'Generate recovery codes'],
  'account.recovery.use': ['使用恢复码', 'Use a recovery code'], 'account.invite': ['生成邀请码', 'Generate an invitation code'],
  'account.status': ['更新账号状态', 'Update account status'], 'admin.integration': ['更新集成配置', 'Update an integration'],
  'admin.probe': ['管理员模型探测', 'Admin model check'], 'admin.jwt_rotate': ['轮换令牌签名', 'Rotate token signing key'],
};

export function Admin() {
  const { t, language, errorText } = useLocale();
  const integrationLabel = (id: string) => Object.hasOwn(integrationLabels, id) ? t(...integrationLabels[id]) : undefined;
  const auditActionLabel = (id: string) => {
    const pair = Object.hasOwn(auditActions, id) ? auditActions[id] : undefined;
    return pair ? t(...pair) : id;
  };
  const configured = (value: boolean) => value ? t('已配置', 'Configured') : t('未配置', 'Not configured');
  const [overview, setOverview] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ key: string; configured: boolean } | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [invite, setInvite] = useState("");
  const [probe, setProbe] = useState<{ state: "running" } | { state: "done"; content: string; tokens?: number } | { state: "error"; cause: unknown } | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [o, u, a] = await Promise.all([api.admin.overview(), api.admin.users(), api.admin.audit(30)]);
      setOverview(o);
      setUsers(u.users);
      setAudit(a.records);
    } catch (err) {
      setError({ cause: err });
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function save(name: string, key: string) {
    setBusy(true);
    setError(null);
    try {
      const value = inputs[name] ?? "";
      const result = await api.admin.setIntegration(name, value);
      setNotice({ key, configured: result.configured });
      setInputs({ ...inputs, [name]: "" });
      await refresh();
    } catch (err) {
      setError({ cause: err });
    } finally {
      setBusy(false);
    }
  }

  async function runProbe() {
    setProbe({ state: "running" });
    try {
      const result = await api.admin.probe();
      setProbe({ state: "done", content: result.content, tokens: result.usage?.total_tokens });
    } catch (err) {
      setProbe({ state: "error", cause: err });
    }
  }

  const errorLabel = error && errorText(error.cause, t('管理操作失败，请重试。', 'The admin operation failed. Try again.'));
  const noticeLabel = notice && (() => {
    const name = integrationLabel(notice.key) ?? t('服务配置', 'Service setting');
    return notice.configured ? t(`${name}已保存，重启网关后生效。`, `${name} saved. Restart the gateway to apply it.`) : t(`${name}已清空，重启网关后生效。`, `${name} cleared. Restart the gateway to apply it.`);
  })();
  const probeLabel = !probe ? '' : probe.state === 'running' ? t('正在探测…', 'Checking model…') : probe.state === 'error' ? errorText(probe.cause, t('模型探测失败。', 'The model check failed.')) : t(`模型响应正常 · 回复「${probe.content || '（空）'}」· ${probe.tokens ?? '—'} tokens`, `The model responded · Reply: ${probe.content || '(empty)'} · ${probe.tokens ?? '—'} tokens`);
  if (!overview) return <div className="panel-page"><div className="hint" role="status">{errorLabel ?? t('正在读取管理数据…', 'Loading admin data…')}</div>{error && <button type="button" className="btn" onClick={() => { setError(null); void refresh(); }}>{t('重试', 'Try again')}</button>}</div>;

  return (
    <div className="panel-page">
      <h2>{t('系统管理', 'Administration')}</h2>
      <p className="lede">{t('密钥只在这里脱敏显示；写入后需要重启网关（新值不会回显）。', 'Service keys are masked. After a change, restart the gateway. New values are not displayed.')}</p>
      {errorLabel && <div className="error" role="alert">{errorLabel}</div>}
      {noticeLabel && <div className="pill" role="status">{noticeLabel}</div>}

      <div className="stat-grid">
        <div className="card stat"><span>{t('用户', 'Users')}</span><strong>{overview.users.total}</strong><em>{t(`管理员 ${overview.users.admins}`, `${overview.users.admins} administrators`)}</em></div>
        <div className="card stat"><span>{t('今日 tokens', 'Tokens today')}</span><strong>{overview.usage_today.tokens.toLocaleString(language)}</strong><em>{t(`${overview.usage_today.requests} 次请求`, `${overview.usage_today.requests} requests`)}</em></div>
        <div className="card stat"><span>{t('邀请码', 'Invitation codes')}</span><strong>{overview.invites.total}</strong><em>{t(`已使用 ${overview.invites.used}`, `${overview.invites.used} used`)}</em></div>
        <div className="card stat"><span>{t('审计记录', 'Audit records')}</span><strong>{overview.audit_records}</strong><em>{t('最近 30 条见下', 'Latest 30 below')}</em></div>
      </div>

      <div className="card">
        <div className="row between">
          <strong>{t('服务状态', 'Service status')}</strong>
          <div className="btn-row">
            <button className="btn" onClick={runProbe} disabled={busy}>{t('模型探测', 'Check model')}</button>
            <button className="btn" onClick={refresh}>{t('刷新', 'Refresh')}</button>
          </div>
        </div>
        {probeLabel && <div className="hint" role="status" style={{ textAlign: "left" }}>{probeLabel}</div>}
        <div className="kv">
          <div>{t('模型通道', 'Model gateway')}<strong>{configured(overview.upstream.configured)}</strong></div>
          <div>{t('共享知识库', 'Shared knowledge base')}<strong>{(overview.knowledge.ragflow === "ok"
            ? t(`正常（${overview.knowledge.dataset.documents ?? 0} 篇 / ${overview.knowledge.dataset.chunks ?? 0} 块）`, `Available (${overview.knowledge.dataset.documents ?? 0} documents / ${overview.knowledge.dataset.chunks ?? 0} chunks)`)
            : overview.knowledge.ragflow === "unconfigured"
              ? configured(false)
              : overview.knowledge.ragflow === "error"
                ? t('不可达', 'Unreachable')
                : overview.knowledge.ragflow)}</strong></div>
          <div>{t('语料映射', 'Corpus mapping')}<strong>{t(`${overview.knowledge.mapping.documents ?? 0} 篇（已解析 ${overview.knowledge.mapping.parsed ?? 0}）`, `${overview.knowledge.mapping.documents ?? 0} documents (${overview.knowledge.mapping.parsed ?? 0} parsed)`) }</strong></div>
        </div>
      </div>

      <div className="card">
        <strong>{t('集成与密钥（脱敏）', 'Integrations and keys (masked)')}</strong>
        <table className="admin-table">
          <thead><tr><th>{t('配置项', 'Setting')}</th><th>{t('状态', 'Status')}</th><th>{t('当前值', 'Current value')}</th><th>{t('更新', 'Update')}</th></tr></thead>
          <tbody>
            {overview.integrations.map((item: any) => (
              <tr key={item.name}>
                <td>{integrationLabel(item.env_var) ?? t('服务配置', 'Service setting')}</td>
                <td>{configured(item.configured)}</td>
                <td className="mono">{item.masked || "—"}</td>
                <td>
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      type="password"
                      placeholder={item.env_var === "RAGFLOW_BASE" ? "http://127.0.0.1:9380" : t('粘贴新值', 'Paste a new value')}
                      value={inputs[item.name] ?? ""}
                      onChange={(e) => setInputs({ ...inputs, [item.name]: e.target.value })}
                    />
                    <button className="btn" disabled={busy || !(inputs[item.name] ?? "").trim()} onClick={() => void save(item.name, item.env_var)}>{t('保存', 'Save')}</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <div className="row between">
          <strong>{t('用户', 'Users')}</strong>
          <button
            className="btn"
            onClick={async () => {
              setError(null);
              try {
                const result = await api.admin.invite("console");
                setInvite(result.invite);
                await refresh();
              } catch (cause) { setError({ cause }); }
            }}
          >
            {t('生成邀请码', 'Generate invitation code')}
          </button>
        </div>
        {invite && <div className="hint" style={{ textAlign: "left" }}>{t('新邀请码：', 'New invitation code: ')}<span className="mono">{invite}</span></div>}
        <table className="admin-table">
          <thead><tr><th>{t('用户名', 'Username')}</th><th>{t('角色', 'Role')}</th><th>{t('状态', 'Status')}</th><th>{t('操作', 'Action')}</th></tr></thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.user_id}>
                <td>{user.username}</td>
                <td>{user.role === "admin" ? t('管理员', 'Administrator') : t('用户', 'User')}</td>
                <td>{user.status === "active" ? t('正常', 'Active') : t('已停用', 'Disabled')}</td>
                <td>
                  <button
                    className="btn ghost"
                    onClick={async () => {
                      setError(null);
                      try {
                        await api.admin.userStatus(user.user_id, user.status === "active" ? "disabled" : "active");
                        await refresh();
                      } catch (cause) { setError({ cause }); }
                    }}
                  >
                    {user.status === "active" ? t('停用', 'Disable') : t('启用', 'Enable')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <strong>{t('审计日志（最近 30 条）', 'Audit log (latest 30)')}</strong>
        <table className="admin-table">
          <thead><tr><th>{t('时间', 'Time')}</th><th>{t('用户', 'Users')}</th><th>{t('动作', 'Action')}</th><th>{t('对象', 'Target')}</th><th>{t('状态', 'Status')}</th></tr></thead>
          <tbody>
            {audit.map((row) => (
              <tr key={row.id}>
                <td>{new Date(row.at * 1000).toLocaleString(language, { hour12: false })}</td>
                <td className="mono">{row.user_id.slice(0, 8)}</td>
                <td title={row.action}>{auditActionLabel(row.action)}</td>
                <td className="mono">{(integrationLabel(row.target) || row.target || "").slice(0, 28)}</td>
                <td>{row.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
