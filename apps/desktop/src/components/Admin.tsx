import { useEffect, useState } from "react";
import { api } from "../lib/bridge.js";

/** Admin console: integrations (masked), users, invites, audit, model probe. */
const integrationLabel: Record<string, string> = {
  OPENCODE_API_KEY: "模型通道凭据", BRAVE_SEARCH_API_KEY: "公网搜索通道 1", TAVILY_API_KEY: "公网搜索通道 2",
  DEEPSEEK_API_KEY: "公网检索和网页浏览备用通道", RAGFLOW_API_KEY: "知识库凭据", RAGFLOW_BASE: "知识库地址", RAGFLOW_DATASET: "知识库数据集",
};

export function Admin() {
  const [overview, setOverview] = useState<any>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [invite, setInvite] = useState("");
  const [probe, setProbe] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [o, u, a] = await Promise.all([api.admin.overview(), api.admin.users(), api.admin.audit(30)]);
      setOverview(o);
      setUsers(u.users);
      setAudit(a.records);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function save(name: string) {
    setBusy(true);
    setError("");
    try {
      const value = inputs[name] ?? "";
      const result = await api.admin.setIntegration(name, value);
      setNotice(`${integrationLabel[name] ?? "服务配置"} 已保存（${result.configured ? "已配置" : "已清空"}），重启网关后生效`);
      setInputs({ ...inputs, [name]: "" });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function runProbe() {
    setProbe("探测中…");
    try {
      const result = await api.admin.probe();
      setProbe(`模型响应正常 · 回复「${result.content || "(空)"}」· tokens ${result.usage?.total_tokens ?? "?"}`);
    } catch (err) {
      setProbe(err instanceof Error ? err.message : String(err));
    }
  }

  if (!overview) return <div className="panel-page"><div className="hint">读取管理数据…{error}</div></div>;

  return (
    <div className="panel-page">
      <h2>系统管理</h2>
      <p className="lede">密钥只在这里脱敏显示；写入后需要重启网关（新值不会回显）。</p>
      {error && <div className="error">{error}</div>}
      {notice && <div className="pill">{notice}</div>}

      <div className="stat-grid">
        <div className="card stat"><span>用户</span><strong>{overview.users.total}</strong><em>管理员 {overview.users.admins}</em></div>
        <div className="card stat"><span>今日 tokens</span><strong>{overview.usage_today.tokens.toLocaleString()}</strong><em>{overview.usage_today.requests} 次请求</em></div>
        <div className="card stat"><span>邀请码</span><strong>{overview.invites.total}</strong><em>已使用 {overview.invites.used}</em></div>
        <div className="card stat"><span>审计记录</span><strong>{overview.audit_records}</strong><em>最近 30 条见下</em></div>
      </div>

      <div className="card">
        <div className="row between">
          <strong>服务状态</strong>
          <div className="btn-row">
            <button className="btn" onClick={runProbe} disabled={busy}>模型探测</button>
            <button className="btn" onClick={refresh}>刷新</button>
          </div>
        </div>
        {probe && <div className="hint" style={{ textAlign: "left" }}>{probe}</div>}
        <div className="kv">
          <div>模型通道<strong>{overview.upstream.configured ? "已配置" : "未配置"}</strong></div>
          <div>共享知识库<strong>{(overview.knowledge.ragflow === "ok"
            ? `正常（${overview.knowledge.dataset.documents ?? 0} 篇 / ${overview.knowledge.dataset.chunks ?? 0} 块）`
            : overview.knowledge.ragflow === "unconfigured"
              ? "未配置"
              : overview.knowledge.ragflow === "error"
                ? "不可达"
                : overview.knowledge.ragflow)}</strong></div>
          <div>语料映射<strong>{overview.knowledge.mapping.documents ?? 0} 篇（已解析 {overview.knowledge.mapping.parsed ?? 0}）</strong></div>
        </div>
      </div>

      <div className="card">
        <strong>集成与密钥（脱敏）</strong>
        <table className="admin-table">
          <thead><tr><th>配置项</th><th>状态</th><th>当前值</th><th>更新</th></tr></thead>
          <tbody>
            {overview.integrations.map((item: any) => (
              <tr key={item.name}>
                <td>{integrationLabel[item.env_var] ?? "服务配置"}</td>
                <td>{item.configured ? "已配置" : "未配置"}</td>
                <td className="mono">{item.masked || "—"}</td>
                <td>
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      type="password"
                      placeholder={item.env_var === "RAGFLOW_BASE" ? "http://127.0.0.1:9380" : "粘贴新值"}
                      value={inputs[item.name] ?? ""}
                      onChange={(e) => setInputs({ ...inputs, [item.name]: e.target.value })}
                    />
                    <button className="btn" disabled={busy || !(inputs[item.name] ?? "").trim()} onClick={() => save(item.name)}>保存</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <div className="row between">
          <strong>用户</strong>
          <button
            className="btn"
            onClick={async () => {
              const result = await api.admin.invite("console");
              setInvite(result.invite);
              await refresh();
            }}
          >
            生成邀请码
          </button>
        </div>
        {invite && <div className="hint" style={{ textAlign: "left" }}>新邀请码：<span className="mono">{invite}</span></div>}
        <table className="admin-table">
          <thead><tr><th>用户名</th><th>角色</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.user_id}>
                <td>{user.username}</td>
                <td>{user.role === "admin" ? "管理员" : "用户"}</td>
                <td>{user.status === "active" ? "正常" : "已停用"}</td>
                <td>
                  <button
                    className="btn ghost"
                    onClick={async () => {
                      await api.admin.userStatus(user.user_id, user.status === "active" ? "disabled" : "active");
                      await refresh();
                    }}
                  >
                    {user.status === "active" ? "停用" : "启用"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <strong>审计日志（最近 30 条）</strong>
        <table className="admin-table">
          <thead><tr><th>时间</th><th>用户</th><th>动作</th><th>对象</th><th>状态</th></tr></thead>
          <tbody>
            {audit.map((row) => (
              <tr key={row.id}>
                <td>{new Date(row.at * 1000).toLocaleString("zh-CN", { hour12: false })}</td>
                <td className="mono">{row.user_id.slice(0, 8)}</td>
                <td>{row.action}</td>
                <td className="mono">{(integrationLabel[row.target] || row.target || "").slice(0, 28)}</td>
                <td>{row.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
