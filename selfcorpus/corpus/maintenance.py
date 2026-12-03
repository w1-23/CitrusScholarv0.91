"""Checked SQLite backup and compact local operational status."""

import os
import sqlite3
from pathlib import Path
from tempfile import NamedTemporaryFile

from .db import Database


def status(db: Database):
    with db.connection() as conn:
        conn.execute("BEGIN")

        def counts(query):
            return {key: n for key, n in conn.execute(query)}

        return {
            "candidate_priorities": counts("SELECT priority,count(*) FROM candidates GROUP BY priority"),
            "acquisition": counts("SELECT status,count(*) FROM acquisition_jobs GROUP BY status"),
            "ingestion": counts("SELECT phase,count(*) FROM ingest_operations GROUP BY phase"),
            "active_release": conn.execute("SELECT release_id FROM active_release").fetchone()[0],
            "revocations": conn.execute("SELECT count(*) FROM revocations").fetchone()[0],
            "last_batch": dict(
                conn.execute(
                    "SELECT id,status,release_id,finished_at FROM batches ORDER BY created_at DESC LIMIT 1"
                ).fetchone()
                or {}
            ),
        }


def backup(db: Database, destination: Path):
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with NamedTemporaryFile(prefix=".backup-", dir=destination.parent, delete=False) as file:
        draft = Path(file.name)
    try:
        with db.connection() as source, sqlite3.connect(draft) as copy:
            source.backup(copy)
            if copy.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise RuntimeError("backup integrity check failed")
        os.link(draft, destination)
    finally:
        draft.unlink(missing_ok=True)
