"""Re-extract PDF-backed Markdown with poppler (much cleaner than pypdf).

pypdf silently drops characters on some Frontiers fonts ("resistance" came out as
"resistace"), so documents already published through the pypdf fallback are
rebuilt from the same artifact with `pdftotext` and replaced in RAGFlow.
"""

from __future__ import annotations

import os
import re
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from corpus.ragflow import Ragflow  # noqa: E402

NOISE = re.compile(
    r"^(frontiers in |type original research|published |doi |open access|edited by|reviewed by|"
    r"citation:|copyright ©|received |accepted |correspondence|keywords:|abbreviations)",
    re.I,
)
PAGE_NUMBER = re.compile(r"^[0-9]{1,4}$")


def to_markdown(text: str) -> str:
    paragraphs: list[str] = []
    buffer: list[str] = []
    for raw in text.splitlines():
        line = " ".join(raw.split())
        if not line or PAGE_NUMBER.match(line) or (NOISE.match(line) and len(line) < 90):
            continue
        if buffer and buffer[-1].endswith("-") and not buffer[-1].endswith(" -"):
            buffer[-1] = buffer[-1][:-1] + line
        else:
            buffer.append(line)
        if line.endswith((".", "!", "?", ":", "。")) and len(buffer[-1]) > 60:
            paragraphs.append(" ".join(buffer))
            buffer = []
    if buffer:
        paragraphs.append(" ".join(buffer))
    return "\n\n".join(paragraphs)


def main() -> None:
    data = Path(os.environ["SELFCORPUS_DATA_DIR"])
    dataset = os.environ["SELFCORPUS_RAGFLOW_DATASET"]
    db = sqlite3.connect(f"file:{data / 'selfcorpus.sqlite'}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    client = httpx.Client(timeout=120, trust_env=False)
    rag = Ragflow(client, os.environ["SELFCORPUS_RAGFLOW_BASE"], os.environ["SELFCORPUS_RAGFLOW_KEY"])

    documents: dict[str, dict] = {}
    page = 1
    while True:
        batch = rag.documents(dataset, page=page)
        if not batch:
            break
        documents.update({item["name"]: item for item in batch})
        if len(batch) < 100:
            break
        page += 1

    rows = db.execute(
        """SELECT o.id, o.doi, o.title, o.remote_name, n.output_path
           FROM ingest_operations o JOIN normalization_runs n ON n.run_id=o.normalization_id
           WHERE o.phase='verified' AND o.remote_name LIKE '%.md'"""
    ).fetchall()

    rebuilt = 0
    for row in rows:
        folder = Path(row["output_path"] or "")
        pdf = folder / "article.pdf"
        if not pdf.exists() or pdf.stat().st_size < 2000:
            continue
        result = subprocess.run(["pdftotext", str(pdf), "-"], capture_output=True, text=True, timeout=180)
        if result.returncode != 0 or len(result.stdout) < 5000:
            continue
        markdown = (f"# {row['title']}\n\n" if row["title"] else "") + to_markdown(result.stdout) + "\n"
        if "resistance" not in markdown.lower() and len(markdown) < 20000:
            continue
        (folder / "article.md").write_text(markdown, encoding="utf-8")

        old = documents.get(row["remote_name"])
        if old:
            try:
                c = client.request(
                    "DELETE",
                    f"{rag.base}/datasets/{dataset}/documents",
                    headers={"Authorization": f"Bearer {os.environ['SELFCORPUS_RAGFLOW_KEY']}"},
                    json={"ids": [old["id"]]},
                )
                if c.status_code != 200:
                    print(f"  {row['doi']}: delete {c.status_code}")
                    continue
            except Exception as exc:  # noqa: BLE001
                print(f"  {row['doi']}: delete failed {type(exc).__name__}")
                continue
        upload = rag.upload(dataset, folder / "article.md", name=row["remote_name"], mime="text/markdown")
        rag.parse(dataset, upload["id"])
        rebuilt += 1
        print(f"  {row['doi']}: {len(markdown)} chars re-extracted")
        time.sleep(0.3)

    print(f"rebuilt {rebuilt}")


if __name__ == "__main__":
    main()
