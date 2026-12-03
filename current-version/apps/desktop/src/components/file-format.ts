export const FILE_FORMATS = [
  ["image", "图片", "Images"], ["pdf", "PDF", "PDF"], ["table", "表格", "Spreadsheets"], ["document", "文档", "Documents"],
  ["slides", "演示文稿", "Presentations"], ["text", "文本 / 代码", "Text / code"], ["archive", "压缩包", "Archives"], ["other", "其他", "Other"],
] as const;

export type FileFormat = (typeof FILE_FORMATS)[number][0];

const extensions: Record<Exclude<FileFormat, "other">, ReadonlySet<string>> = {
  image: new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico", "tiff", "tif", "heic", "heif"]),
  pdf: new Set(["pdf"]),
  table: new Set(["xls", "xlsx", "xlsm", "xlsb", "csv", "tsv", "ods"]),
  document: new Set(["doc", "docx", "odt", "rtf", "pages"]),
  slides: new Set(["ppt", "pptx", "odp", "key"]),
  text: new Set(["md", "txt", "json", "jsonl", "py", "r", "yml", "yaml", "log", "html", "xml", "tex", "sql", "sh", "toml", "js", "ts", "css", "bib"]),
  archive: new Set(["zip", "gz", "tar", "xz", "bz2", "7z", "rar"]),
};

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function fileFormat(name: string): FileFormat {
  const ext = fileExtension(name);
  return FILE_FORMATS.find(([format]) => format !== "other" && extensions[format].has(ext))?.[0] ?? "other";
}

export function canThumbnail(name: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i.test(name);
}
