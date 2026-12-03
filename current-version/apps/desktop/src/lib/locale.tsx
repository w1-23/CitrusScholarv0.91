import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';

export type UiLanguage = 'zh-CN' | 'en';
export type Translate = (zh: string, en: string) => string;

export const languageOptions: ReadonlyArray<{ value: UiLanguage; label: string }> = [
  { value: 'zh-CN', label: '简体中文' }, { value: 'en', label: 'English' },
];

export function resolveUiLanguage(preference?: string | null): UiLanguage {
  if (preference === 'zh-CN' || preference === 'en') return preference;
  if (typeof navigator === 'undefined' || !navigator.language) return 'zh-CN';
  return /^zh(?:-|$)/i.test(navigator.language) ? 'zh-CN' : 'en';
}

const errors: Partial<Record<string, readonly [string, string]>> = {
  network: ['无法连接服务器。', 'Could not connect to the server.'],
  bad_response: ['服务器返回了无法识别的响应。', 'The server sent an unrecognized response.'],
  unauthenticated: ['请登录后重试。', 'Sign in and try again.'],
  forbidden: ['没有权限执行此操作。', 'You do not have permission to do this.'],
  bad_credentials: ['账号凭据不正确。', 'The account credentials are incorrect.'],
  invite_invalid: ['邀请码无效。', 'The invitation code is invalid.'],
  invite_used: ['邀请码已经使用。', 'The invitation code has already been used.'],
  username_taken: ['用户名已存在。', 'That username is already taken.'],
  weak_password: ['密码至少需要 8 个字符。', 'Use a password with at least eight characters.'],
  bad_username: ['用户名长度为 3–32 个字符，可用字母、数字与 ._-。', 'Use 3–32 letters, digits, or ._- for the username.'],
  bad_status: ['账号状态不受支持。', 'The account state is not supported.'],
  bad_recovery_code: ['恢复码无效或已使用。', 'The recovery code is invalid or has already been used.'],
  unknown_integration: ['该服务配置项不受支持。', 'This integration setting is not supported.'],
  bad_value: ['配置值格式不正确。', 'The configuration value has an invalid format.'],
  quota_exceeded: ['今日额度已用完，请明日再试。', 'Today’s quota is exhausted. Try again tomorrow.'],
  model_unknown: ['所选模型不可用。', 'The selected model is unavailable.'],
  empty_query: ['检索内容不能为空。', 'Enter a search query.'],
  academic_unavailable: ['学术检索暂不可用。', 'Academic search is temporarily unavailable.'],
  search_unconfigured: ['服务器尚未配置公网搜索。', 'Public search is not configured on the server.'],
  search_timeout: ['公网搜索超时。', 'Public search timed out.'],
  search_unavailable: ['公网搜索暂不可用。', 'Public search is temporarily unavailable.'],
  browse_timeout: ['网页读取超时。', 'Reading the page timed out.'],
  browse_unavailable: ['网页暂时无法读取。', 'The page could not be read.'],
  browse_no_text: ['页面正文不可读，请打开原始链接。', 'Page text is unavailable. Open the original link.'],
  browse_pdf_unsupported: ['此 PDF 无法在线读取，请打开原始链接。', 'This PDF cannot be read online. Open the original link.'],
  browse_pdf_unreadable: ['此 PDF 无法在线读取，请打开原始链接。', 'This PDF cannot be read online. Open the original link.'],
  source_unknown: ['找不到该文献。', 'The source could not be found.'],
  chunk_unknown: ['找不到该文献片段。', 'The source excerpt could not be found.'],
};

/** Translate product-owned codes. Surface unrecognized third-party text separately as diagnostics. */
export function localizeError(language: UiLanguage, error: unknown, fallback?: string): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && Object.hasOwn(errors, error.code)) {
    const pair = errors[error.code];
    if (pair) return pair[language === 'en' ? 1 : 0];
  }
  return fallback ?? (language === 'en' ? 'The operation failed.' : '操作失败。');
}

function localeFor(language: UiLanguage) {
  const t: Translate = (zh, en) => language === 'zh-CN' ? zh : en;
  return { language, t, errorText: (error: unknown, fallback?: string) => localizeError(language, error, fallback) };
}

const LocaleContext = createContext(localeFor('zh-CN'));

export function LocaleProvider({ language, children }: { language: UiLanguage; children: ReactNode }) {
  const locale = useMemo(() => localeFor(language), [language]);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  return useContext(LocaleContext);
}
