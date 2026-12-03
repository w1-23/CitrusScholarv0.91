import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { dialog, shell, type BrowserWindow } from "electron";
import { thumbnailImage, THUMBNAIL_SOURCE_BYTES } from "./file-thumbnail.js";
import { stageAttachment } from "./attachment-snapshot.js";
import { beforeState, fingerprint, MAX_EXPLICIT_PATHS, pathKey, relativeInside, scanSession, statUnder, type OutputSnapshot } from "./artifact-scan.js";
import type { Paths } from "./config.js";
import { delimitedPreview, isDelimited, isWorkbook, MAX_WORKBOOK_BYTES, workbookPreview, type TablePreview } from "./sheet-preview.js";

export type { OutputSnapshot } from "./artifact-scan.js";
const require = createRequire(import.meta.url);
const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".bmp": "image/bmp", ".avif": "image/avif", ".ico": "image/x-icon" };
const TEXT_EXTENSIONS = new Set([".md", ".txt", ".json", ".jsonl", ".py", ".r", ".yml", ".yaml", ".log", ".html", ".xml", ".tex", ".sql", ".sh", ".toml", ".js", ".ts", ".css", ".bib"]);

export interface LibraryFile {
  id: string;
  kind: "attachment" | "artifact";
  name: string;
  path: string;
  bytes: number;
  added_at: number;
  sha256: string;
}

export type FilePreview = {
  name: string;
  ext: string;
  bytes: number;
} & ({ kind: "image" | "pdf"; mime: string; dataUrl: string }
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "binary" | "too-large" }
  | TablePreview);

function openRead(file: string): number {
  return fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
}

function hashFile(file: string, expected?: string): string {
  const fd = openRead(file);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || (expected !== undefined && expected !== fingerprint(stat))) throw new Error("文件已被更改");
    const digest = crypto.createHash("sha256");
    const chunk = Buffer.allocUnsafe(256 * 1024);
    let remaining = stat.size;
    while (remaining > 0n) {
      const count = fs.readSync(fd, chunk, 0, Math.min(chunk.length, Number(remaining)), null);
      if (count === 0) break;
      digest.update(chunk.subarray(0, count));
      remaining -= BigInt(count);
    }
    if (remaining !== 0n || fingerprint(stat) !== fingerprint(fs.fstatSync(fd, { bigint: true }))) throw new Error("文件已被更改");
    return digest.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

/** SQLite stores metadata. Generated files stay where the agent wrote them. */
export class Library {
  private db: any = null;
  private revision = 0;

  constructor(private readonly paths: Paths, private readonly onRevision?: (revision: number) => void) {}

  /** Emit only after a committed change to the visible catalogue. */
  private notifyRevision(): void {
    const revision = ++this.revision;
    // A window may be shutting down. Notification failure must not undo a committed change.
    try { this.onRevision?.(revision); } catch { /* the next open/manual refresh still reads the index */ }
  }

  private hidden(id: string): boolean {
    return this.query<{ id: string }>("SELECT id FROM library_hidden WHERE id=?", [id]).length !== 0;
  }

  private get file(): string {
    return path.join(this.paths.data, "library.sqlite3");
  }

  async init(): Promise<void> {
    const initSqlJs = require("sql.js");
    const wasm = path.join(path.dirname(require.resolve("sql.js")), "sql-wasm.wasm");
    const SQL = await initSqlJs({ locateFile: () => wasm });
    this.db = fs.existsSync(this.file) ? new SQL.Database(fs.readFileSync(this.file)) : new SQL.Database();
    this.db.run(`CREATE TABLE IF NOT EXISTS files(
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL,
      bytes INTEGER NOT NULL, added_at INTEGER NOT NULL, sha256 TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS files_path ON files(path, kind);
      CREATE TABLE IF NOT EXISTS artifact_state(path TEXT PRIMARY KEY, fingerprint TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_hidden(id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS library_snapshots(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)`);
    this.persist();
  }

  private persist(): void {
    const temporary = `${this.file}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, Buffer.from(this.db.export()), { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  private query<T>(sql: string, bindings: string[] = []): T[] {
    const statement = this.db.prepare(sql);
    try {
      statement.bind(bindings);
      const rows: T[] = [];
      while (statement.step()) rows.push(statement.getAsObject() as T);
      return rows;
    } finally {
      statement.free();
    }
  }

  private byId(id: string): LibraryFile | undefined {
    return this.query<LibraryFile>("SELECT * FROM files WHERE id=?", [id])[0];
  }

  private ownedStat(file: string): fs.BigIntStats | null {
    const library = path.resolve(this.paths.library);
    const workspace = path.resolve(this.paths.workspace);
    if (relativeInside(library, file) !== null) return statUnder(library, file);
    if (relativeInside(workspace, file) !== null) return statUnder(workspace, file);
    // Older versions could index a user-selected external file. Keep those usable.
    try {
      return fs.lstatSync(file, { bigint: true });
    } catch {
      return null;
    }
  }

  private checkedStat(row: LibraryFile): fs.BigIntStats | undefined {
    const stat = this.ownedStat(row.path);
    if (!stat?.isFile()) return undefined;
    const snapshot = this.query<{ fingerprint: string }>("SELECT fingerprint FROM library_snapshots WHERE id=?", [row.id])[0];
    return !snapshot || snapshot.fingerprint === fingerprint(stat) ? stat : undefined;
  }

  private requireFile(id: string): { row: LibraryFile; stat: fs.BigIntStats } {
    const row = this.byId(id);
    if (!row) throw new Error("文件不存在");
    const stat = this.checkedStat(row);
    if (!stat) throw new Error("文件已被移动或删除，或附件副本已更改");
    return { row, stat };
  }

  private pathId(file: string, kind: LibraryFile["kind"]): string {
    return crypto.createHash("sha256").update(`${kind}\0${pathKey(file)}`).digest("hex").slice(0, 24);
  }

  private byPath(file: string, kind: LibraryFile["kind"]): LibraryFile | undefined {
    return this.byId(this.pathId(file, kind)) ?? this.query<LibraryFile>("SELECT * FROM files WHERE path=? AND kind=?", [file, kind])[0];
  }

  private upsert(file: string, kind: LibraryFile["kind"], bytes: number, sha: string, existing?: LibraryFile): LibraryFile {
    const record: LibraryFile = {
      id: existing?.id ?? this.pathId(file, kind),
      kind, name: path.basename(file), path: file, bytes, added_at: Date.now(), sha256: sha,
    };
    this.db.run("INSERT OR REPLACE INTO files(id,kind,name,path,bytes,added_at,sha256) VALUES(?,?,?,?,?,?,?)", [
      record.id, record.kind, record.name, record.path, record.bytes, record.added_at, record.sha256,
    ]);
    return record;
  }

  add(sourcePath: string, kind: LibraryFile["kind"], copy = kind === "attachment"): LibraryFile {
    // The native file picker may deliberately select an alias to a local file.
    const source = fs.realpathSync(sourcePath);
    const stat = fs.lstatSync(source, { bigint: true });
    if (!stat.isFile()) throw new Error("只能添加文件");
    const sha = hashFile(source, fingerprint(stat));
    let target = source;
    let madeCopy = false;
    if (copy) {
      const targetDir = kind === "attachment" ? this.paths.attachments : this.paths.artifacts;
      const name = path.basename(sourcePath);
      const ext = path.extname(name);
      for (let n = 0; ; n++) {
        target = path.resolve(targetDir, n ? `${path.basename(name, ext)}-${n}${ext}` : name);
        try {
          fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
          madeCopy = true;
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const saved = this.ownedStat(target);
          if (saved?.isFile() && hashFile(target, fingerprint(saved)) === sha) break;
        }
      }
    }
    const existing = this.byPath(target, kind);
    const wasHidden = existing && this.hidden(existing.id);
    if (wasHidden) this.db.run("DELETE FROM library_hidden WHERE id=?", [existing.id]);
    const record = existing?.sha256 === sha ? existing : this.upsert(target, kind, Number(stat.size), sha, existing);
    if (record !== existing || wasHidden || madeCopy) {
      this.persist();
      this.notifyRevision();
    }
    return record;
  }

  /** Resolved file metadata, including entries hidden from the library view. */
  get(id: string): LibraryFile | undefined {
    const row = this.byId(id);
    return row && this.checkedStat(row) ? row : undefined;
  }

  /** Older history only recorded its generated relative input names. Match intact copies without migration. */
  legacyAttachment(relative: string, cwd: string): LibraryFile | undefined {
    const match = /^inputs\/([a-f0-9]{24})-([^/\\]{1,240})$/.exec(relative);
    if (!match) return;
    const row = this.get(match[1]);
    if (!row || row.name !== match[2] || row.bytes > 32_000_000) return;
    try {
      const root = this.sessionRoot(cwd);
      const target = path.join(root, relative);
      const stat = statUnder(root, target);
      if (stat?.isFile() && Number(stat.size) === row.bytes && hashFile(target, fingerprint(stat)) === row.sha256) return row;
    } catch { /* Missing or edited legacy copies have no verified match. */ }
  }

  /** Stage an independent copy and keep its stable reference out of normal library results. */
  snapshotAttachment(sourceId: string, cwd: string): LibraryFile {
    const { row, stat } = this.requireFile(sourceId);
    const root = this.sessionRoot(cwd);
    const { target, sha, stat: copied } = stageAttachment(root, row.path, row.name, stat, openRead, hashFile);
    const id = this.pathId(target, row.kind);
    const existing = this.byId(id);
    if (existing && this.checkedStat(existing) && existing.sha256 === sha) return existing;
    const record: LibraryFile = { id, kind: row.kind, name: row.name, path: target, bytes: Number(copied.size), added_at: Date.now(), sha256: sha };
    this.db.run("INSERT OR REPLACE INTO files(id,kind,name,path,bytes,added_at,sha256) VALUES(?,?,?,?,?,?,?)", [
      record.id, record.kind, record.name, record.path, record.bytes, record.added_at, record.sha256,
    ]);
    this.db.run("INSERT OR IGNORE INTO library_hidden(id) VALUES(?)", [id]);
    this.db.run("INSERT OR REPLACE INTO library_snapshots(id,fingerprint) VALUES(?,?)", [id, fingerprint(copied)]);
    this.persist();
    return record;
  }

  list(): LibraryFile[] {
    return this.query<LibraryFile>("SELECT files.* FROM files LEFT JOIN library_hidden USING (id) WHERE library_hidden.id IS NULL ORDER BY added_at DESC, name, files.id")
      .filter((row) => this.ownedStat(row.path)?.isFile());
  }

  remove(id: string, deleteFile = false): void {
    const row = this.byId(id);
    if (!row) return;
    // Removing a library entry must not break previous turn cards or erase generated files.
    const wasHidden = this.hidden(id);
    if (deleteFile && row.kind === "attachment" && relativeInside(path.resolve(this.paths.attachments), row.path)
      && this.ownedStat(row.path)?.isFile()) {
      fs.rmSync(row.path, { force: true });
      this.db.run("DELETE FROM files WHERE id=?", [id]);
      this.db.run("DELETE FROM library_hidden WHERE id=?", [id]);
    } else {
      if (wasHidden) return;
      this.db.run("INSERT OR IGNORE INTO library_hidden(id) VALUES(?)", [id]);
    }
    this.persist();
    if (!wasHidden) this.notifyRevision();
  }

  snapshotOutputs(sessionCwd: string): OutputSnapshot {
    const root = this.sessionRoot(sessionCwd);
    return scanSession(root, true);
  }

  private sessionRoot(sessionCwd: string): string {
    const workspace = path.resolve(this.paths.workspace);
    const root = path.resolve(sessionCwd);
    if (!relativeInside(workspace, root) || !statUnder(workspace, root)?.isDirectory()) throw new Error("会话目录不存在");
    return root;
  }

  /** Index new/changed outputs in place. Explicit tool paths must stay inside the session. */
  syncOutputs(sessionCwd: string, before?: OutputSnapshot, explicitPaths: readonly string[] = []): LibraryFile[] {
    const root = this.sessionRoot(sessionCwd);
    const candidates = new Map(Array.from(scanSession(root, false).files, ([key, value]) => [key, value.file]));
    for (const file of explicitPaths.slice(0, MAX_EXPLICIT_PATHS)) {
      if (!before || typeof file !== "string" || !file.trim() || file.includes("\0")) continue;
      const target = path.resolve(root, file);
      if (relativeInside(root, target) && relativeInside(path.join(root, "inputs"), target) === null
        && !candidates.has(pathKey(target))) candidates.set(pathKey(target), target);
    }
    const added: LibraryFile[] = [];
    let dirty = false;
    let changed = false;
    for (const file of candidates.values()) {
      const stat = statUnder(root, file);
      if (!stat?.isFile()) continue;
      const signature = fingerprint(stat);
      const previous = before && beforeState(before, root, file);
      // An incomplete baseline cannot prove this path changed during the turn.
      if (before && (previous === undefined || previous === signature)) continue;
      const known = this.query<{ fingerprint: string }>("SELECT fingerprint FROM artifact_state WHERE path=?", [pathKey(file)])[0];
      if (!before && known?.fingerprint === signature) continue;
      const existing = this.byPath(file, "artifact");
      if (known?.fingerprint === signature) {
        if (existing) added.push(existing);
        continue;
      }
      let sha: string;
      try {
        sha = hashFile(file, signature);
      } catch {
        continue; // may have moved or still be writing while the turn ends
      }
      this.db.run("INSERT OR REPLACE INTO artifact_state(path,fingerprint) VALUES(?,?)", [pathKey(file), signature]);
      dirty = true;
      if (!before && existing?.sha256 === sha) continue;
      if (existing) this.db.run("DELETE FROM library_hidden WHERE id=?", [existing.id]);
      added.push(this.upsert(file, "artifact", Number(stat.size), sha, existing));
      changed = true;
    }
    if (dirty) this.persist();
    if (changed) this.notifyRevision();
    return added.sort((a, b) => a.path.localeCompare(b.path));
  }

  preview(id: string, thumbnail = false): FilePreview {
    const { row, stat } = this.requireFile(id);
    const ext = path.extname(row.name).toLowerCase();
    const common = { name: row.name, ext, bytes: Number(stat.size) };
    const image = IMAGE_TYPES[ext];
    const mime = image ?? (ext === ".pdf" ? "application/pdf" : undefined);
    const workbook = isWorkbook(ext);
    const delimited = isDelimited(ext);
    const text = TEXT_EXTENSIONS.has(ext);
    if (thumbnail ? !image : !mime && !text && !workbook && !delimited) return { ...common, kind: "binary" };
    const limit = thumbnail ? THUMBNAIL_SOURCE_BYTES : image ? 12_000_000 : mime ? 25_000_000 : workbook ? MAX_WORKBOOK_BYTES : 400_000;
    if ((mime || workbook) && stat.size > limit) return { ...common, kind: "too-large" };
    const fd = openRead(row.path);
    try {
      if (fingerprint(stat) !== fingerprint(fs.fstatSync(fd, { bigint: true }))) throw new Error("文件已被更改，请重试");
      const buffer = Buffer.alloc(Math.min(common.bytes, limit));
      let offset = 0;
      while (offset < buffer.length) {
        const bytes = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
        if (!bytes) break;
        offset += bytes;
      }
      if (offset !== buffer.length || fingerprint(stat) !== fingerprint(fs.fstatSync(fd, { bigint: true }))) throw new Error("文件已被更改，请重试");
      if (thumbnail && image) {
        const thumbnail = thumbnailImage(buffer, image);
        return thumbnail ? { ...common, kind: "image", ...thumbnail } : { ...common, kind: "binary" };
      }
      if (mime) return { ...common, kind: image ? "image" : "pdf", mime, dataUrl: `data:${mime};base64,${buffer.toString("base64")}` };
      if (workbook) return { ...common, ...workbookPreview(buffer, ext) };
      if (delimited) return { ...common, ...delimitedPreview(buffer, ext, stat.size > limit) };
      return { ...common, kind: "text", text: buffer.toString("utf8"), truncated: stat.size > limit };
    } finally {
      fs.closeSync(fd);
    }
  }

  async saveAs(id: string, parent?: BrowserWindow): Promise<{ saved: boolean; path?: string }> {
    const { row } = this.requireFile(id);
    const ext = path.extname(row.name).slice(1);
    const options = { defaultPath: row.name, filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined };
    const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return { saved: false };
    const checked = this.requireFile(id);
    if (pathKey(path.resolve(picked.filePath)) !== pathKey(path.resolve(checked.row.path))) {
      await fs.promises.copyFile(checked.row.path, picked.filePath);
    }
    return { saved: true, path: picked.filePath };
  }

  async open(id: string): Promise<void> {
    const { row } = this.requireFile(id);
    const error = await shell.openPath(row.path);
    if (error) throw new Error(error);
  }

  reveal(id: string): void {
    const { row } = this.requireFile(id);
    shell.showItemInFolder(row.path);
  }
}
