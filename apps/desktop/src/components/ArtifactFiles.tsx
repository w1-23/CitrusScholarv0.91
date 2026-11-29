import { useEffect, useRef, useState } from "react";
import { api } from "../lib/bridge.js";
import type { LibraryFile } from "../lib/types.js";
import { FilePreview, fileActionError, fileSize, type FileReference } from "./FilePreview.js";
import { canThumbnail, fileExtension, fileFormat } from "./file-format.js";
import { IconChart, IconDoc } from "./Icons.js";

type PreviewFile = (file: LibraryFile) => void;
type RemoveFile = (file: LibraryFile) => void | Promise<void>;

function FileThumbnail({ file }: { file: LibraryFile }) {
  const target = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState("");
  const ext = fileExtension(file.name);
  const format = fileFormat(file.name);
  useEffect(() => {
    if (file.bytes > 2_000_000 || !canThumbnail(file.name)) return;
    let active = true;
    const load = () => {
      void api.library.preview(file.id, true).then((data) => {
        if (active && data?.kind === "image") setSrc(data.dataUrl);
      }, () => {});
    };
    const element = target.current;
    const observer = element && typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer?.disconnect();
      load();
    }, { rootMargin: "80px" }) : null;
    if (observer && element) observer.observe(element);
    else load();
    return () => { active = false; observer?.disconnect(); };
  }, [file.id, file.name, file.bytes]);

  return (
    <span ref={target} className="local-file-thumbnail" data-format={format} aria-hidden="true">
      {src ? <img src={src} alt="" onError={() => setSrc("")} />
        : ext && ext.length <= 5 ? <span>{ext.toUpperCase()}</span>
          : format === "table" ? <IconChart /> : <IconDoc />}
    </span>
  );
}

function useFileActions() {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  async function act(action: () => unknown | Promise<unknown>) {
    setError("");
    try { await action(); } catch (err) { setError(fileActionError(err)); }
  }
  async function save(id: string) {
    setSaving(id);
    try { await act(() => api.library.saveAs(id)); }
    finally { setSaving(null); }
  }
  return { error, saving, act, save };
}

export function AttachmentCards({ files, onPreview, onRemove, compact = false, ariaLabel = "附件", onReference }: {
  files: readonly LibraryFile[];
  onPreview?: PreviewFile;
  onRemove?: RemoveFile;
  compact?: boolean;
  ariaLabel?: string;
  onReference?: FileReference;
}) {
  const [selected, setSelected] = useState<LibraryFile | null>(null);
  const showPreview = onPreview ?? setSelected;
  const { error, saving, act, save } = useFileActions();
  if (!files.length) return null;
  return (
    <div className="attachment-cards" data-compact={compact}>
      {error && <div className="error" role="alert">{error}</div>}
      <ul aria-label={ariaLabel}>
        {files.map((file) => (
          <li className="attachment-card" key={file.id}>
            <button type="button" className="attachment-card-preview" onClick={() => showPreview(file)} aria-label={`预览 ${file.name}`} title={file.name}>
              <FileThumbnail key={`${file.added_at}:${file.sha256}`} file={file} />
              <span className="attachment-card-meta"><strong>{file.name}</strong><small>{fileSize(file.bytes)}</small></span>
            </button>
            {!compact && <button type="button" className="btn ghost" disabled={saving !== null} aria-label={`另存为 ${file.name}`} onClick={() => void save(file.id)}>{saving === file.id ? "保存中…" : "另存为"}</button>}
            {onRemove && <button type="button" className="btn ghost attachment-card-remove" aria-label={`移除 ${file.name}`} onClick={() => void act(() => onRemove(file))}>✕</button>}
          </li>
        ))}
      </ul>
      {!onPreview && selected && <FilePreview file={selected} onClose={() => setSelected(null)} onReference={onReference} />}
    </div>
  );
}

export function LocalFileList({ files, onReference, onPreview, previewId, onRemove, detailed = false, initialPreview = false }: {
  files: readonly LibraryFile[];
  onReference?: FileReference;
  onPreview?: PreviewFile;
  previewId?: string | null;
  onRemove?: RemoveFile;
  detailed?: boolean;
  initialPreview?: boolean;
}) {
  const [selected, setSelected] = useState<LibraryFile | null>(null);
  const showPreview = onPreview ?? setSelected;
  const autoOpened = useRef(false);
  useEffect(() => {
    if (initialPreview && !autoOpened.current && files[0]) {
      autoOpened.current = true;
      showPreview(files[0]);
    }
  }, [initialPreview, files, showPreview]);
  const { error, saving, act, save } = useFileActions();

  return (
    <>
      {error && <div className="error" role="alert">{error}</div>}
      {files.map((file) => (
        <div className="file-row local-file-row" key={file.id}>
          <FileThumbnail key={`${file.added_at}:${file.sha256}`} file={file} />
          <div className="meta">
            <strong title={file.path}>{file.name}</strong>
            {detailed && <span>{file.kind === "attachment" ? "附件" : "生成产物"} · </span>}
            <span>{fileSize(file.bytes)}{detailed && ` · ${new Date(file.added_at).toLocaleString("zh-CN", { hour12: false })}`}</span>
            {detailed && <span className="local-file-path" title={file.path}>{file.path}</span>}
          </div>
          <div className="local-file-actions">
            <button className="btn" aria-expanded={previewId === undefined ? undefined : previewId === file.id} onClick={() => showPreview(file)}>预览</button>
            <button className="btn" disabled={saving !== null} onClick={() => void save(file.id)}>{saving === file.id ? "正在保存…" : "另存为…"}</button>
            {detailed && <button className="btn ghost" onClick={() => void act(() => api.library.open(file.id))}>打开</button>}
            {detailed && <button className="btn ghost" onClick={() => void act(() => api.library.reveal(file.id))}>所在文件夹</button>}
            {onReference && <button className="btn ghost" onClick={() => onReference(file)}>引用到对话</button>}
            {onRemove && <button className="btn ghost" title="保留原文件，只移除资料库记录" onClick={() => void act(() => onRemove(file))}>移出资料库</button>}
          </div>
        </div>
      ))}
      {!onPreview && selected && <FilePreview file={selected} onClose={() => setSelected(null)} onReference={onReference} />}
    </>
  );
}

export function ArtifactFiles({ files, onReference, onPreview }: {
  files: readonly LibraryFile[];
  onReference?: FileReference;
  onPreview?: PreviewFile;
}) {
  if (!files.length) return null;
  return (
    <section className="turn-artifacts" aria-label="本轮产物">
      <div className="turn-artifacts-title">本轮产物 <span>{files.length}</span></div>
      <AttachmentCards files={files} onReference={onReference} onPreview={onPreview} ariaLabel="产物文件" />
    </section>
  );
}
