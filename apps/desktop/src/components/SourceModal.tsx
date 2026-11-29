import { useEffect, useState } from "react";
import { api } from "../lib/bridge.js";
import type { Citation } from "../lib/types.js";

/** Shows the authorized Markdown with the cited paragraph highlighted. */
export function SourceModal({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  const [state, setState] = useState<{ text: string; start: number; end: number; title: string } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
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
      .catch((err) => alive && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, [citation.source_id, citation.chunk_id]);

  const before = state ? state.text.slice(0, state.start) : "";
  const marked = state ? state.text.slice(state.start, state.end) : "";
  const after = state ? state.text.slice(state.end) : "";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <header>
          <h3>{citation.title}</h3>
          <span className="pill">{citation.section || "原文"}</span>
          <button className="btn ghost" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="body">
          {error && <div className="error">{error}</div>}
          {!state && !error && <div className="hint">正在读取原文…</div>}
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
            <button className="btn" onClick={() => api.citation.openExternal(`https://doi.org/${citation.doi}`)}>
              打开 DOI
            </button>
          )}
          <button className="btn primary" onClick={onClose}>
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}
