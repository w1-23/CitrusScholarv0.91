import { useEffect, useRef, useState } from "react";
import type { RenderTask } from "pdfjs-dist";
import { api } from "../lib/bridge.js";
import { useLocale } from "../lib/locale.js";
import type { LibraryFile } from "../lib/types.js";
import { IconChart, IconDoc } from "./Icons.js";
import type { TableData } from "./TablePreview.js";
import { canThumbnail, FILE_FORMATS, fileExtension, fileFormat, type FileFormat } from "./file-format.js";

type Thumbnail = { kind: "image" | "pdf"; src: string } | { kind: "table"; columns: number; rows: string[][] };
type ThumbnailType = Thumbnail["kind"];
const MAX_SOURCE: Record<ThumbnailType, number> = { image: 2_000_000, pdf: 8_000_000, table: 4_000_000 };

// PDF decoding and workbook IPC share a small pool across gallery tiles.
const queue = new Set<() => Promise<void>>();
let running = 0;
function drain() {
  while (running < 2) {
    const job = queue.values().next().value;
    if (!job) return;
    queue.delete(job);
    running++;
    void job().catch(() => {}).finally(() => { running--; drain(); });
  }
}

function eligible(file: LibraryFile, format: FileFormat): format is ThumbnailType {
  return file.bytes > 0 && (format === "pdf" || format === "table" || (format === "image" && canThumbnail(file.name)))
    && file.bytes <= MAX_SOURCE[format];
}

async function pdfCover(dataUrl: string, signal: AbortSignal): Promise<string | undefined> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  if (signal.aborted) return;
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const encoded = dataUrl.slice("data:application/pdf;base64,".length);
  const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, maxImageSize: 4_000_000, canvasMaxAreaInBytes: 16_000_000 });
  let render: RenderTask | undefined;
  let teardown: Promise<unknown> | undefined;
  const cancel = () => {
    render?.cancel();
    return teardown ??= task.destroy().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const timeout = window.setTimeout(cancel, 8000);
  try {
    const doc = await task.promise;
    if (signal.aborted || teardown) return;
    const page = await doc.getPage(1);
    if (signal.aborted || teardown) return;
    const full = page.getViewport({ scale: 1 });
    const longest = Math.max(full.width, full.height);
    if (!Number.isFinite(longest) || Math.min(full.width, full.height) <= 0) return;
    const viewport = page.getViewport({ scale: Math.min(2, 440 / longest) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    render = page.render({ canvasContext: ctx, viewport, background: "white" });
    await render.promise;
    render = undefined;
    return signal.aborted ? undefined : canvas.toDataURL("image/jpeg", 0.84);
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    await cancel();
  }
}

function tableCover(data: TableData): Thumbnail | null {
  const sheet = data.tables.find(({ rows }) => rows.some((row) => row.length));
  if (!sheet) return null;
  const rows = sheet.rows.slice(0, data.headerRow ? 6 : 5).map((row) => row.slice(0, 4).map((cell) => cell.slice(0, 36)));
  const columns = Math.max(0, ...rows.map((row) => row.length));
  if (!columns) return null;
  if (!data.headerRow) rows.unshift(Array.from({ length: columns }, (_, i) => String.fromCharCode(65 + i)));
  return { kind: "table", columns, rows };
}

async function loadThumbnail(file: LibraryFile, format: ThumbnailType, signal: AbortSignal): Promise<Thumbnail | null> {
  const data: ({ kind: "image" | "pdf"; dataUrl: string } | TableData) & { bytes: number } | null = await api.library.preview(file.id, format === "image");
  if (signal.aborted || !data || data.kind !== format || data.bytes > MAX_SOURCE[format]) return null;
  if (data.kind === "table") return tableCover(data);
  if (data.kind === "image" && data.dataUrl.startsWith("data:image/")) return { kind: "image", src: data.dataUrl };
  if (data.kind === "pdf" && data.dataUrl.startsWith("data:application/pdf;base64,")) {
    const src = await pdfCover(data.dataUrl, signal);
    if (src) return { kind: "pdf", src };
  }
  return null;
}

export function LibraryThumbnail({ file }: { file: LibraryFile }) {
  const target = useRef<HTMLSpanElement>(null);
  const [thumbnail, setThumbnail] = useState<Thumbnail | null>(null);
  const format = fileFormat(file.name);
  const { t } = useLocale();
  const [, zh, en] = FILE_FORMATS.find(([value]) => value === format) ?? FILE_FORMATS[7];
  const label = t(zh, en);
  const extension = fileExtension(file.name);

  useEffect(() => {
    if (!eligible(file, format)) return;
    const element = target.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const controller = new AbortController();
    const job = async () => {
      if (controller.signal.aborted) return;
      const result = await loadThumbnail(file, format, controller.signal);
      if (!controller.signal.aborted) setThumbnail(result);
    };
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      queue.add(job);
      drain();
    }, { rootMargin: "80px" });
    observer.observe(element);
    return () => {
      observer.disconnect();
      queue.delete(job);
      controller.abort();
    };
  }, [file.id, file.name, file.bytes, file.added_at, file.sha256, format]);

  return (
    <span ref={target} className="citrus-gallery-thumb" data-format={format} data-rendered={thumbnail?.kind} aria-hidden="true">
      {thumbnail?.kind === "table" ? (
        <span className="citrus-gallery-sheet" style={{ gridTemplateColumns: `repeat(${thumbnail.columns}, minmax(0, 1fr))` }}>
          {thumbnail.rows.flatMap((row, r) => Array.from({ length: thumbnail.columns }, (_, c) => (
            <span key={`${r}:${c}`} data-heading={r === 0} title={row[c]}>{row[c] ?? ""}</span>
          )))}
        </span>
      ) : thumbnail ? (
        <img src={thumbnail.src} alt="" decoding="async" onError={() => setThumbnail(null)} />
      ) : (
        <span className="citrus-gallery-fallback">
          {format === "table" ? <IconChart size={26} /> : <IconDoc size={26} />}
          <span>{extension && extension.length <= 6 ? extension.toUpperCase() : label}</span>
        </span>
      )}
    </span>
  );
}
