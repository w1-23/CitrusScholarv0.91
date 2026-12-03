import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateProjectDirectory } from './project-paths.js';
import { ProjectEnvironment, type ProjectRuntimePreparation } from './runtime/project-environment.js';
import { RUNTIME_ENVIRONMENT_NAME, runtimeEnvironment, type RuntimeStatus } from './runtime.js';
export type { ProjectRuntimeStatus, ProjectRuntimePreparation } from './runtime/project-environment.js';

export type ProjectMode = 'read-only' | 'workspace' | 'full';
export interface ProjectRecord {
  id: string;
  directory: string;
  label: string;
  identity: string;
  mode: ProjectMode;
  shellNetwork: boolean;
  mcpTools: string[];
}
export type ProjectUpdate = Partial<Pick<ProjectRecord,'mode'|'shellNetwork'>>;
const projectId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const modes = new Set<ProjectMode>(['read-only','workspace','full']);

export class ProjectRegistry {
  private readonly file: string;
  private readonly runtime: ProjectEnvironment;
  private readonly data: string;
  constructor(userDataDir: string) {
    this.data = fs.realpathSync.native(userDataDir);
    this.file = path.join(this.data, 'projects.json');
    this.runtime = new ProjectEnvironment(this.data);
  }

  list(): ProjectRecord[] {
    let file: fs.Stats;
    try { file = fs.lstatSync(this.file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    if (!file.isFile() || file.isSymbolicLink() || file.size > 256_000) throw new Error('工作区记录格式无效。');
    const data = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { version?: number; projects?: ProjectRecord[] };
    if (data?.version !== 1 || !Array.isArray(data.projects) || data.projects.length > 100 || data.projects.some(item => !item ||
      !projectId.test(item.id) || typeof item.directory !== 'string' || !path.isAbsolute(item.directory) || typeof item.label !== 'string' ||
      typeof item.identity !== 'string' || !modes.has(item.mode) || typeof item.shellNetwork !== 'boolean' ||
      !Array.isArray(item.mcpTools) || item.mcpTools.length !== 0)) throw new Error('工作区记录格式无效。');
    if (new Set(data.projects.map(row => row.id)).size !== data.projects.length) throw new Error('工作区编号重复。');
    return data.projects;
  }

  private save(projects: ProjectRecord[]) {
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, projects }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, this.file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }

  /** Selection comes from the native directory picker. Re-selecting a moved/replaced root reauthorizes it. */
  add(selectedDirectory: string): ProjectRecord {
    const { directory, identity } = validateProjectDirectory(selectedDirectory, this.data);
    const projects = this.list();
    const existing = projects.find(item => path.relative(item.directory, directory) === '');
    if (existing?.identity === identity) return existing;
    if (!existing && projects.length >= 100) throw new Error('工作区数量超过上限。');
    const record: ProjectRecord = { id: existing?.id ?? randomUUID(), directory, label: path.basename(directory), identity,
      mode: 'read-only', shellNetwork: false, mcpTools: [] };
    this.save([...projects.filter(item => item.id !== record.id), record]);
    return record;
  }

  /** Resolve and revalidate before binding a session or performing a privileged operation. */
  get(id: string): ProjectRecord {
    if (typeof id !== 'string' || !projectId.test(id)) throw new Error('工作区编号无效。');
    const item = this.list().find(row => row.id === id);
    if (!item) throw new Error('找不到工作区。');
    try {
      const current = validateProjectDirectory(item.directory, this.data);
      if (current.directory === item.directory && current.identity === item.identity) return item;
    } catch { /* Moved, removed or replaced. */ }
    throw new Error('工作区路径发生变化，请重新选择目录并授权。');
  }

  update(id: string, patch: ProjectUpdate): ProjectRecord {
    const item = this.get(id);
    if (!patch || typeof patch !== 'object' || Object.keys(patch).some(key => key !== 'mode' && key !== 'shellNetwork') ||
        (patch.mode !== undefined && !modes.has(patch.mode)) || (patch.shellNetwork !== undefined && typeof patch.shellNetwork !== 'boolean')) {
      throw new Error('工作区权限配置无效。');
    }
    if (patch.shellNetwork === true) throw new Error('没有通过验证的系统隔离，项目 Shell 网络权限不可用。');
    const mode = patch.mode ?? item.mode;
    const record = { ...item, mode, shellNetwork: false };
    this.save(this.list().map(row => row.id === item.id ? record : row));
    return record;
  }

  runtimeRoot(id: string) { return this.runtime.root(this.get(id).id); }
  checkEnvironment(id: string) { return this.runtime.check(this.get(id).id); }
  prepareEnvironment(id: string, options: ProjectRuntimePreparation = {}) { return this.runtime.prepare(this.get(id).id, options); }

  cachedEnvironment(id: string, env: NodeJS.ProcessEnv, appRuntime?: RuntimeStatus) {
    const python = this.runtime.getCached(this.get(id).id);
    const details = {
      environmentName: RUNTIME_ENVIRONMENT_NAME, prefix: '', message: '', canPrepareR: false,
      r: appRuntime?.r, rscript: appRuntime?.rscript, rDirs: appRuntime?.rDirs, rProvider: appRuntime?.rProvider,
      capabilities: { python: !!python, r: appRuntime?.capabilities.r ?? false },
    } as const;
    return runtimeEnvironment(python ? { ...details, ...python, state: 'ready' } : { ...details, state: 'environment-missing' }, env);
  }
}
