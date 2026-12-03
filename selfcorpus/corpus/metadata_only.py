"""Metadata-only records: papers we know about but may not hold full text."""

from __future__ import annotations

import json
import uuid
from pathlib import Path

import httpx

CROSSREF = "https://api.crossref.org/works"
OPENALEX = "https://api.openalex.org/works"


def _safe(doi: str) -> str:
    """RAGFlow only accepts [A-Za-z0-9_-] in a deterministic upload name."""
    return "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in doi)[:100]


def _abstract_from_inverted(index: dict | None) -> str:
    if not index:
        return ""
    positions: list[tuple[int, str]] = []
    for word, spots in index.items():
        for spot in spots or []:
            positions.append((int(spot), word))
    positions.sort()
    return " ".join(word for _, word in positions)


class MetadataOnly:
    """Fetches bibliographic metadata and stores a citation card."""

    def __init__(self, db, settings, *, ragflow=None, dataset: str = ""):
        """Metadata is identity infrastructure; it is never written to a RAG dataset."""
        self.db = db
        self.settings = settings
        self.ragflow = None
        self.dataset = ""

    def _work(self, doi: str) -> dict:
        headers = {"User-Agent": "SelfCorpus/2.0"}
        with httpx.Client(timeout=httpx.Timeout(30.0, connect=8.0), trust_env=False) as client:
            if self.settings.openalex_key:
                response = client.get(
                    f"{OPENALEX}/doi:{doi}", params={"api_key": self.settings.openalex_key}, headers=headers
                )
                if response.status_code == 200:
                    data = response.json()
                    authors = [
                        (item.get("author") or {}).get("display_name", "")
                        for item in (data.get("authorships") or [])
                    ]
                    source = ((data.get("primary_location") or {}).get("source") or {}).get("display_name", "")
                    return {
                        "doi": doi,
                        "title": data.get("title") or data.get("display_name") or "",
                        "authors": [name for name in authors if name][:40],
                        "journal": source,
                        "year": data.get("publication_year"),
                        "abstract": _abstract_from_inverted(data.get("abstract_inverted_index")),
                        "source": "openalex",
                    }
            response = client.get(f"{CROSSREF}/{doi}", headers=headers)
            if response.status_code != 200:
                return {}
            message = (response.json() or {}).get("message") or {}
            authors = [
                " ".join(part for part in (item.get("given"), item.get("family")) if part)
                for item in (message.get("author") or [])
            ]
            issued = (message.get("issued") or {}).get("date-parts") or [[None]]
            container = (message.get("container-title") or [""])[0]
            abstract = message.get("abstract") or ""
            return {
                "doi": doi,
                "title": (message.get("title") or [""])[0],
                "authors": [name for name in authors if name][:40],
                "journal": container,
                "year": issued[0][0] if issued and issued[0] else None,
                "abstract": abstract,
                "source": "crossref",
            }

    def _card(self, record: dict) -> str:
        lines = [f"# {record['title'] or record['doi']}", ""]
        if record.get("authors"):
            lines.append("**Authors:** " + ", ".join(record["authors"]))
        line = " · ".join(
            str(part) for part in (record.get("journal"), record.get("year"), f"doi:{record['doi']}") if part
        )
        if line:
            lines.append(line)
        lines.append("")
        if record.get("abstract"):
            lines.append("## Abstract")
            lines.append(record["abstract"])
        lines.append("")
        lines.append("*Metadata-only record: full text is not held in this library.*")
        return "\n".join(lines) + "\n"

    def record(self, doi: str) -> dict:
        work = self._work(doi)
        if not work or not work.get("title"):
            return {"doi": doi, "state": "no_metadata"}
        with self.db.write() as conn:
            row = conn.execute("SELECT work_id FROM identifiers WHERE kind='doi' AND value=?", (doi,)).fetchone()
            if row:
                work_id = row["work_id"]
            else:
                work_id = "work_" + uuid.uuid4().hex[:16]
                conn.execute(
                    "INSERT INTO works(id, identity_json, status) VALUES (?,?,?)",
                    (work_id, json.dumps({"doi": doi, "title": work["title"]}, ensure_ascii=False), "metadata_only"),
                )
                conn.execute("INSERT INTO identifiers(kind, value, work_id) VALUES ('doi', ?, ?)", (doi, work_id))
            conn.execute(
                """INSERT OR REPLACE INTO metadata_records(work_id,doi,title,authors,journal,year,abstract,source)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (work_id, doi, work["title"][:500], json.dumps(work["authors"], ensure_ascii=False),
                 (work.get("journal") or "")[:200], work.get("year"), (work.get("abstract") or "")[:8000],
                 work.get("source") or ""),
            )
        folder = Path(self.settings.data_dir) / "metadata"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / (_safe(doi) + ".md")
        path.write_text(self._card(work), encoding="utf-8")
        return {"doi": doi, "state": "recorded", "work_id": work_id, "title": work["title"][:80],
                "document_id": None, "card": str(path)}