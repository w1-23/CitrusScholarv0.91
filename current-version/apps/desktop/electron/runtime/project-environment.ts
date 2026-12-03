import { bootstrapPython, canBootstrapPython } from './bootstrap.js';
import path from 'node:path';
import { ordinaryDirectory } from './process.js';
import { captureProjectLock, readProjectLock, sameProjectLock, writeProjectLock, type ProjectPythonLock } from './project-lock.js';
import { inspectVenv, prepareVenv } from './venv.js';
import type { PythonCapability } from './probes.js';

export interface ProjectRuntimeStatus {
  state: 'ready' | 'missing' | 'repair';
  canPrepare: boolean;
  lock: ProjectPythonLock | null;
  python?: string;
}
export interface ProjectRuntimePreparation { restore?: boolean; signal?: AbortSignal; onProgress?: (message: string) => void; }

export class ProjectEnvironment {
  private readonly cached = new Map<string, PythonCapability>();
  private readonly preparations = new Map<string, Promise<ProjectRuntimeStatus>>();
  private bootstrapGate: Promise<unknown> = Promise.resolve();
  constructor(private readonly data: string) {}
  root(id: string) {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('工作区编号无效。');
    return path.join(this.data, 'runtime', 'projects', id);
  }
  getCached(id: string) { return this.cached.get(id); }

  private async validateParents() {
    for (const directory of [path.join(this.data, 'runtime'), path.join(this.data, 'runtime', 'projects')]) {
      if (!(await ordinaryDirectory(directory))) return false;
    }
    return true;
  }

  async check(id: string): Promise<ProjectRuntimeStatus> {
    const root = this.root(id);
    const canPrepare = await canBootstrapPython();
    if (!(await this.validateParents()) || !(await ordinaryDirectory(root))) {
      this.cached.delete(id);
      return { state: 'missing', canPrepare, lock: null };
    }
    try {
      const lock = await readProjectLock(root) ?? null;
      const current = await inspectVenv(root);
      if (lock && current && sameProjectLock(lock, await captureProjectLock(current.python))) {
        this.cached.set(id, current);
        return { state: 'ready', canPrepare, lock, python: current.python };
      }
      this.cached.delete(id);
      return { state: lock || current ? 'repair' : 'missing', canPrepare, lock };
    } catch {
      this.cached.delete(id);
      return { state: 'repair', canPrepare, lock: null };
    }
  }

  prepare(id: string, options: ProjectRuntimePreparation): Promise<ProjectRuntimeStatus> {
    const inFlight = this.preparations.get(id);
    if (inFlight) return inFlight;
    const pending = this.prepareOnce(id, options).finally(() => this.preparations.delete(id));
    this.preparations.set(id, pending);
    return pending;
  }

  private async prepareOnce(id: string, { restore, signal, onProgress }: ProjectRuntimePreparation) {
    const existing = await this.check(id);
    signal?.throwIfAborted();
    if (existing.state === 'ready' && !restore) return existing;
    if (!existing.canPrepare) throw new Error('此平台没有可校验的应用管理 Python，未安装项目环境。');
    const root = this.root(id);
    const shared = path.join(this.data, 'runtime', 'project-python');
    for (const directory of [path.join(this.data, 'runtime'), path.join(this.data, 'runtime', 'projects'), root, shared]) await ordinaryDirectory(directory, true);
    const lock = await readProjectLock(root);
    if (restore && !lock) throw new Error('此项目没有可用于恢复的依赖锁定记录。');
    onProgress?.('正在检查应用管理的基础 Python…');
    const bootstrap = this.bootstrapGate.then(() => bootstrapPython(shared, signal));
    this.bootstrapGate = bootstrap.catch(() => {});
    const base = await bootstrap;
    let result: ProjectPythonLock | undefined;
    const python = await prepareVenv(root, base, onProgress, signal, {
      requireExplicitBase: true,
      lockedPackages: lock?.packages,
      beforeCommit: async (interpreter) => {
        result = await captureProjectLock(interpreter, signal);
        if (lock && !sameProjectLock(lock, result)) throw new Error('新环境和项目锁定记录不一致，旧环境未替换。');
        signal?.throwIfAborted();
        if (!lock) await writeProjectLock(root, result);
      },
    });
    this.cached.set(id, python);
    return { state: 'ready', canPrepare: true, lock: result!, python: python.python } satisfies ProjectRuntimeStatus;
  }
}
