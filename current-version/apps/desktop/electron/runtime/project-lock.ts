import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { cleanEnvironment, existsStat, run } from './process.js';

export interface ProjectPythonLock { version: 1; pythonVersion: string; platform: string; arch: string; packages: string[]; }
const LOCK = 'python-lock.json';
const EXACT = /^[a-z0-9][a-z0-9._-]*==[a-z0-9][a-z0-9!+._-]*$/i;
const name = (pin: string) => pin.split('==', 1)[0].toLowerCase().replace(/[-_.]+/g, '-');
const inspect = `import importlib.metadata as m,json,sys
print(json.dumps({'pythonVersion':sys.version.split()[0], 'packages':sorted(d.metadata['Name']+'=='+d.version for d in m.distributions() if d.metadata.get('Name') and d.metadata['Name'].lower() not in ('pip','setuptools','wheel'))}))`;

function validate(value: unknown): ProjectPythonLock {
  const v = value as ProjectPythonLock | undefined;
  if (!v || v.version !== 1 || !/^3\.\d+\.\d+$/.test(v.pythonVersion) || v.platform !== process.platform || v.arch !== process.arch ||
      !Array.isArray(v.packages) || v.packages.length < 1 || v.packages.length > 300 ||
      v.packages.some(pin => typeof pin !== 'string' || pin.length > 160 || !EXACT.test(pin)) ||
      new Set(v.packages.map(name)).size !== v.packages.length) throw new Error('项目 Python 锁定记录无效或不适用于本机。');
  return v;
}

export async function readProjectLock(root: string) {
  const file = path.join(root, LOCK);
  const info = await existsStat(file);
  if (!info) return;
  if (!info.isFile() || info.size > 64_000) throw new Error('项目 Python 锁定记录无效。');
  return validate(JSON.parse(await readFile(file, 'utf8')));
}

export async function captureProjectLock(python: string, signal?: AbortSignal): Promise<ProjectPythonLock> {
  const installed = JSON.parse(await run(python, ['-I', '-B', '-c', inspect], 20_000, cleanEnvironment(process.env), signal));
  return validate({ version: 1, platform: process.platform, arch: process.arch, ...installed });
}

export function sameProjectLock(expected: ProjectPythonLock, actual: ProjectPythonLock): boolean {
  const canonical = (packages: string[]) => packages.map(pin => `${name(pin)}==${pin.split('==')[1]}`).sort().join('\n');
  return expected.pythonVersion === actual.pythonVersion && expected.platform === actual.platform && expected.arch === actual.arch &&
    canonical(expected.packages) === canonical(actual.packages);
}

export async function writeProjectLock(root: string, lock: ProjectPythonLock) {
  const dest = path.join(root, LOCK);
  const temporary = `${dest}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(validate(lock), null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await rename(temporary, dest);
  } finally { await rm(temporary, { force: true }); }
}
