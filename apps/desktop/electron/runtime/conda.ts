import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanEnvironment, executableFile, existsStat, fromPath, ordinaryDirectory, prependPath, run, WINDOWS } from "./process.js";
import { condaBinDirs, PYTHON_PACKAGES } from "./probes.js";

const PATHS = WINDOWS ? ["Scripts/conda.exe", "condabin/conda.exe", "conda.exe"] : ["bin/conda", "condabin/conda", "conda"];
const inRoot = (root: string) => PATHS.map((file) => path.join(root, file));
const names = ["miniforge3", "mambaforge", "miniconda3", "anaconda3", "Miniforge3", "Miniconda3", "Anaconda3"];

function candidates(selected?: string): string[] {
  if (selected) {
    if (!path.isAbsolute(selected)) return [];
    return [...inRoot(selected), selected,
      ...(WINDOWS && /[\\/]condabin[\\/]conda\.bat$/i.test(selected) ? inRoot(path.dirname(path.dirname(selected))) : [])];
  }
  const env = process.env;
  const homes = [os.homedir(), env.LOCALAPPDATA, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"), env.ProgramData, env.ProgramFiles, "/opt", "/usr/local"];
  return [env.CONDA_EXE, env._CONDA_EXE,
    ...fromPath(["conda"]).flatMap((exe) => [exe, ...(path.basename(path.dirname(exe)).toLowerCase() === "condabin" ? inRoot(path.dirname(path.dirname(exe))) : [])]),
    ...homes.filter((root): root is string => !!root && path.isAbsolute(root)).flatMap((root) => names.flatMap((name) => inRoot(path.join(root, name)))),
  ].filter((file): file is string => !!file && path.isAbsolute(file));
}

function condaEnvironment(executable: string): NodeJS.ProcessEnv {
  const env = cleanEnvironment(process.env);
  if (!WINDOWS) return env;
  const dir = path.dirname(executable);
  const root = /^(scripts|condabin|bin)$/i.test(path.basename(dir)) ? path.dirname(dir) : dir;
  return prependPath(condaBinDirs(root), env);
}

export async function detectConda(selected?: string): Promise<string | undefined> {
  for (const candidate of new Set(candidates(selected).map((file) => path.normalize(file)))) {
    if ((WINDOWS && path.extname(candidate).toLowerCase() !== ".exe") || !(await executableFile(candidate))) continue;
    try {
      const info = JSON.parse(await run(candidate, ["info", "--json"], 10_000, condaEnvironment(candidate)));
      if (typeof info?.conda_version === "string" && info.conda_version && typeof info.root_prefix === "string" && path.isAbsolute(info.root_prefix)) return candidate;
    } catch { /* Continue to the next candidate. */ }
  }
}

export async function isCondaPrefix(prefix: string): Promise<boolean> {
  if (!(await ordinaryDirectory(prefix))) return false;
  const metadata = path.join(prefix, "conda-meta");
  return (await ordinaryDirectory(metadata)) && (await existsStat(path.join(metadata, "history")))?.isFile() === true;
}

const equivalents: Record<string, string> = { matplotlib: "matplotlib-base", duckdb: "python-duckdb", pillow: "pillow", pymupdf: "pymupdf" };
const condaPython = ["python=3.11", ...PYTHON_PACKAGES.map((spec) => {
  const [name, version] = spec.split("==");
  const channelName = equivalents[name.toLowerCase()] ?? name.toLowerCase();
  return version ? `${channelName}==${version}` : channelName;
})];

export async function installConda(prefix: string, executable: string, language: "python" | "r", signal?: AbortSignal) {
  const initialized = await isCondaPrefix(prefix);
  if (!initialized && (await ordinaryDirectory(prefix)) && (await readdir(prefix)).length) {
    throw new Error("目标目录已存在，但不是已验证的应用 Conda 环境。未修改该目录。");
  }
  const cache = path.join(path.dirname(prefix), "conda-pkgs");
  await ordinaryDirectory(cache, true);
  const env = condaEnvironment(executable);
  for (const key of Object.keys(env)) if (/^(CONDA_|CONDARC$)/i.test(key)) delete env[key];
  Object.assign(env, {
    CONDA_PKGS_DIRS: cache, CONDA_ENVS_PATH: path.dirname(prefix), CONDA_AUTO_UPDATE_CONDA: "false",
    CONDA_REGISTER_ENVS: "false", CONDA_SSL_VERIFY: "true", CONDA_SAFETY_CHECKS: "enabled",
    CONDA_SOLVER: "classic", CONDA_NO_PLUGINS: "true", CONDARC: os.devNull,
  });
  await run(executable, [initialized ? "install" : "create", "--yes", "--prefix", prefix,
    "--override-channels", "--channel", "https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge", "--strict-channel-priority",
    ...(!initialized ? ["--no-default-packages"] : language === "python" ? ["--force-reinstall"] : []),
    ...(language === "python" ? condaPython : ["r-base>=4.3", "r-ggplot2"]),
  ], 45 * 60_000, env, signal);
}
