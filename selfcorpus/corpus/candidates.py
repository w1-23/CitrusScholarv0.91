"""Candidate intake, exact identifier linkage and priority escalation."""

import hashlib
import json
from uuid import uuid4

from .contracts import CandidateEvent
from .db import Database

KEYS = ("doi", "pmid", "pmcid", "openalex_id", "semantic_scholar_id")


class Conflict(Exception):
    pass


def _id(prefix):
    return prefix + "_" + uuid4().hex


class Candidates:
    def __init__(self, db: Database):
        self.db = db

    def submit(self, event: CandidateEvent):
        body = json.dumps(event.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
        fingerprint = hashlib.sha256(body.encode()).hexdigest()
        identity = event.identity.model_dump(exclude_defaults=True)
        keys = {kind: identity[kind] for kind in KEYS if kind in identity}
        with self.db.write() as db:
            prior = db.execute(
                "SELECT fingerprint, response FROM events WHERE id=?", (event.event_id,)
            ).fetchone()
            if prior:
                if prior["fingerprint"] != fingerprint:
                    raise Conflict("idempotency_key_reused")
                return json.loads(prior["response"])
            owners = set()
            for kind, value in keys.items():
                row = db.execute(
                    "SELECT work_id FROM identifiers WHERE kind=? AND value=?", (kind, value)
                ).fetchone()
                if row:
                    owners.add(row["work_id"])
            owner = next(iter(owners)) if len(owners) == 1 else None
            existing = (
                db.execute("SELECT identity_json FROM works WHERE id=?", (owner,)).fetchone()
                if owner
                else None
            )
            old = json.loads(existing["identity_json"]) if existing else {}
            conflict = len(owners) > 1 or any(
                kind in old and old[kind] != value for kind, value in keys.items()
            )
            if conflict:
                owner = None
                old = {}
            work = owner or _id("work")
            merged = identity | old
            if owner:
                db.execute("UPDATE works SET identity_json=? WHERE id=?", (json.dumps(merged), work))
            else:
                db.execute("INSERT INTO works(id,identity_json) VALUES (?,?)", (work, json.dumps(merged)))
            if not conflict:
                for kind, value in keys.items():
                    db.execute("INSERT OR IGNORE INTO identifiers VALUES (?,?,?)", (kind, value, work))
            priority = int(event.effective_priority == "high")
            status = (
                "identity_review"
                if conflict
                else ("discovered" if event.event_type == "source_discovered" else "accepted")
            )
            db.execute(
                """INSERT INTO candidates VALUES (?,?,?,?) ON CONFLICT(work_id) DO UPDATE SET
                          priority=MAX(candidates.priority,excluded.priority),
                          status=CASE WHEN candidates.status='discovered' THEN excluded.status ELSE candidates.status END""",
                (_id("cand"), work, priority, status),
            )
            cand = db.execute("SELECT id,status FROM candidates WHERE work_id=?", (work,)).fetchone()
            job_id = None
            if status == "accepted":
                db.execute(
                    "INSERT OR IGNORE INTO acquisition_jobs(id,candidate_id) VALUES (?,?)",
                    (_id("job"), cand["id"]),
                )
                job_id = db.execute(
                    "SELECT id FROM acquisition_jobs WHERE candidate_id=?", (cand["id"],)
                ).fetchone()["id"]
            response = {"candidate_id": cand["id"], "status": cand["status"], "acquisition_job_id": job_id}
            db.execute(
                "INSERT INTO events(id,fingerprint,candidate_id,payload,response) VALUES (?,?,?,?,?)",
                (event.event_id, fingerprint, cand["id"], body, json.dumps(response)),
            )
            return response

    def get(self, candidate_id):
        with self.db.connection() as db:
            row = db.execute(
                """SELECT c.id AS candidate_id,c.work_id,c.status,c.priority,
                j.id AS acquisition_job_id,j.status AS acquisition_status
                FROM candidates c LEFT JOIN acquisition_jobs j ON j.candidate_id=c.id WHERE c.id=?""",
                (candidate_id,),
            ).fetchone()
            return dict(row) | {"priority": "high" if row["priority"] else "normal"} if row else None
