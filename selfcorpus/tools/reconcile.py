"""Reconcile staged ingest operations with RAGFlow, then publish what is verified.

Useful after a long PDF parse queue or a restart: it never re-downloads and never
re-uploads, it just links documents that finished parsing.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from corpus.db import Database  # noqa: E402
from corpus.publication import Publication  # noqa: E402
from corpus.ragflow import Ragflow  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(prog="reconcile")
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--wait", type=float, default=0.0, help="extra seconds to let parses finish")
    args = parser.parse_args()

    data = Path(os.environ["SELFCORPUS_DATA_DIR"])
    dataset = os.environ["SELFCORPUS_RAGFLOW_DATASET"]
    db = Database(data / "selfcorpus.sqlite")
    db.initialize()
    client = httpx.Client(timeout=120, trust_env=False)
    rag = Ragflow(client, os.environ["SELFCORPUS_RAGFLOW_BASE"], os.environ["SELFCORPUS_RAGFLOW_KEY"])

    if args.wait:
        time.sleep(args.wait)

    with db.connection() as conn:
        ops = conn.execute(
            "SELECT id, doi, title, remote_name, phase FROM ingest_operations WHERE phase!='verified'"
        ).fetchall()
    print(f"待对账 {len(ops)} 条")

    documents: dict[str, dict] = {}
    page = 1
    while True:
        batch = rag.documents(dataset, page=page)
        if not batch:
            break
        documents.update({item.get("name"): item for item in batch})
        if len(batch) < 100:
            break
        page += 1
    verified = failed = pending = 0
    for op in ops:
        item = documents.get(op["remote_name"])
        if not item:
            pending += 1
            continue
        run = str(item.get("run", "")).upper()
        if run == "DONE" and int(item.get("chunk_count") or 0) > 0:
            hits = rag.retrieve(dataset, (op["title"] or op["doi"])[:80], [item["id"]], limit=5)
            if not hits:
                pending += 1
                continue
            with db.write() as conn:
                conn.execute(
                    "UPDATE ingest_operations SET phase='verified', document_id=? WHERE id=? AND dataset_id=?",
                    (item["id"], op["id"], dataset),
                )
                conn.execute(
                    """INSERT OR REPLACE INTO ragflow_documents(document_id,dataset_id,op_id,chunk_count,run_status,verified_at)
                       VALUES (?,?,?,?,?,unixepoch())""",
                    (item["id"], dataset, op["id"], item.get("chunk_count"), run),
                )
            verified += 1
        elif run in ("FAIL", "CANCEL"):
            with db.write() as conn:
                conn.execute("UPDATE ingest_operations SET phase='parse_failed' WHERE id=?", (op["id"],))
            failed += 1
        else:
            pending += 1

    print(f"verified {verified} | failed {failed} | 仍在解析 {pending}")

    if args.publish:
        pub = Publication(db, dataset, allow_core_overlap=True)
        manifest = pub.manifest()
        in_release = {d["doi"].lower() for d in manifest["documents"]}
        with db.connection() as conn:
            rows = conn.execute("SELECT id, doi FROM ingest_operations WHERE phase='verified'").fetchall()
        todo = [r["id"] for r in rows if (r["doi"] or "").lower() not in in_release]
        if todo:
            release = pub.publish(todo)
            print(f"published {len(todo)} documents as {release}")
        print("manifest docs:", len(pub.manifest()["documents"]))


if __name__ == "__main__":
    main()
