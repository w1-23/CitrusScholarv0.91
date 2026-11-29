import logo from "../../build/icon.png";
import { useState } from "react";
import { api } from "../lib/bridge.js";

export default function Login({ onDone }: { onDone: (user: unknown) => void | Promise<void> }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const out = mode === "login" ? await api.login(username, password) : await api.register(username, password, invite);
      await onDone(out.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="brand" style={{ padding: "0 0 14px" }}>
          <img className="brand-logo" src={logo} width={36} height={36} alt="" />
          <div>
            <h1>CitrusScholar</h1>
            <span>v0.91</span>
          </div>
        </div>
        <p>邀请制科研助手。登录后模型与知识库均由服务器统一提供，密钥不会下发到本机。</p>
        <div className="tabs">
          <button type="button" className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>
            登录
          </button>
          <button type="button" className={mode === "register" ? "active" : ""} onClick={() => setMode("register")}>
            邀请注册
          </button>
        </div>
        <div className="field">
          <label>用户名</label>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" />
        </div>
        <div className="field">
          <label>密码</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </div>
        {mode === "register" && (
          <div className="field">
            <label>邀请码</label>
            <input value={invite} onChange={(e) => setInvite(e.target.value)} placeholder="CS3-XXXXXX" />
          </div>
        )}
        <button className="btn primary" style={{ width: "100%" }} disabled={busy || !username || password.length < 8}>
          {busy ? "请稍候…" : mode === "login" ? "登录" : "创建账号"}
        </button>
        {error && <div className="error">{error}</div>}
      </form>
    </div>
  );
}
