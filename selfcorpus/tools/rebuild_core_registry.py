"""Rebuild core_registry from the Core RAGFlow dataset (DOI extracted from chunks)."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from corpus.ragflow import Ragflow

DOI = re.compile(r"10\.\d{4,9}/[^\s\"'<>\]\[,;)]+")
HEADING = re.compile(r"^#\s+(.{3,200})$", re.M)


def iter_documents(rag: Ragflow, dataset_id: str):
    page = 1
    while True:
        batch = rag.documents(dataset_id, page=page)
        for item in batch:
            yield item
        if len(batch) < 100:
            break
        page += 1


def first_chunk(client: httpx.Client, base: str, key: str, dataset_id: str, document_id: str) -> str:
    response = client.get(
        f"{base}/datasets/{dataset_id}/documents/{document_id}/chunks",
        headers={"Authorization": f"Bearer {key}"},
        params={"page": 1, "page_size": 3},
    )
    if response.status_code >= 400:
        return ""
    payload = response.json()
    chunks = ((payload.get("data") or {}) or {}).get("chunks") or []
    return "\n".join((chunk.get("content") or "") for chunk in chunks)


def main() -> None:
    parser = argparse.ArgumentParser(prog="rebuild-core-registry")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--report", type=Path, default=Path("tmp/core-registry-rebuild.json"))
    args = parser.parse_args()

    import os

    base = os.environ["SELFCORPUS_RAGFLOW_BASE"] + "/api/v1"
    key = os.environ["SELFCORPUS_RAGFLOW_KEY"]
    client = httpx.Client(timeout=90, trust_env=False)
    rag = Ragflow(client, os.environ["SELFCORPUS_RAGFLOW_BASE"], key)
    dataset = rag.find_dataset(os.environ.get("SELFCORPUS_CORE_DATASET_NAME", "CitrusScholar"))
    if dataset is None:
        raise SystemExit("core dataset not found")

    found: dict[str, dict] = {}
    total = missing = 0
    for index, document in enumerate(iter_documents(rag, dataset["id"]), 1):
        if args.limit and index > args.limit:
            break
        total += 1
        text = first_chunk(client, base, key, dataset["id"], document["id"])
        match = DOI.search(text)
        if not match:
            missing += 1
            continue
        doi = match.group(0).rstrip(".").lower()
        heading = HEADING.search(text)
        title = (heading.group(1) if heading else Path(document["name"]).stem)[:255]
        found.setdefault(doi, {"doi": doi, "title": title, "year": None, "document": document["name"]})
        if index % 500 == 0:
            print(f"  scanned {index} docs, dois {len(found)}", flush=True)

    print(f"documents {total}, with doi {len(found)}, without doi {missing}")
    args.report.write_text(json.dumps(list(found.values()), ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"report: {args.report}")

    if args.apply:
        from corpus.db import Database

        db = Database(Path(os.environ["SELFCORPUS_DATA_DIR"]) / "selfcorpus.sqlite")
        db.initialize()
        with db.write() as conn:
            before = conn.execute("SELECT COUNT(*) FROM core_registry").fetchone()[0]
            conn.executemany(
                "INSERT OR REPLACE INTO core_registry(doi,title,year) VALUES(?,?,?)",
                ((item["doi"], item["title"], item["year"]) for item in found.values()),
            )
            after = conn.execute("SELECT COUNT(*) FROM core_registry").fetchone()[0]
        print(f"core_registry {before} -> {after}")


if __name__ == "__main__":
    main()