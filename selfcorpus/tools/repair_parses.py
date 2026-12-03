"""Repair documents whose RAGFlow parse was orphaned by a restart.

Stuck tasks keep showing RUNNING with no chunks; RAGFlow never resumes them.
For each such document we stop the task, and if the task cannot be revived we
delete the document and upload the normalized artifact again.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from corpus.ragflow import Ragflow  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(prog="repair-parses")
    parser.add_argument("--stuck-seconds", type=int, default=1800)
    args = parser.parse_args()

    data = Path(os.environ["SELFCORPUS_DATA_DIR"])
    dataset = os.environ["SELFCORPUS_RAGFLOW_DATASET"]
    db = sqlite3.connect(f"file:{data / 'selfcorpus.sqlite'}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    client = httpx.Client(timeout=120, trust_env=False)
    rag = Ragflow(client, os.environ["SELFCORPUS_RAGFLOW_BASE"], os.environ["SELFCORPUS_RAGFLOW_KEY"])

    ops = db.execute(
        """SELECT o.id, o.doi, o.remote_name, o.phase, n.output_path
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
    reparse = reupload = dropped = 0

    for op in ops:
        item = docs.get(op["remote_name"])
        if item is None:
            dropped += 1
            continue
        run = str(item.get("run", "")).upper()
        chunks = int(item.get("chunk_count") or 0)
        if run == "DONE":
            continue
        if run == "RUNNING" and chunks:
            continue

        revived = False
        try:
            rag.stop_parse(dataset, item["id"])
            time.sleep(1)
            rag.parse(dataset, item["id"])
            revived = True
            reparse += 1
        except Exception:  # noqa: BLE001 - fall through to a fresh upload
            pass

        if revived:
            continue

        folder = Path(op["output_path"] or "")
        files = [p for p in folder.glob("article.*")] if folder.is_dir() else []
        if not files:
            dropped += 1
            continue
        target = files[0]
        mime = "application/pdf" if target.suffix == ".pdf" else "text/markdown"
        try:
            rag.delete_document(dataset, item["id"])
        except Exception:  # noqa: BLE001
            try:
                rag.stop_parse(dataset, item["id"])
            except Exception:  # noqa: BLE001
                pass
        try:
            upload = rag.upload(dataset, target, name=op["remote_name"], mime=mime)
            rag.parse(dataset, upload["id"])
            reupload += 1
        except Exception as exc:  # noqa: BLE001
            print(f"  {op['doi']}: re-upload failed ({type(exc).__name__})")

    print(f"re-queued {reparse} | re-uploaded {reupload} | no artifact {dropped}")


if __name__ == "__main__":
    main()
