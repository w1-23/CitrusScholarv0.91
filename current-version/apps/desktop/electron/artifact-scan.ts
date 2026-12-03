import fs from "node:fs";
import path from "node:path";

const MAX_DEPTH = 16;
const MAX_OUTPUT_ENTRIES = 6_000;
const MAX_WORKSPACE_ENTRIES = 10_000;
export const MAX_EXPLICIT_PATHS = 500;
const PRUNED = new Set([".git", "node_modules", ".venv", "__pycache__"]);

type FingerprintedFile = { file: string; fingerprint: string };

export interface OutputSnapshot {
  files: ReadonlyMap<string, FingerprintedFile>;
  outputsComplete: boolean;
  workspaceComplete: boolean;
}

export function pathKey(file: string): string {
  return process.platform === "win32" ? file.toLowerCase() : file;
}

export function relativeInside(root: string, file: string): string | null {
  const rel = path.relative(root, file);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel;
}

/** Validate every component below a trusted root without following symbolic links. */
export function statUnder(root: string, target: string): fs.BigIntStats | null {
  const rel = relativeInside(root, target);
  if (rel === null) return null;
  try {
    let current = root;
    let stat = fs.lstatSync(current, { bigint: true });
    if (stat.isSymbolicLink()) return null;
    for (const part of rel ? rel.split(path.sep) : []) {
      if (!stat.isDirectory()) return null;
      current = path.join(current, part);
      stat = fs.lstatSync(current, { bigint: true });
      if (stat.isSymbolicLink()) return null;
    }
    return stat;
  } catch {
    return null;
  }
}

export function fingerprint(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function walk(
  root: string,
  files: Map<string, FingerprintedFile>,
  budget: number,
  skip: (name: string, depth: number) => boolean,
): boolean {
  let complete = true;
  function visit(dir: string, depth: number): void {
    if (depth > MAX_DEPTH || budget <= 0) {
      complete = false;
      return;
    }
    try {
      if (!fs.lstatSync(dir).isDirectory()) return;
      const entries = fs.opendirSync(dir);
      try {
        for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
          if (budget-- <= 0) {
            complete = false;
            return;
          }
          if (skip(entry.name, depth)) continue;
          const child = path.join(dir, entry.name);
          try {
            // Do not trust d_type alone. Some filesystems do not expose it.
            const stat = fs.lstatSync(child, { bigint: true });
            if (stat.isDirectory()) visit(child, depth + 1);
            else if (stat.isFile()) files.set(pathKey(child), { file: child, fingerprint: fingerprint(stat) });
          } catch {
            complete = false;
          }
        }
      } finally {
        entries.closeSync();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
    }
  }
  visit(root, 0);
  return complete;
}

export function scanSession(root: string, includeWorkspace: boolean): OutputSnapshot {
  const files = new Map<string, FingerprintedFile>();
  const outputsComplete = walk(path.join(root, "outputs"), files, MAX_OUTPUT_ENTRIES, () => false);
  const workspaceComplete = includeWorkspace && walk(root, files, MAX_WORKSPACE_ENTRIES,
    (name, depth) => PRUNED.has(name) || (depth === 0 && name === "outputs"));
  return { files, outputsComplete, workspaceComplete };
}

export function beforeState(snapshot: OutputSnapshot, root: string, file: string): string | null | undefined {
  const existing = snapshot.files.get(pathKey(file));
  if (existing) return existing.fingerprint;
  const underOutputs = relativeInside(path.join(root, "outputs"), file);
  const rel = underOutputs ?? relativeInside(root, file);
  if (!rel || rel.split(path.sep).length > MAX_DEPTH + 1) return undefined;
  if (underOutputs !== null) return snapshot.outputsComplete ? null : undefined;
  if (rel.split(path.sep).some((part) => PRUNED.has(part))) return undefined;
  return snapshot.workspaceComplete ? null : undefined;
}
