import { createRequire } from "node:module";
import type { CellObject, Range } from "xlsx";
import { checkWorkbookArchive, PreviewLimit } from "./sheet-archive.js";

const require = createRequire(import.meta.url);
export const MAX_WORKBOOK_BYTES = 8 * 1024 * 1024;
const MAX_DELIMITED_ROWS = 201; // Includes the header row.
const MAX_WORKSHEET_ROWS = 200;
const MAX_COLUMNS = 48;
const MAX_SHEETS = 12;
const MAX_CELL_LENGTH = 512;
const TEXT_BUDGET = 400_000;
const OLE_MAGIC = Buffer.from("d0cf11e0a1b11ae1", "hex");

export interface PreviewTable {
  name: string;
  rows: string[][];
  truncated: boolean;
}

export interface TablePreview {
  kind: "table";
  headerRow: boolean;
  tables: PreviewTable[];
  truncated: boolean;
}

export function isWorkbook(ext: string): boolean { return ext === ".xlsx" || ext === ".xls"; }
export function isDelimited(ext: string): boolean { return ext === ".csv" || ext === ".tsv"; }

export function delimitedPreview(data: Buffer, ext: string, byteTruncated: boolean): TablePreview {
  const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le" : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-8";
  const text = new TextDecoder(encoding).decode(data);
  const delimiter = ext === ".tsv" ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let column = 0;
  let quoted = false;
  let started = false;
  let truncated = byteTruncated;
  function character(value: string) {
    started = true;
    if (column >= MAX_COLUMNS || cell.length >= MAX_CELL_LENGTH) truncated = true;
    else cell += value;
  }
  function pushCell() {
    if (column++ < MAX_COLUMNS) row.push(cell);
    else truncated = true;
    cell = "";
    started = false;
  }
  function pushRow() {
    pushCell();
    rows.push(row);
    row = [];
    column = 0;
  }
  for (let i = 0; i < text.length; i++) {
    if (rows.length === MAX_DELIMITED_ROWS) { truncated = true; break; }
    const value = text[i];
    if (quoted) {
      if (value !== '"') character(value);
      else if (text[i + 1] === '"') { character('"'); i++; }
      else quoted = false;
    } else if (value === '"' && !started) { quoted = true; started = true; }
    else if (value === delimiter) pushCell();
    else if (value === "\n" || value === "\r") {
      if (value === "\r" && text[i + 1] === "\n") i++;
      pushRow();
    } else character(value);
  }
  // A byte-limited prefix may end inside a quoted field or a partial record.
  if (!byteTruncated && rows.length < MAX_DELIMITED_ROWS && (column || started)) pushRow();
  return { kind: "table", headerRow: true, tables: [{ name: ext.slice(1).toUpperCase(), rows, truncated }], truncated };
}

function usableRange(range: Range): boolean {
  return [range.s.c, range.s.r, range.e.c, range.e.r].every((n) => Number.isInteger(n) && n >= 0)
    && range.s.r <= range.e.r && range.s.c <= range.e.c && range.e.r < 1_048_576 && range.e.c < 16_384;
}

export function workbookPreview(data: Buffer, ext: string): TablePreview | { kind: "too-large" } {
  if (data.length > MAX_WORKBOOK_BYTES) return { kind: "too-large" };
  try {
    if (ext === ".xlsx") checkWorkbookArchive(data);
    else if (!(data.subarray(0, 8).equals(OLE_MAGIC) || (data.length >= 4
      && [0x0009, 0x0209, 0x0409, 0x0809].includes(data.readUInt16LE(0))))) throw new Error("Not an XLS container");
    const xlsx: typeof import("xlsx") = require("xlsx");
    const workbook = xlsx.read(data, {
      type: "buffer", sheets: Array.from({ length: MAX_SHEETS }, (_, i) => i), sheetRows: MAX_WORKSHEET_ROWS + 1,
      // Read cached values only. Never extract VBA, formula source, or rich-cell HTML.
      cellFormula: false, cellHTML: false, bookVBA: false, cellText: true,
    });
    let remainingText = TEXT_BUDGET;
    const tables = workbook.SheetNames.slice(0, MAX_SHEETS).map((name): PreviewTable => {
      const sheet = workbook.Sheets[name];
      const title = name.slice(0, 128);
      if (!sheet?.["!ref"]) return { name: title, rows: [], truncated: !!sheet?.["!fullref"] };
      const range = xlsx.utils.decode_range(sheet["!ref"]);
      const full = xlsx.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
      if (!usableRange(range) || !usableRange(full)) return { name: title, rows: [], truncated: true };
      const height = Math.min(range.e.r + 1, MAX_WORKSHEET_ROWS);
      const width = Math.min(range.e.c + 1, MAX_COLUMNS);
      let truncated = full.e.r + 1 > height || full.e.c + 1 > width;
      const rows = Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => {
        const cell: CellObject | undefined = sheet[xlsx.utils.encode_cell({ r, c })];
        if (cell?.v == null) return "";
        const text = String(cell.w ?? cell.v);
        const value = text.slice(0, Math.min(remainingText, MAX_CELL_LENGTH));
        remainingText -= value.length;
        if (value.length !== text.length) truncated = true;
        return value;
      }));
      return { name: title, rows, truncated };
    });
    if (!tables.length) throw new Error("Workbook has no sheets");
    return { kind: "table", headerRow: false, tables, truncated: tables.length < workbook.SheetNames.length || tables.some((table) => table.truncated) };
  } catch (error) {
    if (error instanceof PreviewLimit) return { kind: "too-large" };
    throw new Error("无法读取工作簿。文件可能已损坏、加密或不是有效的 Excel 工作簿。");
  }
}
