// Run after tsc with Node >= 22.15. CITRUS_TEST_ELECTRON_DIST can override dist-electron.
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const electronStub = `data:text/javascript,${encodeURIComponent(`
  export const dialog = { showSaveDialog: async () => globalThis.citrusTestPicker };
  export const nativeImage = { createFromBuffer: (data) => globalThis.citrusTestImage?.(data) };
  export const shell = {
    openPath: async (file) => { globalThis.citrusOpened = file; return ""; },
    showItemInFolder: (file) => { globalThis.citrusRevealed = file; },
  };
`)}`;
registerHooks({
  resolve(specifier, context, next) {
    return specifier === "electron" ? { url: electronStub, shortCircuit: true } : next(specifier, context);
  },
});
const defaultDist = fileURLToPath(new URL("../dist-electron/", import.meta.url));
const { Library } = await import(pathToFileURL(path.join(process.env.CITRUS_TEST_ELECTRON_DIST || defaultDist, "library.js")));

const write = (name, contents) => { fs.mkdirSync(path.dirname(name), { recursive: true }); fs.writeFileSync(name, contents); };

test("indexes per-turn nested artifacts in place and retains existing library data", async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "citrus-library-"));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const paths = { data, workspace: path.join(data, "workspace"), library: path.join(data, "library"), attachments: path.join(data, "library", "attachments"), artifacts: path.join(data, "library", "artifacts") };
  for (const folder of [paths.attachments, paths.artifacts]) fs.mkdirSync(folder, { recursive: true });
  const session = path.join(paths.workspace, "session-1");
  const output = path.join(session, "outputs");
  const fig = path.join(output, "fig1", "chart.svg");
  const otherFig = path.join(output, "fig2", "chart.svg");
  const report = path.join(session, "scratch", "report.txt");
  const prior = path.join(output, "older.pdf");
  const unchanged = path.join(session, "scratch", "unchanged.txt");
  const exportPath = path.join(data, "export.svg");
  const outside = path.join(paths.workspace, "outside.txt");
  const deep = path.join(output, ...Array(19).fill("dir"), "hidden.txt");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30" />';
  write(prior, "%PDF-1.4\n");
  write(report, "draft");
  write(unchanged, "keep");
  write(outside, "private");
  // Seed a pre-migration index. The existing attachment ID must stay addressable.
  const attach = path.join(paths.attachments, "legacy.txt");
  write(attach, "legacy");
  const { default: initSqlJs } = await import("sql.js");
  const SQL = await initSqlJs();
  const legacy = new SQL.Database();
  legacy.run("CREATE TABLE files(id TEXT PRIMARY KEY, kind TEXT, name TEXT, path TEXT, bytes INTEGER, added_at INTEGER, sha256 TEXT)");
  legacy.run("INSERT INTO files VALUES ('legacy-id','attachment','legacy.txt',?,6,1,'legacy-sha')", [attach]);
  fs.writeFileSync(path.join(data, "library.sqlite3"), legacy.export());
  legacy.close();
  const library = new Library(paths);
  await library.init();
  assert.equal(library.preview("legacy-id").text, "legacy");
  const snapshot = library.snapshotOutputs(session);
  write(fig, svg);
  write(otherFig, svg);
  write(report, "final report");
  write(deep, "depth limit");
  if (process.platform !== "win32") {
    fs.symlinkSync(outside, path.join(output, "linked.txt"));
    fs.symlinkSync(paths.workspace, path.join(output, "linked-dir"));
  }
  const files = library.syncOutputs(session, snapshot, [report, unchanged, outside, "../outside.txt", "outputs/linked.txt", deep]);
  assert.deepEqual(new Set(files.map((file) => file.path)), new Set([fig, otherFig, report]));
  assert.equal(new Set(files.map((file) => file.id)).size, 3);
  assert.deepEqual(fs.readdirSync(paths.artifacts), []);
  assert.equal(library.preview(files.find((file) => file.path === report).id).text, "final report");
  const figureId = files.find((file) => file.path === fig).id;
  const preview = library.preview(figureId);
  assert.equal(preview.kind, "image");
  assert.equal(preview.mime, "image/svg+xml");
  assert.equal(Buffer.from(preview.dataUrl.split(",")[1], "base64").toString(), svg);
  globalThis.citrusTestPicker = { canceled: true };
  assert.deepEqual(await library.saveAs(figureId), { saved: false });
  globalThis.citrusTestPicker = { filePath: exportPath };
  assert.deepEqual(await library.saveAs(figureId), { saved: true, path: exportPath });
  assert.equal(fs.readFileSync(exportPath, "utf8"), svg);
  await library.open(figureId);
  library.reveal(figureId);
  assert.equal(globalThis.citrusOpened, fig);
  assert.equal(globalThis.citrusRevealed, fig);
  const [legacyOutput] = library.syncOutputs(session);
  assert.equal(legacyOutput.path, prior);
  assert.equal(library.preview(legacyOutput.id).kind, "pdf");
  const beforeEdit = library.snapshotOutputs(session);
  write(fig, svg.replace("40 30", "80 60"));
  assert.equal(library.syncOutputs(session, beforeEdit)[0].id, figureId);
  library.remove(figureId, true);
  assert.ok(fs.existsSync(fig));
  const reopened = new Library(paths);
  await reopened.init();
  assert.deepEqual(reopened.syncOutputs(session), []);
  assert.ok(!reopened.list().some((file) => file.id === figureId));
  assert.equal(reopened.preview(figureId).kind, "image");
  assert.ok(reopened.list().some((file) => file.id === "legacy-id"));
  assert.throws(() => reopened.snapshotOutputs(paths.workspace), /会话目录不存在/);
  assert.throws(() => reopened.syncOutputs(data), /会话目录不存在/);
  if (process.platform !== "win32") {
    const otherId = files.find((file) => file.path === otherFig).id;
    fs.unlinkSync(otherFig);
    fs.symlinkSync(outside, otherFig);
    assert.throws(() => reopened.preview(otherId), /移动或删除/);
    const aliasedSession = path.join(paths.workspace, "aliased-session");
    fs.symlinkSync(session, aliasedSession);
    assert.throws(() => reopened.snapshotOutputs(aliasedSession), /会话目录不存在/);
    const linkedOutputs = path.join(paths.workspace, "linked-outputs-session");
    fs.mkdirSync(linkedOutputs);
    fs.symlinkSync(output, path.join(linkedOutputs, "outputs"));
    assert.deepEqual(reopened.syncOutputs(linkedOutputs), []);
  }
});

async function previewFixture(t, onRevision) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "citrus-preview-"));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const paths = { data, workspace: path.join(data, "workspace"), library: path.join(data, "library"), attachments: path.join(data, "library", "attachments"), artifacts: path.join(data, "library", "artifacts") };
  const cwd = path.join(paths.workspace, "session-1");
  for (const dir of [paths.attachments, paths.artifacts, cwd]) fs.mkdirSync(dir, { recursive: true });
  const library = new Library(paths, onRevision);
  await library.init();
  const add = (name, contents) => {
    const source = path.join(data, name);
    write(source, contents);
    return library.add(source, "attachment");
  };
  return { library, add, cwd, paths };
}

test("publishes persisted catalogue revisions without notifying on hidden snapshots or no-op scans", async (t) => {
  const revisions = [];
  const { library, add, cwd, paths } = await previewFixture(t, (number) => {
    assert.ok(fs.statSync(path.join(paths.data, "library.sqlite3")).size > 0);
    revisions.push(number);
  });
  assert.deepEqual(revisions, []);
  const source = add("sample.csv", "a,b\n1,2\n");
  assert.deepEqual(revisions, [1]);
  assert.equal(add("sample.csv", "a,b\n1,2\n").id, source.id);
  const snapshot = library.snapshotAttachment(source.id, cwd);
  assert.deepEqual(revisions, [1]);
  assert.notEqual(snapshot.id, source.id);
  assert.equal(library.list().some(({ id }) => id === snapshot.id), false);
  library.remove(source.id);
  library.remove(source.id);
  assert.deepEqual(revisions, [1, 2]);
  assert.equal(library.get(source.id)?.id, source.id);
  assert.equal(add("sample.csv", "a,b\n1,2\n").id, source.id);
  assert.deepEqual(revisions, [1, 2, 3]);
  const artifact = path.join(cwd, "outputs", "result.txt");
  const before = library.snapshotOutputs(cwd);
  write(artifact, "v1");
  const [first] = library.syncOutputs(cwd, before);
  assert.deepEqual(revisions, [1, 2, 3, 4]);
  library.syncOutputs(cwd);
  library.syncOutputs(cwd, before);
  assert.deepEqual(revisions, [1, 2, 3, 4]);
  write(artifact, "modified document");
  const [second] = library.syncOutputs(cwd);
  assert.equal(second.id, first.id);
  assert.notEqual(second.sha256, first.sha256);
  assert.deepEqual(revisions, [1, 2, 3, 4, 5]);
  fs.unlinkSync(source.path);
  assert.equal(library.get(source.id), undefined);
  assert.equal(add("sample.csv", "a,b\n1,2\n").id, source.id);
  assert.deepEqual(revisions, [1, 2, 3, 4, 5, 6]);
});

test("renders CSV and UTF-16 TSV as bounded tables without executing cell text", async (t) => {
  const { library, add } = await previewFixture(t);
  const csv = add("trial.CSV", '\uFEFFcondition,signal,notes\r\n"treated, A",=1+1,"line 1\r\nline ""2"""\r\n');
  const preview = library.preview(csv.id);
  assert.equal(preview.kind, "table");
  assert.equal(preview.headerRow, true);
  assert.equal(preview.truncated, false);
  assert.deepEqual(preview.tables[0].rows, [["condition", "signal", "notes"], ["treated, A", "=1+1", 'line 1\r\nline "2"']]);
  const tsv = add("trial.tsv", Buffer.from("\uFEFF样本\t均值\n病组\t1.2", "utf16le"));
  assert.deepEqual(library.preview(tsv.id).tables[0].rows, [["样本", "均值"], ["病组", "1.2"]]);
  const bounds = add("bounds.csv", `${Array(49).fill("x").join(",")}\n${"p".repeat(600)}\n${"row\n".repeat(202)}`);
  const bounded = library.preview(bounds.id);
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.tables[0].rows.length, 201);
  assert.equal(bounded.tables[0].rows[0].length, 48);
  assert.equal(bounded.tables[0].rows[1][0].length, 512);
  const partial = add("partial.csv", `header\ncomplete\n"${"a".repeat(410000)}"`);
  assert.deepEqual(library.preview(partial.id).tables[0].rows, [["header"], ["complete"]]);
});

test("renders XLSX and legacy XLS, retains workbook sheet order, and shows only cached results", async (t) => {
  const { library, add } = await previewFixture(t);
  const { default: xlsx } = await import("xlsx");
  for (const [ext, bookType] of [["xlsx", "xlsx"], ["xls", "biff8"]]) {
    const workbook = xlsx.utils.book_new();
    const a = xlsx.utils.aoa_to_sheet([["样本", 0], ["count", false]]);
    a.C1 = { t: "n", v: 5, f: "2+3" };
    a["!ref"] = "A1:C2";
    xlsx.utils.book_append_sheet(workbook, a, "原始数据");
    const b = xlsx.utils.aoa_to_sheet([["第二页"]]);
    b.A205 = { t: "s", v: "not displayed" };
    b.AW1 = { t: "s", v: "not displayed" };
    b["!ref"] = "A1:AW205";
    xlsx.utils.book_append_sheet(workbook, b, "结果");
    const file = add(`analysis.${ext}`, xlsx.write(workbook, { type: "buffer", bookType, compression: true }));
    const preview = library.preview(file.id);
    assert.equal(preview.kind, "table");
    assert.equal(preview.headerRow, false);
    assert.deepEqual(preview.tables.map((item) => item.name), ["原始数据", "结果"]);
    assert.deepEqual(preview.tables[0].rows[0].slice(0, 2), ["样本", "0"]);
    if (ext === "xlsx") assert.equal(preview.tables[0].rows[0][2], "5");
    assert.equal(preview.tables[0].rows[1][1], "FALSE");
    assert.equal(preview.tables[1].rows[0][0], "第二页");
    assert.ok(preview.tables[1].rows.length <= 200);
    assert.ok(preview.tables[1].rows.every((row) => row.length <= 48));
    assert.equal(preview.tables[1].truncated, true);
    assert.equal(preview.truncated, true);
    assert.ok(!JSON.stringify(preview).includes("2+3"));
  }
  const invalid = add("corrupt.xlsx", "not a workbook");
  assert.throws(() => library.preview(invalid.id), /无法读取工作簿/);
  const large = add("oversized.xls", Buffer.alloc(8 * 1024 * 1024 + 1));
  assert.equal(library.preview(large.id).kind, "too-large");
  const many = xlsx.utils.book_new();
  for (let i = 0; i < 13; i++) xlsx.utils.book_append_sheet(many, xlsx.utils.aoa_to_sheet([[i]]), `Sheet${i}`);
  const manyFile = add("many.xlsx", xlsx.write(many, { type: "buffer", bookType: "xlsx", compression: true }));
  const manyPreview = library.preview(manyFile.id);
  assert.equal(manyPreview.tables.length, 12);
  assert.equal(manyPreview.truncated, true);
  const expanded = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(expanded, xlsx.utils.aoa_to_sheet(Array.from({ length: 350 }, () => ["x".repeat(26_000)])), "Full");
  const expandedFile = add("expanded.xlsx", xlsx.write(expanded, { type: "buffer", bookType: "xlsx", compression: true }));
  assert.ok(expandedFile.bytes < 8 * 1024 * 1024);
  assert.equal(library.preview(expandedFile.id).kind, "too-large");
});

test("preserves immutable hidden turn snapshots after removal and checks staged paths", async (t) => {
  const { library, add, cwd, paths } = await previewFixture(t);
  const file = add("origin.csv", "sample,count\nA,5\n");
  const snapshot = library.snapshotAttachment(file.id, cwd);
  assert.notEqual(snapshot.id, file.id);
  assert.equal(snapshot.name, file.name);
  assert.equal(path.dirname(snapshot.path), path.join(cwd, "inputs"));
  assert.equal(library.snapshotAttachment(file.id, cwd).id, snapshot.id);
  assert.equal(library.list().length, 1);
  const original = fs.readFileSync(file.path);
  library.remove(file.id, true);
  assert.ok(!fs.existsSync(file.path));
  const different = process.platform !== "win32" ? add("other.txt", "fresh") : null;
  const reopened = new Library(paths);
  await reopened.init();
  assert.deepEqual(reopened.get(snapshot.id), snapshot);
  assert.equal(reopened.preview(snapshot.id).kind, "table");
  assert.deepEqual(fs.readFileSync(snapshot.path), original);
  assert.ok(!reopened.list().some((item) => item.id === snapshot.id));
  fs.chmodSync(snapshot.path, 0o600);
  fs.writeFileSync(snapshot.path, "fake");
  assert.equal(reopened.get(snapshot.id), undefined);
  assert.throws(() => reopened.preview(snapshot.id), /更改/);
  if (different) {
    const alias = path.join(paths.workspace, "session-2");
    fs.mkdirSync(alias);
    fs.symlinkSync(paths.attachments, path.join(alias, "inputs"));
    assert.throws(() => reopened.snapshotAttachment(different.id, alias), /附件目录无效/);
  }
});


test("keeps attachment thumbnails bounded and bypasses table parsing for thumbnail requests", async (t) => {
  const { library, add } = await previewFixture(t);
  t.after(() => { delete globalThis.citrusTestImage; });
  let resize;
  globalThis.citrusTestImage = () => ({ isEmpty: () => false, getSize: () => ({ width: 640, height: 320 }),
    resize: (options) => { resize = options; return { toPNG: () => Buffer.from("thumbnail") }; } });
  const bytes = Buffer.from("89504e470d0a1a0a0000000d494844520000028000000140", "hex");
  const png = add("result.png", bytes);
  const thumb = library.preview(png.id, true);
  assert.equal(thumb.kind, "image");
  assert.deepEqual(resize, { width: 144 });
  assert.equal(thumb.dataUrl, "data:image/png;base64,dGh1bWJuYWls");
  const massive = Buffer.from(bytes);
  massive.writeUInt32BE(100000, 16);
  assert.equal(library.preview(add("massive.png", massive).id, true).kind, "binary");
  const svg = add("result.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal(library.preview(svg.id, true).kind, "image");
  const workbook = add("unparseable.xlsx", "invalid workbook");
  assert.equal(library.preview(workbook.id, true).kind, "binary");
});
