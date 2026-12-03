"""Explicit, resumable indexing against one dedicated, allowlisted dataset."""

import json
import re
from hashlib import sha256

from .db import Database
from .ragflow import OutcomeUnknown, Ragflow, RagflowError


class Ingestion:
    def __init__(self, db: Database, ragflow: Ragflow, dataset: str, *, core_dataset: str):
        if not dataset or not core_dataset or dataset == core_dataset:
            raise ValueError("evolved and core must be distinct configured dataset IDs")
        self.db, self.ragflow, self.dataset = db, ragflow, dataset

    def _eligible(self, conn, doi):
        if not conn.execute("SELECT 1 FROM core_registry LIMIT 1").fetchone():
            raise ValueError("Core registry is required")
        if conn.execute(
            "SELECT 1 FROM core_registry WHERE doi=? UNION SELECT 1 FROM revocations WHERE doi=?", (doi, doi)
        ).fetchone():
            raise ValueError("work is in Core or revoked")

    def stage(self, job_id):
        with self.db.write() as conn:
            row = conn.execute(
                "SELECT detail FROM acquisition_jobs WHERE id=? AND status='fulltext_acquired'", (job_id,)
            ).fetchone()
            if not row:
                raise ValueError("full text is not available")
            detail = json.loads(row["detail"])
            doi, digest = detail["doi"], detail["content_hash"]
            self._eligible(conn, doi)
            if detail["rights"] not in ("CC-BY-4.0", "CC0-1.0") or not re.fullmatch("[a-f0-9]{64}", digest):
                raise ValueError("invalid provenance or artifact hash")
            extension = detail.get("extension", "xml")
            if extension not in ("xml", "pdf", "md"):
                raise ValueError("unsupported artifact extension")
            op = "op_" + sha256(f"{self.dataset}\0{doi}\0{digest}".encode()).hexdigest()
            prior = conn.execute(
                "SELECT id FROM ingest_operations WHERE dataset_id=? AND doi=?", (self.dataset, doi)
            ).fetchone()
            if prior:
                if prior["id"] != op:
                    raise ValueError("another version already exists for this work")
                return op
            conn.execute(
                """INSERT INTO ingest_operations(id,job_id,dataset_id,artifact_sha,doi,title,remote_name,phase)
                VALUES (?,?,?,?,?,?,?,?)""",
                (op, job_id, self.dataset, digest, doi, detail["title"], op + "." + extension, "staged"),
            )
            return op

    def _advance(self, op, old, new, doc_id=None):
        with self.db.write() as conn:
            return bool(
                conn.execute(
                    """UPDATE ingest_operations SET phase=?,document_id=COALESCE(?,document_id)
                  WHERE id=? AND dataset_id=? AND phase=?""",
                    (new, doc_id, op, self.dataset, old),
                ).rowcount
            )

    def step(self, op, *, xml_supported=False):
        with self.db.connection() as conn:
            row = conn.execute(
                "SELECT * FROM ingest_operations WHERE id=? AND dataset_id=?", (op, self.dataset)
            ).fetchone()
            if not row:
                raise ValueError("operation not found")
            self._eligible(conn, row["doi"])
        phase = row["phase"]
        docs = self.ragflow.find_document(self.dataset, row["remote_name"])
        current = docs

        if phase == "staged":
            if current:
                raise RagflowError("unexpected preexisting upload")
            extension = row["remote_name"].rsplit(".", 1)[-1]
            mime = {"xml": "application/xml", "pdf": "application/pdf", "md": "text/markdown"}.get(extension)
            if not mime:
                raise ValueError("unsupported artifact extension")
            if extension == "xml" and not xml_supported:
                raise ValueError("verify the target parser supports JATS XML before attempting upload")
            path = self.db.path.parent / "temp" / (row["artifact_sha"] + "." + extension)
            if (
                not path.is_file()
                or path.is_symlink()
                or sha256(path.read_bytes()).hexdigest() != row["artifact_sha"]
            ):
                raise ValueError("artifact is missing or has changed")
            if self._advance(op, phase, "upload_unknown"):
                try:
                    result = self.ragflow.upload(self.dataset, path, name=row["remote_name"], mime=mime)
                except OutcomeUnknown:
                    return "upload_unknown"
                self._advance(op, "upload_unknown", "uploaded", result["id"])
                return "uploaded"
        elif phase == "upload_unknown" and current:
            self._advance(op, phase, "uploaded", current["id"])
            return "uploaded"
        elif phase in ("uploaded", "parse_unknown", "stopped"):
            if not current or current["id"] != row["document_id"]:
                return phase
            run = str(current.get("run", "")).upper()
            if run == "FAIL":
                self._advance(op, phase, "failed")
                return "failed"
            if run == "CANCEL" and phase != "stopped":
                self._advance(op, phase, "failed")
                return "failed"
            if (
                run == "DONE"
                and int(current.get("chunk_count") or 0) > 0
                and str(current.get("status")) == "1"
            ):
                chunks = self.ragflow.chunks(self.dataset, current["id"])
                hits = self.ragflow.retrieve(self.dataset, row["title"], [current["id"]], limit=8)
                known = {c.get("id") for c in chunks if c.get("id") and c.get("content")}
                if hits and any(h.get("id") in known and h.get("content") for h in hits):
                    self._advance(op, phase, "verified")
                    return "verified"
            if (
                run in ("UNSTART", "0", "", "CANCEL")
                and phase in ("uploaded", "stopped")
                and self._advance(op, phase, "parse_unknown")
            ):
                try:
                    self.ragflow.parse(self.dataset, current["id"])
                except OutcomeUnknown:
                    pass
                return "parse_unknown"
        return phase

    def restart(self, op):
        """Operator recovery for a parse interrupted by a restart. Uses the official stop API."""
        with self.db.connection() as conn:
            row = conn.execute(
                "SELECT * FROM ingest_operations WHERE id=? AND dataset_id=?", (op, self.dataset)
            ).fetchone()
            if not row or row["phase"] not in ("uploaded", "parse_unknown", "failed"):
                raise ValueError("only an unresolved operation can be restarted")
            if not row["document_id"]:
                raise ValueError("operation has no remote document")
        current = self.ragflow.find_document(self.dataset, row["remote_name"])
        if not current or current["id"] != row["document_id"]:
            raise ValueError("remote document is missing")
        run = str(current.get("run", "")).upper()
        if run in ("RUNNING", "FAIL"):
            self.ragflow.stop_parse(self.dataset, current["id"])
        elif run not in ("UNSTART", "CANCEL"):
            raise ValueError("document is not in a restartable state")
        self._advance(op, row["phase"], "stopped")
        return "stopped"
