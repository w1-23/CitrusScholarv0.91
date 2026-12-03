import { useEffect, useState } from "react";
import { api } from "../lib/bridge.js";
import type { Citation } from "../lib/types.js";
import { useLocale } from "../lib/locale.js";

/** Shows the authorized Markdown with the cited paragraph highlighted. */
export function SourceModal({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const { t, errorText } = useLocale();
  const [state, setState] = useState<{ text: string; start: number; end: number; title: string } | null>(null);
  const [error, setError] = useState<{ cause: unknown; action: "read" | "open" } | null>(null);

  useEffect(() => {
    let alive = true;
    setState(null);
    setError(null);
    api.citation
      .chunk(citation.source_id, citation.chunk_id)
      .then((data: any) => {
        if (!alive) return;
        setState({
          text: data.context ?? data.text ?? "",
          start: data.highlight_start ?? 0,
          end: data.highlight_end ?? 0,
          title: citation.title,
        });
      })
      .catch((err) => alive && setError({ cause: err, action: "read" }));
    return () => {
      alive = false;
    };
  }, [citation.source_id, citation.chunk_id]);

  const before = state ? state.text.slice(0, state.start) : "";
  const marked = state ? state.text.slice(state.start, state.end) : "";
  const after = state ? state.text.slice(state.end) : "";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={t("来源原文", "Source text")} onClick={(event) => event.stopPropagation()}>
        <header>
          <h3>{citation.title}</h3>
          <span className="pill">{citation.section || t("原文", "Source text")}</span>
          <button className="btn ghost" type="button" aria-label={t("关闭", "Close")} onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="body">
          {error && <div className="error" role="alert">{errorText(error.cause, error.action === "open" ? t("无法打开链接。", "Could not open the link.") : t("无法读取原文。", "The source text could not be loaded."))}</div>}
          {!state && !error && <div className="hint" role="status">{t("正在读取原文…", "Loading source text…")}</div>}
          {state && (
            <pre>
              {before}
              <mark>{marked || state.text}</mark>
              {after}
            </pre>
          )}
        </div>
        <footer>
          {citation.doi && (
            <button className="btn" type="button" onClick={() => void api.citation.openExternal(`https://doi.org/${citation.doi}`).catch(cause => setError({ cause, action: "open" }))}>
              {t("打开 DOI", "Open DOI")}
            </button>
          )}
          <button className="btn primary" type="button" onClick={onClose}>
            {t("关闭", "Close")}
          </button>
        </footer>
      </div>
    </div>
  );
}
