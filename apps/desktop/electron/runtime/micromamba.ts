import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdtemp, realpath, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { downloadPinnedAsset } from "./assets.js";
import { isCondaPrefix } from "./conda.js";
import { cleanEnvironment, existsStat, GNU_LIBC, ordinaryDirectory, run, WINDOWS } from "./process.js";

const VERSION = "2.10.0-0";
const TARGETS: Record<string, [string, number, string]> = {
  "linux-x64": ["linux-64", 679631392, "701f39c06f8e6a670a0e186c8479b9e5c0502a2f0cda6cef65d83bdd2875e8bd"],
  "linux-arm64": ["linux-aarch64", 679631414, "3bb56786e21b9b24024f599fe9185b4a59dc3f9f59937a42311ee583adbbb23c"],
  "darwin-x64": ["osx-64", 679631409, "8421462a1ef1df9f7acd114f9e2a24c1332ce4f4e29f44465b4acb44e2755172"],
  "darwin-arm64": ["osx-arm64", 679631413, "c547639f5caf742236641c362746abb4a3505774753ecd08fe341643670c4c01"],
  "win32-x64": ["win-64.exe", 679631406, "f8b4284bd4eb1134122eaf93b3ea6c7be567e596de5829e1a6f478e34e41974a"],
};
const REPO = "mamba-org/micromamba-releases";

export function mambaAsset(platform: string, arch: string, glibc: boolean) {
  if (platform === "linux" && !glibc) return;
  const mapping = TARGETS[`${platform}-${arch}`];
  if (!mapping) return;
  const [target, id, sha256] = mapping;
  return { sha256, assetUrl: `https://api.github.com/repos/${REPO}/releases/assets/${id}`,
    url: `https://github.com/${REPO}/releases/download/${VERSION}/micromamba-${target}` };
}
const currentAsset = mambaAsset(process.platform, process.arch, GNU_LIBC);
export function canBootstrapR(): boolean { return !!currentAsset; }

const POINTER = "micromamba-r-current.json";

async function selectedPrefix(root: string) {
  const file = path.join(root, POINTER);
  const info = await existsStat(file);
  if (!info) return;
  if (!info.isFile() || info.size > 1024) throw new Error("R 环境记录无效，未修改该路径。");
  const name: unknown = JSON.parse(await readFile(file, "utf8"));
  if (typeof name !== "string" || !/^r-env-[a-zA-Z0-9]{6}$/.test(name)) throw new Error("R 环境记录无效。");
  return path.join(root, name);
}

export async function inspectMambaR(root: string) {
  const prefix = await selectedPrefix(root);
  return prefix && await isCondaPrefix(prefix) ? prefix : undefined;
}

function installEnvironment(home: string, temp: string, work: string): NodeJS.ProcessEnv {
  const env = cleanEnvironment(process.env);
  for (const key of Object.keys(env)) {
    if (/^(CONDA.*|_CONDA.*|MAMBA.*|HOME|USERPROFILE|HOMEPATH|HOMEDRIVE|XDG_.*|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR)$/i.test(key)) delete env[key];
  }
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    XDG_CACHE_HOME: path.join(home, "cache"), XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"),
    TEMP: temp, TMP: temp, TMPDIR: temp, MAMBA_ROOT_PREFIX: work,
  };
}

async function sha256(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function getMicromamba(root: string, temporary: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  if (!currentAsset) throw new Error("当前平台没有受支持的应用专用 R 安装包。");
  const directory = path.join(root, `micromamba-${VERSION}`);
  await ordinaryDirectory(directory, true);
  const executable = path.join(directory, WINDOWS ? "micromamba.exe" : "micromamba");
  const file = await existsStat(executable);
  if (!file) {
    const downloaded = path.join(temporary, path.basename(executable));
    await downloadPinnedAsset(currentAsset, downloaded, signal);
    if (!WINDOWS) await chmod(downloaded, 0o700);
    signal?.throwIfAborted();
    await rename(downloaded, executable);
  } else if (!file.isFile() || file.size > 100 * 1024 * 1024 || await sha256(executable) !== currentAsset.sha256) {
    throw new Error("已缓存的应用 R 安装程序未通过 SHA-256 校验，未运行该文件。");
  }
  const version = await run(executable, ["--version"], 10_000, env, signal);
  if (version.trim() !== "2.10.0") throw new Error("应用 R 安装程序版本不符。");
  return executable;
}

// Conda-forge's R launchers substitute raw prefixes into shell words. Restrict the
// relocation fix to known package files and make sure no symlink leaves the environment.
async function repairShellPrefix(prefix: string) {
  if (WINDOWS || /^[\w/.-]+$/.test(prefix)) return;
  const inside = await realpath(prefix);
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const assignments = new RegExp(`^([A-Z_]+)=(${escaped}[^\\r\\n]*)$`, "gm");
  for (const relative of ["bin/R", "lib/R/bin/R", "lib/R/bin/Rcmd", "lib/R/etc/ldpaths"]) {
    const logical = path.join(prefix, relative);
    if (!(await existsStat(logical))) continue;
    const file = await realpath(logical);
    if (!file.startsWith(inside + path.sep)) throw new Error("R 启动器路径不在应用环境内。");
    const info = await existsStat(file);
    if (!info?.isFile() || info.size > 100_000) throw new Error("R 启动器格式不受支持。");
    const text = await readFile(file, "utf8");
    // R 4.x also calls the `SED` variable as a word, even after its assignment is quoted.
    const ldPaths = '${R_LD_LIBRARY_PATH=${R_HOME}/lib:' + prefix + '/lib}';
    const updated = text.replace(assignments, (_, key: string, value: string) => `${key}='${value.replaceAll("'", "'\\''")}'`)
      .replace(/(?<!['"])\$\{SED\}(?!['"])/g, '"${SED}"')
      .replace(`: ${ldPaths}`, `: "${ldPaths}"`);
    if (updated !== text) await writeFile(file, updated);
  }
}

export async function prepareMambaR<T>(root: string, verify: (prefix: string) => Promise<T | undefined>, signal?: AbortSignal): Promise<T> {
  await selectedPrefix(root);
  if (!WINDOWS && /["`$\\\r\n]/.test(root)) throw new Error("应用数据路径含 R 安装包不支持的字符。");
  const temporary = await mkdtemp(path.join(root, "r-install-"));
  const prefix = await mkdtemp(path.join(root, "r-env-"));
  let committed = false;
  let cache = temporary;
  try {
    // On Windows libmamba fails to fetch shards with a Unicode cache path,
    // even though it accepts a Unicode destination. Keep only disposable build
    // state in a private OS temp directory. The environment stays in user data.
    if (WINDOWS && /[^\x20-\x7e]/.test(temporary)) {
      const tempRoot = await realpath(os.tmpdir());
      if (/[^\x20-\x7e]/.test(tempRoot)) throw new Error("暂无法在当前 Windows 临时目录下载 R 软件包。请选择英文路径作为科研数据目录后重试。");
      cache = await mkdtemp(path.join(tempRoot, "citrus-r-cache-"));
    }
    const home = path.join(cache, "home");
    const temp = path.join(cache, "temp");
    const work = path.join(cache, "root");
    for (const dir of [home, temp, work]) await ordinaryDirectory(dir, true);
    const env = installEnvironment(home, temp, work);
    const executable = await getMicromamba(root, temporary, env, signal);
    await run(executable, ["--no-rc", "--no-env", "--root-prefix", work, "create", "--prefix", prefix,
      "--yes", "--override-channels", "--channel", "https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge", "--strict-channel-priority",
      "--skip-run-link-scripts", "--no-shortcuts", "--always-copy", "--safety-checks", "enabled", "--extra-safety-checks",
      "r-base>=4.3", "r-ggplot2"], 35 * 60_000, env, signal);
    if (!(await isCondaPrefix(prefix))) throw new Error("R 安装未生成有效环境。");
    await repairShellPrefix(prefix);
    const verified = await verify(prefix);
    signal?.throwIfAborted();
    if (!verified) throw new Error("应用 R 或 ggplot2 未通过验证。");
    const candidate = path.join(temporary, POINTER);
    await writeFile(candidate, JSON.stringify(path.basename(prefix)), { mode: 0o600, flag: "wx" });
    signal?.throwIfAborted();
    await rename(candidate, path.join(root, POINTER));
    committed = true;
    return verified;
  } finally {
    if (!committed) await rm(prefix, { recursive: true, force: true });
    try { if (cache !== temporary) await rm(cache, { recursive: true, force: true }); }
    finally { await rm(temporary, { recursive: true, force: true }); }
  }
}
