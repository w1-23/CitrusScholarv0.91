import logo from '../../build/icon.png';
import { useId, useState, type FormEvent } from 'react';
import { api } from '../lib/bridge.js';
import { languageOptions, useLocale, type UiLanguage } from '../lib/locale.js';
import { ChoiceMenu } from './ActionMenu.js';

export default function Login({ onDone, onLanguageChange }: {
  onDone: (user: unknown) => void | Promise<void>;
  onLanguageChange?: (language: UiLanguage) => void;
}) {
  const { language, t, errorText } = useLocale();
  const id = useId();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [error, setError] = useState<{ cause: unknown; mode: 'login' | 'register' } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const out = mode === 'login' ? await api.login(username, password) : await api.register(username, password, invite);
      await onDone(out.user);
    } catch (cause) {
      setError({ cause, mode });
    } finally {
      setBusy(false);
    }
  }

  return <div className="login-page">
    <form className="login-card" onSubmit={submit}>
      <div className="row between">
        <div className="brand" style={{ padding: '0 0 14px' }}>
          <img className="brand-logo" src={logo} width={36} height={36} alt="" />
          <h1>CitrusScholar</h1>
        </div>
        {onLanguageChange && <ChoiceMenu label={t('界面语言', 'Interface language')} value={language} options={languageOptions} onChange={onLanguageChange} placement="bottom" />}
      </div>
      <p>{t('邀请制科研助手。登录后模型与知识库由服务器统一提供，服务密钥不会下发到本机。', 'An invitation-only research assistant. After sign-in, the server provides models and the knowledge base without sending service keys to this device.')}</p>
      <div className="tabs">
        <button type="button" className={mode === 'login' ? 'active' : ''} aria-pressed={mode === 'login'} disabled={busy} onClick={() => { setMode('login'); setError(null); }}>{t('登录', 'Sign in')}</button>
        <button type="button" className={mode === 'register' ? 'active' : ''} aria-pressed={mode === 'register'} disabled={busy} onClick={() => { setMode('register'); setError(null); }}>{t('邀请注册', 'Register with an invite')}</button>
      </div>
      <div className="field">
        <label htmlFor={`${id}-username`}>{t('用户名', 'Username')}</label>
        <input id={`${id}-username`} value={username} onChange={e => setUsername(e.target.value)} autoFocus autoComplete="username" />
      </div>
      <div className="field">
        <label htmlFor={`${id}-password`}>{t('密码', 'Password')}</label>
        <input id={`${id}-password`} type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
      </div>
      {mode === 'register' && <div className="field">
        <label htmlFor={`${id}-invite`}>{t('邀请码', 'Invitation code')}</label>
        <input id={`${id}-invite`} value={invite} onChange={e => setInvite(e.target.value)} placeholder="CS3-XXXXXX" />
      </div>}
      <button className="btn primary" style={{ width: '100%' }} disabled={busy || !username || password.length < 8}>
        {busy ? t('请稍候…', 'Please wait…') : mode === 'login' ? t('登录', 'Sign in') : t('创建账号', 'Create an account')}
      </button>
      {error && <div className="error" role="alert">{errorText(error.cause, error.mode === 'login' ? t('无法登录，请检查连接或账号后重试。', 'Could not sign in. Check your connection or account and try again.') : t('无法创建账号，请检查连接和邀请码后重试。', 'Could not create the account. Check your connection and invitation code, then try again.'))}</div>}
    </form>
  </div>;
}
