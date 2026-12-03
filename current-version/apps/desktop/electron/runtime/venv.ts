import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { bootstrapPython } from "./bootstrap.js";
import { cleanEnvironment, existsStat, ordinaryDirectory, run, WINDOWS } from "./process.js";
import { PYTHON_PACKAGES, probePython, venvBin } from "./probes.js";

const POINTER_FILE = "venv-current.json";

async function pointer(root: string) {
  const file = path.join(root, POINTER_FILE);
  const info = await existsStat(file);
  if (!info) return;
  if (!info.isFile() || info.size > 1024) throw new Error("虚拟环境记录无效，未修改该路径。");
  const name: unknown = JSON.parse(await readFile(file, "utf8"));
  if (typeof name !== "string" || !/^venv-[a-zA-Z0-9]{6}$/.test(name)) throw new Error("虚拟环境记录无效。");
  return name;
}

export async function inspectVenv(root: string) {
  const name = await pointer(root);
  if (!name) return;
  const prefix = path.join(root, name);
  if (!(await ordinaryDirectory(prefix)) || !(await existsStat(path.join(prefix, "pyvenv.cfg")))?.isFile()) return;
  return probePython(prefix, "venv");
}

export interface VenvPreparation {
  lockedPackages?: readonly string[];
  requireExplicitBase?: boolean;
  beforeCommit?: (python: string) => Promise<void>;
}

export async function prepareVenv(root: string, base: string | undefined, progress?: (message: string) => void, signal?: AbortSignal, options: VenvPreparation = {}) {
  // Validate the pointer before creating anything and preserve the previous environment until success.
  await pointer(root);
  const prefix = await mkdtemp(path.join(root, "venv-"));
  const selectTmp = path.join(prefix, POINTER_FILE);
  let committed = false;
  const env = cleanEnvironment(process.env);
  for (const key of Object.keys(env)) {
    if (/^(PIP_|VIRTUAL_ENV$|__PYVENV_LAUNCHER__$)/i.test(key)) delete env[key];
  }
  env.PIP_CONFIG_FILE = os.devNull;
  try {
    const initialize = (python: string) => run(python, ["-I", "-B", "-m", "venv", "--copies", prefix], 180_000, env, signal);
    if (base) {
      try { await initialize(base); }
      catch {
        signal?.throwIfAborted();
        if (options.requireExplicitBase) throw new Error('应用管理的基础 Python 无法创建项目虚拟环境。');
        // Some distributions ship venv but omit the wheels used by ensurepip.
        progress?.("本机 Python 无法创建虚拟环境，正在准备应用专用 Python…");
        for (const item of await readdir(prefix)) await rm(path.join(prefix, item), { recursive: true, force: true });
        await initialize(await bootstrapPython(root, signal));
      }
    } else {
      progress?.("正在下载并校验应用专用 Python…");
      await initialize(await bootstrapPython(root, signal));
    }
    const python = path.join(venvBin(prefix), WINDOWS ? "python.exe" : "python");
    // Never invoke pip unless this executable demonstrably resolves to the newly created venv.
    await run(python, ["-I", "-B", "-c", "import os,sys; assert sys.prefix != sys.base_prefix and os.path.normcase(os.path.realpath(sys.prefix)) == os.path.normcase(os.path.realpath(sys.argv[1]))", prefix], 15_000, env, signal);
    progress?.("正在为应用虚拟环境安装 Python 科研软件包…");
    const indexes = ["https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple/", "https://mirrors.aliyun.com/pypi/simple/", "https://pypi.org/simple/"];
    for (const [index, source] of indexes.entries()) {
      try {
        await run(python, ["-I", "-B", "-m", "pip", "--isolated", "--disable-pip-version-check", "--no-cache-dir", "--timeout", "12", "--retries", "1", "install", "--no-input", "--no-user", "--only-binary=:all:", "--index-url", source, ...(options.lockedPackages ? ["--no-deps", ...options.lockedPackages] : PYTHON_PACKAGES)], 15 * 60_000, env, signal);
        break;
      } catch (error) {
        signal?.throwIfAborted();
        if (index === indexes.length - 1) throw error;
        progress?.("当前软件包镜像不可用，正在切换下载源…");
      }
    }
    progress?.("正在验证 Python、绘图和 PDF 软件包…");
    const verified = await probePython(prefix, "venv", signal);
    signal?.throwIfAborted();
    if (!verified) throw new Error("Python 软件包未通过绘图或 PDF 验证。");
    await options.beforeCommit?.(verified.python);
    signal?.throwIfAborted();
    await writeFile(selectTmp, JSON.stringify(path.basename(prefix)), { mode: 0o600, flag: "wx" });
    signal?.throwIfAborted();
    await rename(selectTmp, path.join(root, POINTER_FILE));
    committed = true;
    return verified;
  } finally {
    if (!committed) await rm(prefix, { recursive: true, force: true });
  }
}
