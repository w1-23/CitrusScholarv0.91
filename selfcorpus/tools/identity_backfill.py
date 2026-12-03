"""Bibliographic registry: give every document a stable work_id.

Two passes:
  evolved  — works already known from ingestion operations
  core     — historical documents identified from their first chunk

Metadata is identity infrastructure only: no embeddings, no separate RAG dataset.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
from hashlib import sha1
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

DOI_RE = re.compile(r"10\.\d{4,9}/[^\s\"'<>\]\[,;)]+")
HEAD_RE = re.compile(r"^#\s+(.{3,200})$", re.M)


def work_id_for(seed: str) -> str:
    return "work_" + sha1(seed.encode()).hexdigest()[:16]


def clean_title(text: str, fallback: str) -> str:
    match = HEAD_RE.search(text or "")
    if match:
        return match.group(1).strip()[:400]
    name = Path(fallback or "").stem
    name = re.sub(r"^[0-9]+_paper_[0-9a-f]+_[0-9]+_", "", name)
    return name.replace("_", " ").strip()[:400]


def upsert(conn, *, work_id: str, doi: str, title: str, document_id: str, dataset_id: str, source: str) -> bool:
    if doi:
        row = conn.execute("SELECT work_id FROM metadata_records WHERE doi=? OR work_id=?", (doi, work_id)).fetchone()
    else:
        row = conn.execute("SELECT work_id FROM metadata_records WHERE work_id=?", (work_id,)).fetchone()
    if row:
        conn.execute(
            """UPDATE metadata_records SET title=COALESCE(NULLIF(title,''),?),
               doi=CASE WHEN doi='' THEN ? ELSE doi END,
               document_id=COALESCE(?,document_id), dataset_id=COALESCE(?,dataset_id), source=?
               WHERE work_id=?""",
            (title, doi, document_id, dataset_id, source, row[0]),
        )
        return False
    try:
        conn.execute(
            """INSERT INTO metadata_records(work_id,doi,title,authors,journal,year,abstract,source,document_id,dataset_id)
               VALUES (?,?,?,'[]',NULL,NULL,NULL,?,?,?)""",
            (work_id, doi or None, title, source, document_id, dataset_id),
        )
    except sqlite3.IntegrityError:
        conn.execute(
            """UPDATE metadata_records SET document_id=COALESCE(?,document_id), dataset_id=COALESCE(?,dataset_id)
               WHERE doi=?""",
            (document_id, dataset_id, doi),
        )
        return False
    if doi:
        conn.execute("INSERT OR IGNORE INTO identifiers(kind,value,work_id) VALUES ('doi',?,?)", (doi, work_id))
    return True


def evolved_pass(db, dataset_id: str) -> int:
    created = 0
    with db.connection() as conn:
        rows = conn.execute(
            """SELECT o.doi, o.title, o.document_id FROM ingest_operations o
               WHERE o.phase='verified' AND o.document_id IS NOT NULL"""
        ).fetchall()
    with db.write() as conn:
        for row in rows:
            doi = (row["doi"] or "").lower()
            work = conn.execute("SELECT work_id FROM identifiers WHERE kind='doi' AND value=?", (doi,)).fetchone()
            work_id = work[0] if work else work_id_for(doi or row["title"])
            if not conn.execute("SELECT 1 FROM works WHERE id=?", (work_id,)).fetchone():
                conn.execute("INSERT INTO works(id,identity_json,status) VALUES (?,?,'evolved')",
                             (work_id, json.dumps({"doi": doi, "title": row["title"]}, ensure_ascii=False)))
            if upsert(conn, work_id=work_id, doi=doi, title=row["title"] or "", document_id=row["document_id"],
                      dataset_id=dataset_id, source="evolved"):
                created += 1
    return created


def _page(client, base, key, dataset_id, page):
    response = client.get(f"{base}/datasets/{dataset_id}/documents",
                          headers={"Authorization": f"Bearer {key}"},
                          params={"page": page, "page_size": 100})
    return response.json()["data"]["docs"] if response.status_code < 400 else []


def _first_chunks(client, base, key, dataset_id, document_id) -> str:
    response = client.get(f"{base}/datasets/{dataset_id}/documents/{document_id}/chunks",
                          headers={"Authorization": f"Bearer {key}"},
                          params={"page": 1, "page_size": 3})
    if response.status_code >= 400:
        return ""
    chunks = ((response.json().get("data") or {}).get("chunks") or [])
    return "\n".join((c.get("content") or "") for c in chunks)


def core_pass(db, client, base, key, dataset_id, *, limit: int, offset: int) -> tuple[int, int]:
    scanned = created = 0
    with db.connection() as conn:
        existing = {r[0] for r in conn.execute(
            "SELECT document_id FROM metadata_records WHERE dataset_id=?", (dataset_id,))}
    page, seen = 1, 0
    while True:
        docs = _page(client, base, key, dataset_id, page)
        if not docs:
            break
        for doc in docs:
            seen += 1
            if seen <= offset or doc["id"] in existing:
                continue
            text = _first_chunks(client, base, key, dataset_id, doc["id"])
            doi_match = DOI_RE.search(text)
            doi = doi_match.group(0).rstrip(".").lower() if doi_match else ""
            title = clean_title(text, doc.get("name") or "")
            work_id = work_id_for(doi or (doc.get("name") or doc["id"]))
            with db.write() as conn:
                if not conn.execute("SELECT 1 FROM works WHERE id=?", (work_id,)).fetchone():
                    conn.execute("INSERT INTO works(id,identity_json,status) VALUES (?,?,'core')",
                                 (work_id, json.dumps({"doi": doi, "title": title}, ensure_ascii=False)))
                if upsert(conn, work_id=work_id, doi=doi, title=title, document_id=doc["id"],
                          dataset_id=dataset_id, source="core"):
                    created += 1
            scanned += 1
            if scanned % 200 == 0:
                print(f"  scanned {scanned}, created {created}", flush=True)
            if limit and scanned >= limit:
                print(f"core: scanned {scanned}, +{created} 条身份")
                return scanned, created
        if len(docs) < 100:
            break
        page += 1
    return scanned, created


def main() -> None:
    parser = argparse.ArgumentParser(prog="identity-backfill")
    parser.add_argument("--pass", dest="which", choices=["evolved", "core", "both"], default="both")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--offset", type=int, default=0)
    args = parser.parse_args()

    from corpus.db import Database

    data = Path(os.environ["SELFCORPUS_DATA_DIR"])
    db = Database(data / "selfcorpus.sqlite")
    db.initialize()
    base = os.environ["SELFCORPUS_RAGFLOW_BASE"] + "/api/v1"
    key = os.environ["SELFCORPUS_RAGFLOW_KEY"]

    if args.which in ("evolved", "both"):
        evolved_id = os.environ.get("SELFCORPUS_RAGFLOW_DATASET", "")
        if evolved_id:
            print(f"evolved: +{evolved_pass(db, evolved_id)} 条身份")

    if args.which in ("core", "both"):
        core_id = os.environ.get("SELFCORPUS_RAGFLOW_CORE_DATASET", "")
        if core_id:
            with httpx.Client(timeout=120, trust_env=False) as client:
                scanned, created = core_pass(db, client, base, key, core_id, limit=args.limit, offset=args.offset)
            print(f"core: scanned {scanned}, +{created} 条身份")

    with db.connection() as conn:
        print("works:", conn.execute("SELECT COUNT(*) FROM works").fetchone()[0],
              "| metadata_records:", conn.execute("SELECT COUNT(*) FROM metadata_records").fetchone()[0],
              "| mapped doc:", conn.execute(
                  "SELECT COUNT(*) FROM metadata_records WHERE document_id IS NOT NULL").fetchone()[0])


if __name__ == "__main__":
    main()
