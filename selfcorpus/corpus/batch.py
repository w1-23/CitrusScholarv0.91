"""Nightly cycle: freeze a batch, advance each item, publish what passed.

Partial success is the normal case: a failing item is recorded and never blocks
the rest of the batch. Nothing here assumes RAGFlow is configured — without an
ingestion target the cycle stops at `fulltext_acquired` and reports `partial`.
"""

import json
from time import sleep, time
from uuid import uuid4

from .db import Database


class Cycle:
    def __init__(
        self,
        db: Database,
        acquisition,
        ingestion,
        publication,
        *,
        sleeper=sleep,
        poll_seconds=5.0,
        max_steps=40,
    ):
        self.db = db
        self.acquisition = acquisition
        self.ingestion = ingestion
        self.publication = publication
        self._sleep = sleeper
        self.poll_seconds = poll_seconds
        self.max_steps = max_steps

    def _freeze(self, limit):
        """Snapshot work that still needs progress. New candidates wait for the next batch."""
        with self.db.write() as db:
            rows = db.execute(
                """SELECT c.id AS candidate_id,j.id AS job_id,j.status AS job_status,o.id AS operation_id
                FROM candidates c
                JOIN acquisition_jobs j ON j.candidate_id=c.id
                LEFT JOIN ingest_operations o ON o.job_id=j.id
                WHERE c.status IN ('accepted')
                  AND (o.phase IS NULL OR o.phase NOT IN ('verified'))
                  AND (j.status IN ('pending','retry_wait','fulltext_acquired')
                       OR o.phase IN ('staged','uploaded','parse_unknown','stopped','failed'))
                ORDER BY c.priority DESC,c.id LIMIT ?""",
                (limit,),
            ).fetchall()
            if not rows:
                return None
            batch = "bat_" + uuid4().hex
            db.execute("INSERT INTO batches(id,status) VALUES (?, 'frozen')", (batch,))
            db.executemany(
                "INSERT INTO batch_items(batch_id,candidate_id,operation_id,status) VALUES (?,?,?,'queued')",
                ((batch, row["candidate_id"], row["operation_id"]) for row in rows),
            )
            return batch, rows

    def _step_until_settled(self, operation_id):
        status = self.ingestion.step(operation_id)
        for _ in range(self.max_steps):
            if status in ("verified", "failed"):
                return status
            self._sleep(self.poll_seconds)
            status = self.ingestion.step(operation_id)
        return "timeout"

    def _advance(self, row):
        job = row["job_status"]
        if job in ("pending", "retry_wait"):
            result = self.acquisition.run_once(row["job_id"])
            if not result:
                return "job_not_ready", None
            job = result["status"]
            if job != "fulltext_acquired":
                return job, None
        if job != "fulltext_acquired":
            return job, row["operation_id"]
        if self.ingestion is None:
            return "awaiting_ingest", None
        operation = row["operation_id"]
        try:
            if not operation:
                operation = self.ingestion.stage(row["job_id"])
            return self._step_until_settled(operation), operation
        except (ValueError, RuntimeError) as exc:
            return "error: " + str(exc)[:120], operation

    def run(self, limit=20, publish=True):
        frozen = self._freeze(limit)
        if not frozen:
            return {"batch_id": None, "status": "empty", "counts": {}, "release_id": None}
        batch, rows = frozen
        counts, verified, results = {}, [], []
        for row in rows:
            try:
                status, operation = self._advance(row)
            except Exception as exc:  # noqa: BLE001 - one item must never abort the batch
                status, operation = "error: " + str(exc)[:120], row["operation_id"]
            counts[status.split(":", 1)[0]] = counts.get(status.split(":", 1)[0], 0) + 1
            if status == "verified" and operation:
                verified.append(operation)
            results.append({"candidate_id": row["candidate_id"], "status": status, "operation_id": operation})
            with self.db.write() as db:
                db.execute(
                    "UPDATE batch_items SET status=?,operation_id=? WHERE batch_id=? AND candidate_id=?",
                    (status, operation, batch, row["candidate_id"]),
                )
        release, publish_error = None, None
        if publish and verified:
            try:
                release = self.publication.publish(verified)
            except ValueError as exc:
                publish_error = str(exc)[:200]
        settled = counts.get("verified", 0) + counts.get("published", 0)
        if settled == len(rows) and release:
            status = "published"
        elif settled:
            status = "partial"
        elif counts.get("core_duplicate", 0) == len(rows):
            # Everything was already in the authoritative corpus: nothing to publish, nothing wrong.
            status = "noop"
        else:
            status = "failed"
        detail = {"counts": counts, "items": results, "publish_error": publish_error}
        with self.db.write() as db:
            db.execute(
                "UPDATE batches SET status=?,finished_at=?,release_id=?,detail=? WHERE id=?",
                (status, int(time()), release, json.dumps(detail), batch),
            )
        return {
            "batch_id": batch,
            "status": status,
            "counts": counts,
            "release_id": release,
            "publish_error": publish_error,
        }
