import type { Citation } from "../lib/types.js";
import { IconBook } from "./Icons.js";

export function CitationChip({ citation, index, onClick }: { citation: Citation; index: number; onClick: () => void }) {
  const label = citation.title || "知识库文献";
  return (
    <button className="citation" onClick={onClick} title={`${label}${citation.section ? " · " + citation.section : ""}`}>
      <span className="icon"><IconBook size={13} /></span>
      <span className="label">
        [{citation.n ?? index}] {label}
        {citation.year ? ` · ${citation.year}` : ""}
      </span>
    </button>
  );
}

export function CitationList({ citations, onOpen }: { citations: Citation[]; onOpen: (citation: Citation) => void }) {
  if (!citations.length) return null;
  return (
    <div className="citations">
      {citations.map((citation, i) => (
        <CitationChip key={citation.citation_id} citation={citation} index={i + 1} onClick={() => onOpen(citation)} />
      ))}
    </div>
  );
}
