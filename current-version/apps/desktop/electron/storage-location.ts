import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function configFile(): string {
  return path.join(os.homedir(), '.citrusscholar-rsi', 'storage.json');
}

export function defaultStorage(): string {
  return path.join(os.homedir(), 'CitrusScholarRSIData');
}

export function configuredStorage(): string | null {
  if (process.env.CITRUS_DATA_DIR) return path.resolve(process.env.CITRUS_DATA_DIR);
  let text: string;
  try { text = fs.readFileSync(configFile(), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const { directory } = JSON.parse(text);
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('本地数据目录配置无效');
  return directory;
}

/** Keep the pointer outside the chosen data directory. Never move existing data. */
export function selectStorage(parent?: string): string {
  if (process.env.CITRUS_DATA_DIR) throw new Error('数据目录由 CITRUS_DATA_DIR 指定');
  const directory = parent ? path.join(parent, 'CitrusScholarRSIData') : defaultStorage();
  fs.mkdirSync(directory, { recursive: true });
  const real = fs.realpathSync(directory);
  const check = path.join(real, `.write-test-${randomUUID()}`);
  fs.writeFileSync(check, '', { flag: 'wx', mode: 0o600 });
  fs.unlinkSync(check);
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ directory: real }), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
  return real;
}
