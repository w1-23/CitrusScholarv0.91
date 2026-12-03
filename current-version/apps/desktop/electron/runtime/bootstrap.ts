import { mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { downloadPinnedAsset } from "./assets.js";
import { GNU_LIBC, WINDOWS, cleanEnvironment, firstExecutable, ordinaryDirectory, run } from "./process.js";

// SHA-256 values published in the official Astral GitHub release asset metadata.
const RELEASE = "20261124";
const VERSION = "3.11.18";
const MAPPINGS: Record<string, [string, string, number]> = {
  "linux-x64": ["x86_64-unknown-linux-gnu", "ef0764e884b5e123692281b91bf388f8ebfd0afb41d6a212bb4f2779e51abf0e", 788324768],
  "linux-arm64": ["aarch64-unknown-linux-gnu", "27ebaf6273019745f29dbaaa318d9e3686cc89dbfe6405c15b4667db40847819", 788324141],
  "darwin-x64": ["x86_64-apple-darwin", "0ed706ae7467b9e6e3df827c2fb4043d6022aa8fa9f5cd9fb4b436ef4eb06ecf", 788324656],
  "darwin-arm64": ["aarch64-apple-darwin", "89ce773f5eb6f072ceea3a30d86258ecd5d02ea0f8e87fda0b940b9067aebf81", 788324129],
  "win32-x64": ["x86_64-pc-windows-msvc", "3e4a35e3c238e5090d36bf95c041d9052bc82d6e298cb912ba7f70f6c66cf81a", 788324736],
};

export function bootstrapAsset(platform: string, arch: string, libcGnu: boolean) {
  if (platform === "linux" && !libcGnu) return;
  const mapping = MAPPINGS[`${platform}-${arch}`];
  if (!mapping) return;
  const [target, sha256, assetId] = mapping;
  return { sha256, assetUrl: `https://api.github.com/repos/astral-sh/python-build-standalone/releases/assets/${assetId}`, url: `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE}/cpython-${VERSION}%2B${RELEASE}-${target}-install_only.tar.gz` };
}

const asset = bootstrapAsset(process.platform, process.arch, GNU_LIBC);

async function tarExecutable(): Promise<string | undefined> {
  return firstExecutable(WINDOWS && process.env.SystemRoot && path.isAbsolute(process.env.SystemRoot)
    ? [path.join(process.env.SystemRoot, "System32", "tar.exe")] : WINDOWS ? [] : ["/usr/bin/tar", "/bin/tar"]);
}

export async function canBootstrapPython(): Promise<boolean> { return !!asset && !!(await tarExecutable()); }

export async function bootstrapPython(root: string, signal?: AbortSignal): Promise<string> {
  const tar = await tarExecutable();
  if (!asset || !tar) throw new Error("此系统不支持自动准备 Python，请先安装支持 venv 的 Python 3.11–3.14。");
  const destination = path.join(root, `cpython-${VERSION}-${process.platform}-${process.arch}`);
  const pythonAt = (base: string) => path.join(base, WINDOWS ? "python.exe" : "bin/python3");
  const validate = (python: string) => run(python, ["-I", "-B", "-c", `import ensurepip, sys, venv; assert sys.version.split()[0] == '${VERSION}'`], 10_000, cleanEnvironment(process.env), signal);
  if (await ordinaryDirectory(destination)) {
    const python = pythonAt(destination);
    await validate(python);
    return python;
  }
  const temporary = await mkdtemp(path.join(root, "python-download-"));
  try {
    const archive = path.join(temporary, "python.tar.gz");
    await downloadPinnedAsset(asset, archive, signal);
    const env = cleanEnvironment(process.env);
    delete env.TAR_OPTIONS;
    delete env.GZIP;
    await run(tar, ["-xf", archive, "-C", temporary, ...(WINDOWS ? [] : ["--no-same-owner"])], 120_000, env, signal);
    const extracted = path.join(temporary, "python");
    if (!(await ordinaryDirectory(extracted))) throw new Error("Python 安装包结构无效。");
    await validate(pythonAt(extracted));
    signal?.throwIfAborted();
    await rename(extracted, destination);
    return pythonAt(destination);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
