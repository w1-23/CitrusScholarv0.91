"""Promote a v2-normalized paper into the production ingest/publication tables."""

from __future__ import annotations

import json
import time
import uuid
from hashlib import sha256
from pathlib import Path

from .publication import Publication
from .ragflow import RagflowError


class Promoter:
    def __init__(self, db, ragflow, dataset_id: str, core_dataset_id: str):
        if not dataset_id or dataset_id == core_dataset_id:
            raise ValueError("evolved and core datasets must be distinct")
        self.db = db
        self.ragflow = ragflow
        self.dataset_id = dataset_id
        self.core_dataset_id = core_dataset_id
        self.duplicate_threshold = 0.60
        self.allow_core_overlap = False

    def _rows(self, result: dict, title: str, extension: str = "md") -> str:
        work_id = result["work_id"]
        artifact = result["artifact"]
        doi = result["doi"]
        op_id = "op_" + sha256(f"{self.dataset_id}\0{doi}\0{artifact['sha256']}".encode()).hexdigest()
        with self.db.write() as conn:
            candidate = conn.execute("SELECT id FROM candidates WHERE work_id=?", (work_id,)).fetchone()
            if candidate:
                candidate_id = candidate["id"]
            else:
                candidate_id = "cand_" + uuid.uuid4().hex[:16]
                conn.execute(
                    "INSERT INTO candidates(id,work_id,priority,status) VALUES (?,?,?,?)",
                    (candidate_id, work_id, 1, "accepted"),
                )
            job = conn.execute("SELECT id FROM acquisition_jobs WHERE candidate_id=?", (candidate_id,)).fetchone()
            detail = json.dumps(
                {
                    "doi": doi,
                    "title": title,
                    "rights": result["verdict"].rights,
                    "license_url": result["verdict"].license_url,
                    "content_hash": artifact["sha256"],
                    "extension": artifact["extension"],
                    "evidence_url": result["verdict"].detail,
                    "pipeline": "v2",
                },
                ensure_ascii=False,
            )
            if job:
                job_id = job["id"]
                conn.execute(
                    "UPDATE acquisition_jobs SET status='fulltext_acquired',detail=? WHERE id=?",
                    (detail, job_id),
                )
            else:
                job_id = "job_" + uuid.uuid4().hex[:16]
                conn.execute(
                    """INSERT INTO acquisition_jobs(id,candidate_id,status,detail,attempts)
                       VALUES (?,?,?,?,1)""",
                    (job_id, candidate_id, "fulltext_acquired", detail),
                )
            prior = conn.execute(
                "SELECT id FROM ingest_operations WHERE dataset_id=? AND doi=?", (self.dataset_id, doi)
            ).fetchone()
            if prior:
                return prior["id"]
            conn.execute(
                """INSERT INTO ingest_operations(id,job_id,dataset_id,artifact_sha,doi,title,remote_name,phase,normalization_id)
                   VALUES (?,?,?,?,?,?,?,?,?)""",
                (op_id, job_id, self.dataset_id, artifact["sha256"], doi, title,
                 op_id + "." + extension, "staged", result.get("run_id")),
            )
        return op_id


    @staticmethod
    def _body_probe(markdown: str) -> str:
        for part in (item.strip() for item in markdown.split("\n\n")):
            if part.startswith("#") or part.startswith("**Authors") or len(part) < 150:
                continue
            return " ".join(part.split())[:300]
        return ""

    def core_duplicate_score(self, markdown: str) -> float:
        if not self.core_dataset_id:
            return 0.0
        probe = self._body_probe(markdown)
        if not probe:
            return 0.0
        hits = self.ragflow.probe(self.core_dataset_id, probe, limit=2)
        return float((hits[0].get("similarity", 0) if hits else 0) or 0)

    def promote(self, result: dict, *, wait: float = 240.0, poll: float = 4.0, publish: bool = True) -> dict:
        if result.get("state") != "normalized":
            return result
        document = result["document"]
        title = next((line[2:].strip() for line in document.markdown.splitlines() if line.startswith("# ")), "")
        duplicate = self.core_duplicate_score(document.markdown)
        result["core_overlap"] = round(duplicate, 3)
        file_name = result.get("file_name", "article.md")
        extension = file_name.rsplit(".", 1)[-1]
        op_id = self._rows(result, title[:255] or result["doi"], extension)
        upload_name = op_id + "." + extension
        existing = self.ragflow.find_document(self.dataset_id, upload_name)
        if existing:
            document_id = existing["id"]
        else:
            uploaded = self.ragflow.upload(
                self.dataset_id,
                Path(result["folder"]) / file_name,
                name=upload_name,
                mime=result.get("mime", "text/markdown"),
            )
            document_id = uploaded["id"]
        try:
            self.ragflow.parse(self.dataset_id, document_id)
        except RagflowError as exc:
            # 102 = already parsing; anything else is a real problem
            if "being processed" not in str(exc):
                raise

        deadline = time.time() + wait
        record = None
        while time.time() < deadline:
            for item in self.ragflow.documents(self.dataset_id):
                if item.get("id") == document_id:
                    record = item
                    break
            if str((record or {}).get("run", "")).upper() in ("DONE", "FAIL", "CANCEL"):
                break
            time.sleep(poll)
        run = str((record or {}).get("run", "")).upper()
        if run != "DONE":
            return {"doi": result["doi"], "state": "parse_failed", "run": run, "document_id": document_id}

        query = title[:80] or (document.markdown[:80] if getattr(document, "markdown", "") else result["doi"])
        hits = self.ragflow.retrieve(self.dataset_id, query, [document_id], limit=5)
        verified = bool(hits)
        with self.db.write() as conn:
            conn.execute(
                "UPDATE ingest_operations SET phase=?,document_id=? WHERE id=? AND dataset_id=?",
                ("verified" if verified else "parse_unknown", document_id, op_id, self.dataset_id),
            )
            conn.execute(
                """INSERT OR REPLACE INTO ragflow_documents(document_id,dataset_id,op_id,run_id,chunk_count,run_status,verified_at)
                   VALUES (?,?,?,?,?,?,unixepoch())""",
                (document_id, self.dataset_id, op_id, result.get("run_id"), (record or {}).get("chunk_count"), run),
            )
        released = None
        if publish and verified:
            released = Publication(
                self.db, self.dataset_id, allow_core_overlap=self.allow_core_overlap
            ).publish([op_id])
        return {
            "doi": result["doi"],
            "state": "verified" if verified else "retrieval_failed",
            "op_id": op_id,
            "document_id": document_id,
            "chunks": (record or {}).get("chunk_count"),
            "hits": len(hits),
            "core_overlap": result.get("core_overlap"),
            "release": released,
        }