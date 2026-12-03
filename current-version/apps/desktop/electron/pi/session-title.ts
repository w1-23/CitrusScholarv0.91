import path from 'node:path';

export function defaultTitle(title: string) { return ['新会话', 'New conversation', 'New session'].includes(title.trim()); }

export function summarizeTitle(raw: string, fileNames: readonly string[] = []): string | undefined {
  const cleaned = raw.split(/\n\n(?:【科研场景：|本轮本地附件（|\[CitrusScholar request )/u, 1)[0]
    .replace(/```[\s\S]*?(?:```|$)/gu, ' ').replace(/^\s*#{1,6}\s+/u, '')
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  const attachment = fileNames[0] && path.posix.basename(fileNames[0].replace(/\\/g, '/')).replace(/\.[^.]+$/u, '');
  const attachmentOnly = !cleaned || ['请查看随本轮附上的资料。','Please review the attached files.'].includes(cleaned);
  const subject = attachmentOnly ? attachment : cleaned;
  if (!subject) return;
  const headline = subject.replace(/^(?:你好[，。!！ ]*|麻烦(?:你)?[， ]*|请(?:你|帮我)?[， ]*|帮我[， ]*|could you\s+|please\s+)/iu, '').trim() || subject;
  const first = headline.match(/^.+?[。！？!?](?=\s|$|[\p{Script=Han}])/u)?.[0] ?? headline;
  const points = [...first.trim().replace(/[。！？!?]+$/u, '')];
  return points.length > 36 ? `${points.slice(0, 35).join('').trimEnd()}…` : points.join('');
}
