import path from "node:path";
import { canBootstrapPython } from "./runtime/bootstrap.js";
import { detectConda, installConda, isCondaPrefix } from "./runtime/conda.js";
import { canBootstrapR, inspectMambaR, prepareMambaR } from "./runtime/micromamba.js";
import { cleanEnvironment, ordinaryDirectory, prependPath } from "./runtime/process.js";
import { findSystemPython, probeManagedR, probePython, probeR, pythonDirs } from "./runtime/probes.js";
import type { PythonCapability, RCapability } from "./runtime/probes.js";
import { inspectVenv, prepareVenv } from "./runtime/venv.js";

export const RUNTIME_ENVIRONMENT_NAME = "CitrusScholar_env";
export const CONDA_INSTALLER_URL = "https://conda-forge.org/download/";

export interface RuntimeOptions {
  userDataDir: string;
  condaPath?: string;
  /** Separate opt-in to manage R via an already available Conda installation. */
  prepareR?: boolean;
  target?: "python" | "r";
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}

interface RuntimeDetails extends Partial<RCapability> {
  environmentName: typeof RUNTIME_ENVIRONMENT_NAME;
  prefix: string;
  message: string;
  provider?: PythonCapability["provider"];
  capabilities: { python: boolean; r: boolean };
  canPrepareR: boolean;
  condaPath?: string;
}

export type RuntimeStatus = RuntimeDetails & (
  | ({ state: "ready" } & PythonCapability)
  | { state: "conda-missing"; python?: undefined; installerUrl: string }
  | { state: "environment-missing" | "error"; python?: undefined }
);

type Discovery = { status: RuntimeStatus; condaPrefix: string; rPrefix: string; root: string; systemPython?: string; bootstrap?: boolean };
const activePreparations = new Map<string, Promise<RuntimeStatus>>();
const rootOf = (dir: string) => path.resolve(dir, "runtime");
const formatError = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(-1500);

async function discover(options: RuntimeOptions): Promise<Discovery> {
  const root = rootOf(options.userDataDir);
  const condaPrefix = path.join(root, RUNTIME_ENVIRONMENT_NAME);
  const rPrefix = path.join(root, `${RUNTIME_ENVIRONMENT_NAME}_R`);
  const paths = { root, condaPrefix, rPrefix };
  const details: RuntimeDetails = {
    environmentName: RUNTIME_ENVIRONMENT_NAME, prefix: condaPrefix, message: "", capabilities: { python: false, r: false }, canPrepareR: false,
  };
  try {
    const rootExists = await ordinaryDirectory(root);
    // An existing managed prefix remains useful after the parent Conda installation moves away.
    const isPrefix = (prefix: string) => rootExists ? isCondaPrefix(prefix).catch(() => false) : Promise.resolve(false);
    const [legacy, rManaged] = await Promise.all([isPrefix(condaPrefix), isPrefix(rPrefix)]);
    const [python, r] = await Promise.all([
      (async () => (rootExists ? await inspectVenv(root).catch(() => undefined) : undefined) ?? (options.condaPath && legacy ? await probePython(condaPrefix, "conda") : undefined))(),
      (async () => {
        const current = rootExists ? await inspectMambaR(root).catch(() => undefined) : undefined;
        return await probeR([...(legacy ? [condaPrefix] : []), ...(rManaged ? [rPrefix] : [])])
          ?? (current ? await probeManagedR(current, "micromamba") : undefined);
      })(),
    ]);
    // Never scan PATH or launch Conda during ordinary startup, checking or preparation.
    const condaPath = options.condaPath ? await detectConda(options.condaPath) : undefined;
    const available = { ...details, ...r, condaPath, canPrepareR: !!condaPath || canBootstrapR(), capabilities: { python: !!python, r: !!r } };
    if (python) return { ...paths, status: { ...available, ...python, state: "ready", message: options.condaPath && !condaPath
      ? "所选 Conda 无法验证，仍可使用已就绪的应用科研环境。" : r ? "Python 与 R 科研环境均已就绪。" : "Python 科研环境已就绪。R 尚未配置。" } };
    const [systemPython, bootstrap] = await Promise.all([findSystemPython(), canBootstrapPython()]);
    if (systemPython || bootstrap || condaPath) {
      const provider = condaPath && (legacy || options.condaPath || (!systemPython && !bootstrap)) ? "conda" : "venv";
      return { ...paths, systemPython, bootstrap, status: { ...available, provider, state: "environment-missing", message: options.condaPath && !condaPath
        ? "所选 Conda 无法验证。仍可准备独立的 Python 虚拟环境。" : "Python 科研环境尚未创建或需要修复。" } };
    }
    return { ...paths, status: { ...available, state: "conda-missing", installerUrl: CONDA_INSTALLER_URL,
      message: "当前平台无法自动准备 Python。请安装 Python 3.11–3.14，然后重试。" } };
  } catch (error) {
    return { ...paths, status: { ...details, state: "error", message: formatError(error) } };
  }
}

/** Read-only discovery. Never downloads or installs anything. */
export async function checkRuntime(options: RuntimeOptions): Promise<RuntimeStatus> {
  return (await discover(options)).status;
}

async function prepare(options: RuntimeOptions): Promise<RuntimeStatus> {
  options.onProgress?.("正在检查应用的 Python 与 R 科研环境…");
  const { status, root, condaPrefix, rPrefix, systemPython, bootstrap } = await discover(options);
  const { onProgress, signal } = options;
  const cancelled = (value: RuntimeStatus): RuntimeStatus => ({ ...value, message: "已取消科研环境准备。" });
  if (signal?.aborted) return cancelled(status);
  let updated = status;
  if (status.state === "environment-missing" && options.target !== "r") {
    try {
      await ordinaryDirectory(root, true);
      let python: PythonCapability | undefined;
      if (status.provider === "conda" && status.condaPath) {
        try {
          onProgress?.("正在准备应用专用 Conda Python 环境…");
          await installConda(condaPrefix, status.condaPath, "python", signal);
          python = await probePython(condaPrefix, "conda", signal);
          signal?.throwIfAborted();
          if (!python) throw new Error("Conda Python 未通过绘图或 PDF 验证。");
        } catch (error) {
          signal?.throwIfAborted();
          if (!systemPython && !bootstrap) throw error;
          onProgress?.("Conda Python 不可用，正在改用独立虚拟环境…");
        }
      }
      python ??= await prepareVenv(root, systemPython, onProgress, signal);
      updated = { ...status, ...python, state: "ready", capabilities: { ...status.capabilities, python: true },
        message: status.capabilities.r ? "Python 与 R 科研环境均已就绪。" : "Python 科研环境已就绪。R 尚未配置。" };
    } catch (error) {
      if (signal?.aborted) return cancelled(status);
      updated = { ...status, state: "error", message: `Python 科研环境准备失败。${formatError(error)}` };
    }
  }
  if (signal?.aborted) return cancelled(updated);
  if ((options.prepareR || options.target === "r") && !updated.capabilities.r) {
    if (!updated.canPrepareR) return { ...updated, message: `${updated.message} 如需 R，可安装包含 ggplot2 的 R 4.3+，或选择 Conda 后重试。` };
    try {
      await ordinaryDirectory(root, true);
      onProgress?.("正在准备应用专用 R 与 ggplot2 环境…");
      let r: RCapability | undefined;
      if (updated.condaPath && (options.condaPath || !canBootstrapR())) {
        try {
          await installConda(rPrefix, updated.condaPath, "r", signal);
          r = await probeManagedR(rPrefix, "conda");
          if (!r) throw new Error("Conda R 或 ggplot2 未通过验证。");
        } catch (error) {
          signal?.throwIfAborted();
          if (!canBootstrapR()) throw error;
        }
      }
      r ??= await prepareMambaR(root, (prefix) => probeManagedR(prefix, "micromamba"), signal);
      if (!r) throw new Error("R 或 ggplot2 未通过验证。");
      updated = { ...updated, ...r, capabilities: { ...updated.capabilities, r: true },
        message: updated.state === "ready" ? "Python 与 R 科研环境均已就绪。" : `${updated.message} R 已就绪。` };
    } catch (error) {
      if (signal?.aborted) return cancelled(updated);
      updated = { ...updated, message: `${updated.message} R 准备失败。${formatError(error)}` };
    }
  }
  return updated;
}

/** Call only after explicit approval. Concurrent preparations share an operation per app data dir. */
export function prepareRuntime(options: RuntimeOptions): Promise<RuntimeStatus> {
  const root = rootOf(options.userDataDir);
  const inFlight = activePreparations.get(root);
  if (inFlight) return inFlight;
  const result = prepare(options).finally(() => activePreparations.delete(root));
  activePreparations.set(root, result);
  return result;
}

/** Use this for scoped children. Unavailable capabilities never populate CITRUS_* commands. */
export function runtimeEnvironment(status: RuntimeStatus, env = process.env): NodeJS.ProcessEnv {
  const dirs = status.state === "ready" ? pythonDirs(status.prefix, status.provider) : [];
  const result = prependPath([...dirs, ...(status.rProvider && status.rProvider !== "system" ? status.rDirs ?? [] : [])], cleanEnvironment(env));
  if (status.state === "ready") {
    Object.assign(result, { CITRUS_RUNTIME_PREFIX: status.prefix, CITRUS_PYTHON: status.python, MPLBACKEND: "Agg" });
    if (status.provider === "venv") {
      for (const key of Object.keys(result)) if (/^(VIRTUAL_ENV|__PYVENV_LAUNCHER__|CONDA_PREFIX(?:_\d+)?|CONDA_DEFAULT_ENV|CONDA_SHLVL)$/i.test(key)) delete result[key];
      result.VIRTUAL_ENV = status.prefix;
    }
  }
  if (status.capabilities.r) Object.assign(result, { CITRUS_R: status.r, CITRUS_RSCRIPT: status.rscript, ...(status.rProvider !== "system" ? { R_LIBS_USER: "NULL" } : {}) });
  return result;
}

/** Compatibility for existing main-process callers. Prefer scoped runtimeEnvironment for new code. */
export function applyRuntimeEnvironment(status: RuntimeStatus): boolean {
  if (status.state !== "ready" && !status.capabilities.r) return false;
  const env = runtimeEnvironment(status);
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  return true;
}
