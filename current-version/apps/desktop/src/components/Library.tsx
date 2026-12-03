import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/bridge.js";
import { useLocale } from "../lib/locale.js";
import type { LibraryFile } from "../lib/types.js";
import { ChoiceMenu } from "./ActionMenu.js";
import { LocalFileList } from "./ArtifactFiles.js";
import { FilePreview, fileActionError, fileSize, type FileReference } from "./FilePreview.js";
import { LibraryThumbnail } from "./LibraryThumbnail.js";
import { FILE_FORMATS, fileFormat, type FileFormat } from "./file-format.js";
import "./library-preview.css";

type Kind = "all" | LibraryFile["kind"];
type View = "gallery" | "list";
type Status = "loading" | "ready" | "failed";
type PreviewLookup = { id: string; revision: number; file?: LibraryFile | null; error?: string };
const GALLERY_PAGE_SIZE = 24;


function GalleryTile({ file, selected, onPreview }: { file: LibraryFile; selected: boolean; onPreview: () => void }) {
  const { t } = useLocale();
  return (
    <li>
      <button type="button" className="citrus-gallery-tile" onClick={onPreview} aria-expanded={selected}
        aria-label={t(`预览 ${file.name}`, `Preview ${file.name}`)} title={file.path}>
        <LibraryThumbnail key={`${file.name}:${file.bytes}:${file.added_at}:${file.sha256}`} file={file} />
        <span className="citrus-gallery-meta">
          <strong>{file.name}</strong>
          <small><span data-source={file.kind}>{file.kind === "attachment" ? t("附件", "Attachment") : t("生成产物", "Artifact")}</span><span>{fileSize(file.bytes)}</span></small>
        </span>
      </button>
    </li>
  );
}

export function Library({ sessionId, onReference, previewId = null, onClearPreview, visible = true, refreshKey = 0 }: {
  sessionId: string | null;
  visible?: boolean;
  refreshKey?: number;
  onReference?: FileReference;
  previewId?: string | null;
  onClearPreview?: () => void;
}) {
  const { t } = useLocale();
  const [files, setFiles] = useState<LibraryFile[]>([]);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [listStatus, setListStatus] = useState<Status>("loading");
  const [requestedPreview, setRequestedPreview] = useState<PreviewLookup | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [format, setFormat] = useState<FileFormat | "all">("all");
  const [view, setView] = useState<View>("gallery");
  const [page, setPage] = useState(1);
  const [localPreviewId, setLocalPreviewId] = useState<string | null>(null);
  const [ignoredPreviewId, setIgnoredPreviewId] = useState<string | null>(null);
  const request = useRef(0);
  const lastRevision = useRef(refreshKey);
  const autoOpened = useRef(false);
  const resultsBar = useRef<HTMLDivElement>(null);

  // A Library click can replace or close an external selection even if it is not controlled.
  if (ignoredPreviewId !== null && ignoredPreviewId !== previewId) setIgnoredPreviewId(null);
  const selectedId = (previewId === ignoredPreviewId ? null : previewId) ?? localPreviewId;
  const listed = files.find((file) => file.id === selectedId);
  const external = !!selectedId && selectedId === previewId;
  const resolved = requestedPreview?.id === selectedId && requestedPreview.revision === refreshKey ? requestedPreview : null;
  const selected = listed ?? resolved?.file;

  function selectPreview(file: LibraryFile | null) {
    setLocalPreviewId(file?.id ?? null);
    setRequestedPreview(null);
    if (previewId && previewId !== ignoredPreviewId) {
      setIgnoredPreviewId(previewId);
      onClearPreview?.();
    }
  }

  const refresh = useCallback(async (sync = false) => {
    const current = ++request.current;
    if (sync) setError("");
    setLoading(true);
    try {
      if (sync && sessionId) await api.library.sync(sessionId);
    } catch (err) {
      if (current === request.current) setError(fileActionError(err));
    }
    // A newer load supersedes this scan, or the panel has been closed since it started.
    if (current !== request.current) return;
    try {
      const next = await api.library.list();
      if (current === request.current) { setFiles(next); setListStatus("ready"); }
    } catch (err) {
      if (current === request.current) { setError(fileActionError(err)); setListStatus("failed"); }
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!visible) return;
    void refresh(true);
    return () => { request.current++; };
  }, [refresh, visible]);

  useEffect(() => {
    const changed = lastRevision.current !== refreshKey;
    lastRevision.current = refreshKey;
    // Live mutations refresh the catalogue only. Do not scan the session again on a scan's revision.
    if (visible && changed) void refresh();
  }, [refreshKey, refresh, visible]);

  useEffect(() => { setLocalPreviewId(null); }, [sessionId]);

  useEffect(() => {
    if (!visible || !selectedId || listed || !external) return;
    let active = true;
    setRequestedPreview(null);
    void api.library.get(selectedId).then(
      (file) => { if (active) setRequestedPreview({ id: selectedId, revision: refreshKey, file }); },
      (err: unknown) => { if (active) setRequestedPreview({ id: selectedId, revision: refreshKey, error: fileActionError(err) }); },
    );
    return () => { active = false; };
  }, [selectedId, listed, external, visible, refreshKey]);

  const search = query.trim().toLowerCase();
  const filtered = !!search || kind !== "all" || format !== "all";
  const shown = files.filter((file) => (kind === "all" || file.kind === kind) && (format === "all" || fileFormat(file.name) === format) && (
    !search || file.name.toLowerCase().includes(search) || file.path.toLowerCase().includes(search)
  ));
  const previewOutsideFilter = selected && filtered && !shown.some((file) => file.id === selected.id);
  const pageCount = Math.max(1, Math.ceil(shown.length / GALLERY_PAGE_SIZE));
  const activePage = Math.min(page, pageCount);
  const tiles = shown.slice((activePage - 1) * GALLERY_PAGE_SIZE, activePage * GALLERY_PAGE_SIZE);
  const firstFile = shown[0];

  useEffect(() => { setPage((current) => Math.min(current, pageCount)); }, [pageCount]);

  useEffect(() => {
    if (!selectedId && firstFile && !autoOpened.current && new URLSearchParams(window.location.search).get("smoke") === "preview") {
      autoOpened.current = true;
      setLocalPreviewId(firstFile.id);
    }
  }, [firstFile, selectedId]);

  async function add() {
    setPicking(true);
    setError("");
    try {
      await api.library.add("attachment");
      await refresh();
    } catch (err) {
      setError(fileActionError(err));
    } finally {
      setPicking(false);
    }
  }

  async function remove(file: LibraryFile) {
    await api.library.remove(file.id, false);
    if (file.id === selectedId) selectPreview(null);
    await refresh();
  }

  function clearFilters() {
    setQuery(""); setKind("all"); setFormat("all"); setPage(1);
  }

  function goToPage(next: number) {
    setPage(next);
    resultsBar.current?.focus({ preventScroll: true });
    resultsBar.current?.scrollIntoView({ block: "start" });
  }

  const searchLabel = t("搜索文件名或路径", "Search file names or paths");
  const formatLabel = t("格式", "Format");
  const sourceLabel = t("来源", "Source");
  const emptyLabel = listStatus === "failed" && !loading
    ? t("无法读取本地资料库。", "Could not load the local library.")
    : listStatus !== "ready" ? t("正在读取本地资料库…", "Loading the local library…")
      : filtered ? t("没有符合当前筛选条件的文件。", "No files match the current filters.")
        : t("资料库还没有文件。", "The library has no files yet.");
  const fileCount = shown.length;
  const countLabel = filtered
    ? t(`共 ${fileCount} 个文件（从 ${files.length} 个中筛选）`, `${fileCount} of ${files.length} files`)
    : t(`共 ${fileCount} 个文件`, `${fileCount} ${fileCount === 1 ? "file" : "files"}`);

  return (
    <div className="panel-page citrus-library">
      <div className="local-file-toolbar">
        <h2>{t("资料库", "Library")}</h2>
        <button className="btn primary" disabled={picking} onClick={() => void add()}>{t("添加附件", "Add attachment")}</button>
        <button className="btn" disabled={loading} onClick={() => void refresh(true)}>{t("刷新", "Refresh")}</button>
      </div>
      <p className="lede">{t("附件保存在本机，生成产物留在原会话目录。添加或索引文件不会自动上传，也不会将文件加入共享知识库。", "Attachments are stored locally. Artifacts remain in their original session folders. Adding or indexing files does not upload them or add them to shared knowledge.")}</p>
      {error && <details className="error" role="alert"><summary>{t("资料库操作未完成。", "The library operation could not be completed.")}</summary>{error}</details>}
      <div className="local-file-filters" role="group" aria-label={t("资料库筛选", "Library filters")}>
        <input className="search-input" type="search" placeholder={`${searchLabel}…`} aria-label={searchLabel} value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} />
        <div className="local-file-filter-pair">
          <div className="local-file-filter"><span>{formatLabel}</span><ChoiceMenu<FileFormat | "all"> label={formatLabel} value={format} placement="bottom"
            triggerClassName="citrus-library-choice" options={[{ value: "all", label: t("全部格式", "All formats") }, ...FILE_FORMATS.map(([value, zh, en]) => ({ value, label: t(zh, en) }))]}
            onChange={(value) => { setFormat(value); setPage(1); }} /></div>
          <div className="local-file-filter"><span>{sourceLabel}</span><ChoiceMenu<Kind> label={sourceLabel} value={kind} placement="bottom"
            triggerClassName="citrus-library-choice" options={[{ value: "all", label: t("全部来源", "All sources") }, { value: "attachment", label: t("附件", "Attachments") }, { value: "artifact", label: t("生成产物", "Artifacts") }]}
            onChange={(value) => { setKind(value); setPage(1); }} /></div>
        </div>
      </div>
      <div className="citrus-library-results-bar" ref={resultsBar} tabIndex={-1}>
        <div className="hint local-file-count" role="status">{listStatus === "ready" || files.length > 0 ? countLabel : null}</div>
        <div className="citrus-library-view" role="group" aria-label={t("资料库视图", "Library view")}>
          <button type="button" aria-pressed={view === "gallery"} onClick={() => setView("gallery")}>{t("画廊", "Gallery")}</button>
          <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>{t("列表", "List")}</button>
        </div>
      </div>
      <div className="citrus-library-content" data-preview={!!selectedId} data-view={view}>
        {selected ? (
          <div className="citrus-library-preview">
            {previewOutsideFilter && <div className="hint citrus-library-preview-note">{t("当前预览不在筛选结果中。", "The open preview is outside the current filter results.")}</div>}
            <FilePreview key={`${selected.id}:${selected.sha256}`} mode="inline" file={selected} onClose={() => selectPreview(null)} onReference={onReference} />
          </div>
        ) : selectedId && (
          <div className="citrus-library-file-status card">
            <div className="hint" role="status">{external && !resolved || !external && loading
              ? t("正在查找要预览的文件…", "Finding the requested preview…")
              : resolved?.error ? t("无法打开所请求的文件预览。", "Could not open the requested preview.")
                : t("找不到要预览的文件。", "The requested file is no longer available for preview.")}
              {resolved?.error && <details><summary>{t("技术详情", "Technical details")}</summary>{resolved.error}</details>}
            </div>
            <button className="btn ghost" onClick={() => selectPreview(null)} aria-label={t("关闭预览", "Close preview")}>✕</button>
          </div>
        )}
        {shown.length === 0 ? (
          <div className="card citrus-library-file-list citrus-library-empty hint" role="status"><span>{emptyLabel}</span>
            {filtered && listStatus === "ready" && <button type="button" className="btn ghost" onClick={clearFilters}>{t("清除筛选", "Clear filters")}</button>}
          </div>
        ) : view === "list" ? (
          <div className="card citrus-library-file-list">
            <LocalFileList files={shown} onReference={onReference} onRemove={remove} detailed onPreview={selectPreview} previewId={selectedId} />
          </div>
        ) : (
          <div className="citrus-gallery">
            <ul className="citrus-gallery-grid" aria-label={t("资料库文件", "Library files")}>
              {tiles.map((file) => <GalleryTile key={file.id} file={file} selected={selectedId === file.id} onPreview={() => selectPreview(file)} />)}
            </ul>
            {pageCount > 1 && <nav className="citrus-gallery-pagination" aria-label={t("资料库画廊分页", "Library gallery pages")}>
              <button type="button" className="btn" disabled={activePage <= 1} onClick={() => goToPage(activePage - 1)}>{t("上一页", "Previous")}</button>
              <span className="hint" role="status">{t(`第 ${activePage} / ${pageCount} 页`, `Page ${activePage} of ${pageCount}`)}</span>
              <button type="button" className="btn" disabled={activePage >= pageCount} onClick={() => goToPage(activePage + 1)}>{t("下一页", "Next")}</button>
            </nav>}
          </div>
        )}
      </div>
    </div>
  );
}
