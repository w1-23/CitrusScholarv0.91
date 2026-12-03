import { createHash } from 'node:crypto';

export type WebEvidence = { ref: string; url: string; title: string };

export function webEvidence(urlValue: unknown, titleValue: unknown): WebEvidence | undefined {
  if (typeof urlValue !== 'string' || urlValue.length > 2000) return;
  try {
    const url = new URL(urlValue);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
    url.hash = '';
    const ref = 'W' + createHash('sha256').update(url.href).digest('hex').slice(0, 12);
    const title = typeof titleValue === 'string' ? titleValue.replace(/\s+/g, ' ').trim().slice(0, 280) : '';
    return { ref, url: url.href, title: title || url.hostname };
  } catch { return; }
}
