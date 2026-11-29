import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/bridge.js";
import type { LibraryFile } from "../lib/types.js";
import { LocalFileList } from "./ArtifactFiles.js";
import { FilePreview, fileActionError, fileSize, type FileReference } from "./FilePreview.js";
import { LibraryThumbnail } from "./LibraryThumbnail.js";
import { FILE_FORMATS, fileFormat, type FileFormat } from "./file-format.js";
import "./library-preview.css";

type Kind = "all" | LibraryFile["kind"];
type View = "gallery" | "list";
const GALLERY_PAGE_SIZE = 24;

function GalleryTile({ file, selected, onPreview }: { file: LibraryFile; selected: boolean; onPreview: () => void }) {
  return (
    <li>
      <button type="button" className="citrus-gallery-tile" onClick={onPreview} aria-expanded={selected}
        aria-label={`预览 ${file.name}`} title={file.path}>
        <LibraryThumbnail key={`${file.name}:${file.bytes}:${file.added_at}:${file.sha256}`} file={file} />
        <span className="citrus-gallery-meta">
          <strong>{file.name}</strong>
          <small><span data-source={file.kind}>{file.kind === "attachment" ? "附件" : "生成产物"}</span><span>{fileSize(file.bytes)}</span></small>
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
  const [files, setFiles] = useState<LibraryFile[]>([]);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const [loading, setLoading] = useState(true);
  const [requestedPreview, setRequestedPreview] = useState<{ id: string; file: LibraryFile | null } | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [format, setFormat] = useState<FileFormat | "all">("all");
  const [view, setView] = useState<View>("gallery");
  const [page, setPage] = useState(1);
  const [localPreviewId, setLocalPreviewId] = useState<string | null>(null);
  const [ignoredPreviewId, setIgnoredPreviewId] = useState<string | null>(null);
  const request = useRef(0);
  const autoOpened = useRef(false);
  const resultsBar = useRef<HTMLDivElement>(null);

  // A Library click can replace or close an external selection even when the caller omits a clear callback.
  if (ignoredPreviewId !== null && ignoredPreviewId !== previewId) setIgnoredPreviewId(null);
  const selectedId = (previewId === ignoredPreviewId ? null : previewId) ?? localPreviewId;
  const listed = files.find((file) => file.id === selectedId);
  const resolved = requestedPreview?.id === selectedId ? requestedPreview : null;
  const selected = listed ?? resolved?.file;

  function selectPreview(file: LibraryFile | null) {
    setLocalPreviewId(file?.id ?? null);
    if (previewId && previewId !== ignoredPreviewId) {
      setIgnoredPreviewId(previewId);
      onClearPreview?.();
    }
  }

  const refresh = useCallback(async (sync = true) => {
    const current = ++request.current;
    setError("");
    setLoading(true);
    try {
      if (sync && sessionId) await api.library.sync(sessionId);
    } catch (err) {
      if (current === request.current) setError(fileActionError(err));
    }
    try {
      const next = await api.library.list();
      if (current === request.current) setFiles(next);
    } catch (err) {
      if (current === request.current) setError(fileActionError(err));
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    return () => { request.current++; };
  }, [refresh, previewId, visible, refreshKey]);

  useEffect(() => { setLocalPreviewId(null); }, [sessionId]);

  useEffect(() => {
    if (!selectedId || listed || selectedId !== previewId) return;
    let active = true;
    setRequestedPreview(null);
    void api.library.get(selectedId).then(
      (file) => { if (active) setRequestedPreview({ id: selectedId, file }); },
      (err: unknown) => {
        if (!active) return;
        setError(fileActionError(err));
        setRequestedPreview({ id: selectedId, file: null });
      },
    );
    return () => { active = false; };
  }, [selectedId, listed, previewId, sessionId]);

  const search = query.trim().toLowerCase();
  const shown = files.filter((file) => (kind === "all" || file.kind === kind) && (format === "all" || fileFormat(file.name) === format) && (
    !search || file.name.toLowerCase().includes(search) || file.path.toLowerCase().includes(search)
  ));
  const pageCount = Math.max(1, Math.ceil(shown.length / GALLERY_PAGE_SIZE));
  const activePage = Math.min(page, pageCount);
  const tiles = shown.slice((activePage - 1) * GALLERY_PAGE_SIZE, activePage * GALLERY_PAGE_SIZE);
  const firstFile = shown[0];

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount));
  }, [pageCount]);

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
      await refresh(false);
    } catch (err) {
      setError(fileActionError(err));
    } finally {
      setPicking(false);
    }
  }

  async function remove(file: LibraryFile) {
    await api.library.remove(file.id, false);
    if (file.id === selectedId) selectPreview(null);
    await refresh(false);
  }

  function goToPage(next: number) {
    setPage(next);
    resultsBar.current?.focus({ preventScroll: true });
    resultsBar.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div className="panel-page citrus-library">
      <div className="local-file-toolbar">
        <h2>资料库</h2>
        <button className="btn primary" disabled={picking} onClick={() => void add()}>添加附件</button>
        <button className="btn" disabled={loading} onClick={() => void refresh()}>刷新</button>
      </div>
      <p className="lede">
        附件保存在本机，生成产物留在原会话目录。添加或索引文件不会自动上传，也不会将文件加入共享知识库。
      </p>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="local-file-filters" role="group" aria-label="资料库筛选">
        <input className="search-input" type="search" placeholder="搜索文件名或路径…" aria-label="搜索文件名或路径" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} />
        <div className="local-file-filter-pair">
          <label>格式<select className="search-input" value={format} onChange={(e) => { setFormat(e.target.value as FileFormat | "all"); setPage(1); }}>
            <option value="all">全部格式</option>
            {FILE_FORMATS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>来源<select className="search-input" value={kind} onChange={(e) => { setKind(e.target.value as Kind); setPage(1); }}>
            <option value="all">全部来源</option>
            <option value="attachment">附件</option>
            <option value="artifact">生成产物</option>
          </select></label>
        </div>
      </div>
      <div className="citrus-library-results-bar" ref={resultsBar} tabIndex={-1}>
        <div className="hint local-file-count" role="status">
          共 {shown.length} 个文件{search || kind !== "all" || format !== "all" ? `（从 ${files.length} 个中筛选）` : ""}
        </div>
        <div className="citrus-library-view" role="group" aria-label="资料库视图">
          <button type="button" aria-pressed={view === "gallery"} onClick={() => setView("gallery")}>画廊</button>
          <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>列表</button>
        </div>
      </div>
      <div className="citrus-library-content" data-preview={!!selectedId} data-view={view}>
        {selected ? (
          <FilePreview key={selected.id} mode="inline" file={selected} onClose={() => selectPreview(null)} onReference={onReference} />
        ) : selectedId && (
          <div className="citrus-library-file-status card">
            <div className="hint" role="status">{loading || (selectedId === previewId && !resolved) ? "正在查找要预览的文件…" : "找不到要预览的文件。"}</div>
            <button className="btn ghost" onClick={() => selectPreview(null)} aria-label="关闭预览">✕</button>
          </div>
        )}
        {shown.length === 0 ? (
          <div className="card citrus-library-file-list hint">{loading ? "正在读取本地资料库…" : "没有匹配的文件"}</div>
        ) : view === "list" ? (
          <div className="card citrus-library-file-list">
            <LocalFileList files={shown} onReference={onReference} onRemove={remove} detailed onPreview={selectPreview} previewId={selectedId} />
          </div>
        ) : (
          <div className="citrus-gallery">
            <ul className="citrus-gallery-grid" aria-label="资料库文件">
              {tiles.map((file) => <GalleryTile key={file.id} file={file} selected={selectedId === file.id} onPreview={() => selectPreview(file)} />)}
            </ul>
            {pageCount > 1 && <nav className="citrus-gallery-pagination" aria-label="资料库画廊分页">
              <button type="button" className="btn" disabled={activePage <= 1} onClick={() => goToPage(activePage - 1)}>上一页</button>
              <span className="hint" role="status">第 {activePage} / {pageCount} 页</span>
              <button type="button" className="btn" disabled={activePage >= pageCount} onClick={() => goToPage(activePage + 1)}>下一页</button>
            </nav>}
          </div>
        )}
      </div>
    </div>
  );
}
