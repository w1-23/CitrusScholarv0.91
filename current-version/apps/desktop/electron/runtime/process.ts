import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, stat } from "node:fs/promises";
import path from "node:path";

export const WINDOWS = process.platform === "win32";
export const GNU_LIBC = process.platform !== "linux" || Boolean((process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime);

export async function run(executable: string, args: string[], timeoutMs: number, env = process.env, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, shell: false, windowsHide: true, detached: !WINDOWS, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let interrupted: Error | undefined;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-262_144); });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
    function stop(reason: Error) {
      if (interrupted) return;
      interrupted = reason;
      try {
        if (!WINDOWS && child.pid) process.kill(-child.pid, "SIGKILL");
        else if (WINDOWS && child.pid && process.env.SystemRoot && path.isAbsolute(process.env.SystemRoot)) {
          const killer = spawn(path.join(process.env.SystemRoot, "System32/taskkill.exe"), ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" });
          killer.once("error", () => child.kill("SIGKILL"));
          killer.once("close", (code) => { if (code && child.exitCode === null) child.kill("SIGKILL"); });
        } else child.kill("SIGKILL");
      } catch { /* It may already have exited. */ }
    }
    const abort = () => stop(new Error("已取消科研环境准备。"));
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => stop(new Error(`${path.basename(executable)} 执行超时`)), timeoutMs);
    const cleanup = () => { clearTimeout(timeout); signal?.removeEventListener("abort", abort); };
    child.once("error", (error) => { cleanup(); reject(interrupted ?? error); });
    child.once("close", (code, exitSignal) => {
      cleanup();
      if (interrupted) reject(interrupted);
      else if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || stdout.trim().slice(-1500) || `${path.basename(executable)} 退出 (${exitSignal ?? code})`));
    });
  });
}

export async function executableFile(candidate: string): Promise<boolean> {
  try { await access(candidate, constants.X_OK); return (await stat(candidate)).isFile(); }
  catch { return false; }
}

export function fromPath(names: string[], env = process.env): string[] {
  const value = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  return value.split(path.delimiter).filter((dir) => path.isAbsolute(dir)).flatMap((dir) =>
    names.map((name) => path.join(dir, WINDOWS ? `${name}.exe` : name)));
}

export async function firstExecutable(candidates: string[]): Promise<string | undefined> {
  for (const candidate of new Set(candidates)) if (await executableFile(candidate)) return candidate;
}

export function cleanEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...env };
  for (const key of Object.keys(result)) {
    if (/^(PYTHON(?:HOME|PATH|USERBASE|STARTUP)|R_(?:HOME|LIBS|LIBS_USER|LIBS_SITE)|CITRUS_(?:PYTHON|R|RSCRIPT|RUNTIME_PREFIX))$/i.test(key)) delete result[key];
  }
  return { ...result, PYTHONNOUSERSITE: "1" };
}

export function prependPath(dirs: string[], env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const value = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  const output = { ...env };
  for (const key of Object.keys(output)) if (key.toUpperCase() === "PATH") delete output[key];
  const seen = new Set<string>();
  const all = [...dirs, ...value.split(path.delimiter)].filter((dir) => {
    if (!dir) return false;
    const key = path.normalize(WINDOWS ? dir.toLowerCase() : dir);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...output, PATH: all.join(path.delimiter) };
}

export async function existsStat(file: string) {
  try { return await lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function ordinaryDirectory(dir: string, create = false): Promise<boolean> {
  const metadata = await existsStat(dir);
  if (metadata) {
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("运行时路径不是普通目录，未修改该路径。");
    return true;
  }
  if (!create) return false;
  await mkdir(dir, { mode: 0o700 });
  return true;
}
