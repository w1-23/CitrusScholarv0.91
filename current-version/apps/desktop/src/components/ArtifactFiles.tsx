import { useLocale } from "../lib/locale.js";
import { ActionMenu } from "./ActionMenu.js";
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

export function AttachmentCards({ files, onPreview, onRemove, compact = false, ariaLabel, onReference, onMark }: {
  files: readonly LibraryFile[];
  onPreview?: PreviewFile;
  onRemove?: RemoveFile;
  compact?: boolean;
  ariaLabel?: string;
  onMark?: (file: LibraryFile, delivery: boolean) => Promise<unknown>;
  onReference?: FileReference;
}) {
  const {t} = useLocale();
  const [selected, setSelected] = useState<LibraryFile | null>(null);
  const showPreview = onPreview ?? setSelected;
  const { error, saving, act, save } = useFileActions();
  if (!files.length) return null;
  return (
    <div className="attachment-cards" data-compact={compact}>
      {error && <div className="error" role="alert">{error}</div>}
      <ul aria-label={ariaLabel ?? t("附件", "Attachments")}>
        {files.map((file) => (
          <li className="attachment-card" key={file.id}>
            <button type="button" className="attachment-card-preview" onClick={() => showPreview(file)} aria-label={t(`预览 ${file.name}`, `Preview ${file.name}`)} title={file.name}>
              <FileThumbnail key={`${file.added_at}:${file.sha256}`} file={file} />
              <span className="attachment-card-meta"><strong>{file.artifactLabel || file.name}</strong><small>{fileSize(file.bytes)}</small></span>
            </button>
            {!compact && <button type="button" className="btn ghost" disabled={saving !== null} aria-label={t(`另存为 ${file.name}`, `Save ${file.name} as`)} onClick={() => void save(file.id)}>{saving === file.id ? t("保存中…","Saving…") : t("另存为","Save as")}</button>}
            {onMark && file.artifactTurnId && <ActionMenu label={t('产物操作','Artifact actions')} trigger={<span aria-hidden="true">⋯</span>} items={[{id:'role',label:file.artifactRole==='delivery' ? t('移到过程文件','Move to process files') : t('标记为交付','Mark as deliverable'),onSelect:()=>void act(()=>onMark(file,file.artifactRole!=='delivery'))}]} />}
            {onRemove && <button type="button" className="btn ghost attachment-card-remove" aria-label={t(`移除 ${file.name}`, `Remove ${file.name}`)} onClick={() => void act(() => onRemove(file))}>✕</button>}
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
  const {t,language} = useLocale();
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
            {detailed && <span>{file.kind === "attachment" ? t("附件","Attachment") : t("生成产物","Generated")} · </span>}
            <span>{fileSize(file.bytes)}{detailed && ` · ${new Date(file.added_at).toLocaleString(language, { hour12: false })}`}</span>
            {detailed && <span className="local-file-path" title={file.path}>{file.path}</span>}
          </div>
          <div className="local-file-actions">
            <button className="btn" aria-expanded={previewId === undefined ? undefined : previewId === file.id} onClick={() => showPreview(file)}>{t("预览","Preview")}</button>
            <button className="btn" disabled={saving !== null} onClick={() => void save(file.id)}>{saving === file.id ? t("正在保存…","Saving…") : t("另存为…","Save as…")}</button>
            {detailed && <button className="btn ghost" onClick={() => void act(() => api.library.open(file.id))}>{t("打开","Open")}</button>}
            {detailed && <button className="btn ghost" onClick={() => void act(() => api.library.reveal(file.id))}>{t("所在文件夹","Show in folder")}</button>}
            {onReference && <button className="btn ghost" onClick={() => onReference(file)}>{t("引用到对话","Add to conversation")}</button>}
            {onRemove && <button className="btn ghost" title={t("保留原文件，只移除资料库记录","Keep the original file; remove only the library entry")} onClick={() => void act(() => onRemove(file))}>{t("移出资料库","Remove from library")}</button>}
          </div>
        </div>
      ))}
      {!onPreview && selected && <FilePreview file={selected} onClose={() => setSelected(null)} onReference={onReference} />}
    </>
  );
}

export function ArtifactFiles({ files, onReference, onPreview, onMark }: {
  files: readonly LibraryFile[];
  onReference?: FileReference;
  onPreview?: PreviewFile;
  onMark?: (file: LibraryFile, delivery: boolean) => Promise<unknown>;
}) {
  const {t} = useLocale();
  if (!files.length) return null;
  const delivered = files.filter(file => file.artifactRole === 'delivery');
  const process = files.filter(file => file.artifactRole === 'process');
  const unknown = files.filter(file => !file.artifactRole);
  const cards = (group: readonly LibraryFile[], label: string) => <AttachmentCards files={group} onReference={onReference} onPreview={onPreview} ariaLabel={label} onMark={onMark} />;
  return <section className="turn-artifacts" aria-label={t('本轮产物','Turn artifacts')}>
    {delivered.length > 0 && <><div className="turn-artifacts-title">{t('本轮交付','Deliverables')} <span>{delivered.length}</span></div>{cards(delivered,t('交付文件','Deliverable files'))}</>}
    {process.length > 0 && <details><summary>{t('过程文件','Process files')} · {process.length}</summary>{cards(process,t('过程文件','Process files'))}</details>}
    {unknown.length > 0 && <details><summary>{t('未分类产物','Unclassified outputs')} · {unknown.length}</summary>{cards(unknown,t('未分类产物','Unclassified outputs'))}</details>}
  </section>;
}
