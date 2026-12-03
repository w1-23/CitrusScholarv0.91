"""Transactional release pointers; revocations override every historical snapshot."""

from time import time
from uuid import uuid4

from .db import Database


class Publication:
    def __init__(self, db: Database, dataset_id: str, *, allow_core_overlap: bool = False):
        if not dataset_id:
            raise ValueError("an evolved dataset is required")
        self.db, self.dataset = db, dataset_id
        self.allow_core_overlap = allow_core_overlap

    @staticmethod
    def _active(db):
        return db.execute("SELECT release_id FROM active_release WHERE singleton=1").fetchone()[0]

    def publish(self, operation_ids: list[str]):
        if not operation_ids:
            raise ValueError("cannot publish an empty batch")
        ids = set(operation_ids)
        with self.db.write() as db:
            prior = self._active(db)
            if (
                prior
                and db.execute("SELECT dataset_id FROM releases WHERE id=?", (prior,)).fetchone()[0]
                != self.dataset
            ):
                raise ValueError("active manifest has a different evolved dataset")
            for op in ids:
                row = db.execute(
                    """SELECT o.* FROM ingest_operations o
                    LEFT JOIN revocations x ON o.doi=x.doi LEFT JOIN core_registry c ON o.doi=c.doi
                    WHERE o.id=? AND o.dataset_id=? AND o.phase='verified' AND o.document_id IS NOT NULL
                    AND x.doi IS NULL AND (? OR c.doi IS NULL)""",
                    (op, self.dataset, 1 if self.allow_core_overlap else 0),
                ).fetchone()
                if not row:
                    raise ValueError("operation is not eligible for publication")
            existing = {
                row[0]: row[1]
                for row in db.execute(
                    "SELECT operation_id,published_at FROM release_documents WHERE release_id=?", (prior,)
                )
            }
            if ids <= set(existing):
                return prior
            release = "rel_" + uuid4().hex
            db.execute(
                "INSERT INTO releases(id,previous_id,dataset_id) VALUES(?,?,?)",
                (release, prior, self.dataset),
            )
            now = int(time())
            db.executemany(
                "INSERT INTO release_documents VALUES(?,?,?)",
                ((release, op, existing.get(op, now)) for op in ids | set(existing)),
            )
            db.execute("UPDATE active_release SET release_id=? WHERE singleton=1", (release,))
            db.execute(
                "INSERT INTO publication_audit(action,target,reason) VALUES(?,?,?)",
                ("publish", release, "verified"),
            )
            return release

    def manifest(self):
        with self.db.connection() as db:
            db.execute("BEGIN")
            release = self._active(db)
            docs = db.execute(
                """SELECT o.doi,o.title,o.document_id FROM release_documents d
                JOIN ingest_operations o ON o.id=d.operation_id
                LEFT JOIN revocations x ON x.doi=o.doi LEFT JOIN core_registry c ON c.doi=o.doi
                WHERE d.release_id=? AND o.dataset_id=? AND o.phase='verified' AND x.doi IS NULL
                AND (? OR c.doi IS NULL)
                ORDER BY o.doi""",
                (release, self.dataset, 1 if self.allow_core_overlap else 0),
            ).fetchall()
            return {"release_id": release, "dataset_id": self.dataset, "documents": [dict(r) for r in docs]}

    def rollback(self, expected_release: str, reason: str):
        if not reason.strip():
            raise ValueError("rollback reason is required")
        with self.db.write() as db:
            current = self._active(db)
            if current != expected_release or current is None:
                raise ValueError("active release changed")
            prior = db.execute(
                "SELECT previous_id FROM releases WHERE id=? AND dataset_id=?", (current, self.dataset)
            ).fetchone()
            if not prior:
                raise ValueError("active manifest has a different evolved dataset")
            db.execute("UPDATE active_release SET release_id=? WHERE singleton=1", (prior[0],))
            db.execute(
                "INSERT INTO publication_audit(action,target,reason) VALUES(?,?,?)",
                ("rollback", current, reason),
            )
            return prior[0]

    def revoke(self, doi: str, reason: str):
        if not reason.strip():
            raise ValueError("revocation reason is required")
        with self.db.write() as db:
            doi = doi.strip().lower()
            applied = db.execute("INSERT OR IGNORE INTO revocations(doi,reason) VALUES(?,?)", (doi, reason))
            if applied.rowcount:
                db.execute(
                    "INSERT INTO publication_audit(action,target,reason) VALUES(?,?,?)",
                    ("revoke", doi, reason),
                )
