import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings } from '../config.js';

const separator = '\n\n[CitrusScholar request ';
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
export type TurnPreferences = Pick<AppSettings, 'language'|'answerLength'|'outputFormat'|'citationStyle'|'autoWeb'|'autoKnowledge'>;
export type TurnFile = { id: string; name: string; relative: string; kind: 'attachment'|'artifact'; bytes: number };
export type DeliveryMode = "steer" | "followUp";
export type TurnInput = { text: string; submissionId?: string; displayText?: string; handoffDir?: string; files: TurnFile[]; preferences: TurnPreferences };

export function createTurnInput(cwd: string, input: TurnInput): string {
  const id = randomUUID();
  const root = path.join(cwd, '.requests');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(root, `${id}.json`), JSON.stringify(input), { flag:'wx', mode:0o600 });
  const { language, answerLength, outputFormat, citationStyle, autoWeb, autoKnowledge } = input.preferences;
  const files = input.files.map(f => f.relative);
  return `${input.text}${separator}${id}]\n回答偏好：语言 ${language}，篇幅 ${answerLength}，格式 ${outputFormat}，引用样式 ${citationStyle}。\n${autoWeb ? '可以主动使用公网搜索和网页浏览。' : '仅当用户明确要求公网检索或读取网页时使用相关工具。'}\n${autoKnowledge ? '可按需使用科研知识库。' : '没有明确请求时不自动查询科研知识库。'}${files.length ? `\n本轮附件（本地工具路径）：${JSON.stringify(files)}。请使用本地工具按需读取。` : ''}${input.handoffDir ? `\n交付文件请写入应用托管目录 ${JSON.stringify(input.handoffDir)}，并用 deliver_artifacts 登记用户所需文件，登记时使用 outputs/ 相对路径。` : ""}\n请勿在回答中复述控制信息或请求编号。`;
}

export function readTurnInput(cwd: string, raw: string): TurnInput | undefined {
  const start = raw.lastIndexOf(separator);
  const end = raw.indexOf(']', start + separator.length);
  if (start < 0 || end < 0) return;
  const id = raw.slice(start + separator.length, end);
  if (!UUID.test(id)) return;
  try {
    const data = JSON.parse(fs.readFileSync(path.join(cwd, '.requests', `${id}.json`), 'utf8')) as TurnInput;
    if (typeof data.text !== 'string' || data.text !== raw.slice(0, start) || !Array.isArray(data.files) || !data.preferences) return;
    return data;
  } catch { return; }
}

export function permitsPublicWeb(input: TurnInput | undefined): boolean {
  if (!input) return false;
  if (/(?:不要|不用|禁止|无需|别|不必)\s*(?:主动)?(?:联网|上网|搜索|浏览|访问网页)|(?:do not|don't|without|never)\s+(?:use the web|search|browse|go online)/iu.test(input.text)) return false;
  if (input.preferences.autoWeb) return true;
  const request = /(?:请|帮我|能否|麻烦)?(?:联网检索|公网搜索|网上搜索|上网查|搜索一下|搜索公开|查找公开|打开网页|浏览网页|打开链接|读取网页)|^\s*(?:search|browse|look up|open (?:the |this )?link)\b/iu;
  const linked = /https?:\/\//iu.test(input.text) && /打开|查看|读|访问|浏览|参考|open|read|browse|visit/iu.test(input.text);
  return request.test(input.text) || linked;
}
