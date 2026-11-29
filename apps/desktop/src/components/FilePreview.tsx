import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/bridge.js";
import type { LibraryFile } from "../lib/types.js";
import { PdfPreview } from "./PdfPreview.js";
import { TablePreview, type TableData } from "./TablePreview.js";
import "./files.css";

type PreviewData = ({ kind: "image" | "pdf"; dataUrl: string } | { kind: "text"; text: string; truncated: boolean }
  | { kind: "binary" | "too-large" } | TableData) & { ext: string; bytes: number };
export type FileReference = (file: LibraryFile) => void;

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function fileActionError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function FilePreview({ file, onClose, onReference, mode = "modal" }: {
  file: LibraryFile;
  onClose: () => void;
  onReference?: FileReference;
  mode?: "modal" | "inline";
}) {
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const previewPane = useRef<HTMLDivElement>(null);
  const heading = useId();

  useEffect(() => {
    let active = true;
    setError("");
    setPreview(null);
    setLoading(true);
    api.library.preview(file.id).then(
      (data) => { if (active) setPreview(data); },
      (err: unknown) => { if (active) setError(fileActionError(err)); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [file.id, file.added_at]);

  useEffect(() => {
    const previous = document.activeElement;
    const pane = previewPane.current;
    closeButton.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && (
        mode === "modal" || document.activeElement === document.body || pane?.contains(document.activeElement)
      )) previous.focus({ preventScroll: true });
    };
  }, [mode]);

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); }
    if (mode === "modal" && event.key === "Tab") {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), select:not(:disabled), [tabindex='0']"));
      if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === buttons.at(-1)) { event.preventDefault(); buttons[0]?.focus(); }
    }
  }

  async function save() {
    setSaving(true);
    setError("");
    try { await api.library.saveAs(file.id); }
    catch (err) { setError(fileActionError(err)); }
    finally { setSaving(false); }
  }

  function run(action: (id: string) => Promise<unknown>) {
    setError("");
    void action(file.id).catch((err: unknown) => setError(fileActionError(err)));
  }

  const modal = mode === "modal";
  const content = (
      <div ref={previewPane} className={modal ? "modal file-preview" : "file-preview file-preview--inline"}
        role={modal ? "dialog" : "region"} aria-modal={modal || undefined} aria-labelledby={heading}
        onClick={modal ? (event) => event.stopPropagation() : undefined} onKeyDown={handleKeys}>
        <header>
          <div className="file-preview-heading">
            <h3 id={heading}>{file.name}</h3>
            <div className="mono" title={file.path}>{file.path}</div>
          </div>
          <button ref={closeButton} className="btn ghost" onClick={onClose} aria-label="关闭预览">✕</button>
        </header>
        <div className="body">
          {loading && <div className="hint" role="status">正在加载本地预览…</div>}
          {error && <div className="error" role="alert">{error}</div>}
          {preview?.kind === "image" && <img className="file-preview-image" src={preview.dataUrl} alt={file.name} onError={() => setError("图片无法预览，可以用系统程序打开。")} />}
          {preview?.kind === "pdf" && <PdfPreview dataUrl={preview.dataUrl} />}
          {preview?.kind === "table" && <TablePreview data={preview} />}
          {preview?.kind === "text" && (
            <>
              <pre>{preview.text || "空文件"}</pre>
              {preview.truncated && <div className="hint">仅显示文件开头，完整内容请用「打开」查看。</div>}
            </>
          )}
          {preview?.kind === "binary" && <div className="hint">该格式不支持内嵌预览（{preview.ext || "未知格式"}，{fileSize(preview.bytes)}），可以用系统程序打开。</div>}
          {preview?.kind === "too-large" && <div className="hint">文件内容超出预览限制（{fileSize(preview.bytes)}），可以用系统程序打开。</div>}
        </div>
        <footer>
          {onReference && <button className="btn ghost" onClick={() => { onReference(file); onClose(); }}>引用到对话</button>}
          <button className="btn ghost" onClick={() => run(api.library.reveal)}>所在文件夹</button>
          <button className="btn" onClick={() => run(api.library.open)}>打开</button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>{saving ? "正在保存…" : "另存为…"}</button>
        </footer>
      </div>
  );
  return modal ? createPortal(<div className="modal-backdrop" onClick={onClose}>{content}</div>, document.body) : content;
}
