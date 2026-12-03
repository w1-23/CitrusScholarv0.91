"""Last-resort text fallback for PDFs whose RAGFlow parse never completes.

Some heavy PDFs stall or fail in DeepDOC (and re-parsing them hammers the box).
This extracts text with pypdf, rebuilds readable paragraphs, and publishes the
result as Markdown so the paper still enters the library.
"""

from __future__ import annotations

import argparse
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from corpus.ragflow import Ragflow  # noqa: E402

PAGE_NUMBER = re.compile(r"^[0-9]{1,4}$")
FRONTIERS_HEADER = re.compile(r"^(frontiers in |published:|citation:|doi:|received|accepted|reviewed)", re.I)
SENTENCE_END = (".", "。", "!", "?", ":", "；", ";")


def extract(path: Path) -> str:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    blocks: list[str] = []
    buffer: list[str] = []
    for page in reader.pages:
        text = page.extract_text() or ""
        for raw in text.splitlines():
            line = " ".join(raw.split())
            if not line or PAGE_NUMBER.match(line):
                continue
            if FRONTIERS_HEADER.match(line) and len(line) < 80:
                continue
            if len(line) < 45 and not line.endswith(SENTENCE_END):
                if buffer:
                    blocks.append(" ".join(buffer))
                    buffer = []
                blocks.append("### " + line)
                continue
            buffer.append(line)
            if line.endswith((".", "!", "?", "。", "！", "？")):
                blocks.append(" ".join(buffer))
                buffer = []
    if buffer:
        blocks.append(" ".join(buffer))
    return "\n\n".join(blocks)


def main() -> None:
    parser = argparse.ArgumentParser(prog="pdf-fallback")
    parser.add_argument("--min-chars", type=int, default=3000)
    args = parser.parse_args()

    data = Path(os.environ["SELFCORPUS_DATA_DIR"])
    dataset = os.environ["SELFCORPUS_RAGFLOW_DATASET"]
    db = sqlite3.connect(f"file:{data / 'selfcorpus.sqlite'}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    client = httpx.Client(timeout=120, trust_env=False)
    rag = Ragflow(client, os.environ["SELFCORPUS_RAGFLOW_BASE"], os.environ["SELFCORPUS_RAGFLOW_KEY"])

    ops = db.execute(
        """SELECT o.id, o.doi, o.title, o.remote_name, o.normalization_id, n.output_path
           FROM ingest_operations o LEFT JOIN normalization_runs n ON n.run_id=o.normalization_id
           WHERE o.phase IN ('staged','parse_failed')"""
    ).fetchall()
    docs: dict[str, dict] = {}
    page = 1
    while True:
        batch = rag.documents(dataset, page=page)
        if not batch:
            break
        docs.update({item["name"]: item for item in batch})
        if len(batch) < 100:
            break
        page += 1
    done = skipped = 0

    for op in ops:
        item = docs.get(op["remote_name"])
        if item and str(item.get("run", "")).upper() == "DONE":
            continue
        folder = Path(op["output_path"] or "")
        pdf = next(iter(folder.glob("article.pdf")), None) if folder.is_dir() else None
        if pdf is None:
            skipped += 1
            continue
        text = extract(pdf)
        if len(text) < args.min_chars:
            print(f"  {op['doi']}: extracted only {len(text)} chars, skipped")
            skipped += 1
            continue
        heading = f"# {op['title']}\n\n" if op["title"] else ""
        markdown = heading + text + "\n"
        md_path = folder / "article.md"
        md_path.write_text(markdown, encoding="utf-8")

        name = op["remote_name"].rsplit(".", 1)[0] + ".md"
        if item:
            try:
                rag.delete_document(dataset, item["id"])
            except Exception:  # noqa: BLE001
                pass
        upload = rag.upload(dataset, md_path, name=name, mime="text/markdown")
        rag.parse(dataset, upload["id"])
        with sqlite3.connect(data / "selfcorpus.sqlite") as write:
            write.execute("UPDATE ingest_operations SET remote_name=?, phase='staged' WHERE id=?",
                          (name, op["id"]))
        done += 1
        print(f"  {op['doi']}: -> markdown {len(text)} chars")
        time.sleep(0.5)

    print(f"fallback queued {done} | skipped {skipped}")


if __name__ == "__main__":
    main()
