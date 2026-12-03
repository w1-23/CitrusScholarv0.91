"""One durable acquisition step. No RAGFlow mutations or automatic publication."""

import json
import os
import tempfile
from dataclasses import asdict
from pathlib import Path
from time import time
from uuid import uuid4

import httpx

from .artifacts import ReviewRequired
from .contracts import Identity
from .db import Database
from .providers import IdentityConflict


def _store(root: Path, sha: str, extension: str, content: bytes):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    fname = root / f"{sha}.{extension}"
    with tempfile.NamedTemporaryFile(dir=root, prefix=".pending-", delete=False) as f:
        draft = Path(f.name)
        try:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
            f.close()
            draft.replace(fname)
        finally:
            draft.unlink(missing_ok=True)
    return fname.name


class Acquisition:
    def __init__(self, db: Database, provider, resolver=None):
        self.db = db
        self.provider = provider
        self.resolver = resolver

    def _claim(self, job_id=None):
        now, lease = int(time()), uuid4().hex
        with self.db.write() as db:
            # An empty registry is not evidence that a candidate is novel.
            if not db.execute("SELECT 1 FROM core_registry LIMIT 1").fetchone():
                raise RuntimeError("import a Core metadata snapshot before processing candidates")
            sql = """SELECT j.id,j.attempts,w.identity_json
                FROM acquisition_jobs j JOIN candidates c ON c.id=j.candidate_id
                JOIN works w ON w.id=c.work_id
                WHERE ((j.status IN ('pending','retry_wait') AND j.next_at<=?)
                   OR (j.status='running' AND j.lease_until<=?))"""
            params = [now, now]
            if job_id:
                sql += " AND j.id=?"
                params.append(job_id)
            sql += " ORDER BY c.priority DESC,j.next_at,j.id LIMIT 1"
            row = db.execute(sql, params).fetchone()
            if row:
                db.execute(
                    """UPDATE acquisition_jobs SET status='running',attempts=attempts+1,lease=?,lease_until=?
                            WHERE id=?""",
                    (lease, now + 900, row["id"]),
                )
                return row, lease
        return None

    def _enrich(self, identity: Identity):
        """Fill missing identifiers before acquisition. Metadata outages never block a candidate."""
        if self.resolver is None:
            return identity, []
        from .providers import IdentityConflict, ProviderUnavailable

        try:
            merged = self.resolver.resolve(identity)
        except IdentityConflict:
            raise
        except ProviderUnavailable:
            return identity, []
        data = {
            "doi": merged.doi,
            "pmid": merged.pmid,
            "pmcid": merged.pmcid,
            "openalex_id": merged.openalex_id,
            "semantic_scholar_id": merged.semantic_scholar_id,
            "title": merged.title or identity.title,
            "publication_year": merged.year or identity.publication_year,
        }
        return Identity.model_validate({k: v for k, v in data.items() if v}), list(
            merged.alternate_dois or []
        )

    def _known_core(self, doi):
        if not doi:
            return False
        with self.db.connection() as db:
            return bool(db.execute("SELECT 1 FROM core_registry WHERE doi=?", (doi,)).fetchone())

    def _finish(self, job, lease, status, detail, *, retry_after=0):
        with self.db.write() as db:
            db.execute(
                """UPDATE acquisition_jobs SET status=?,detail=?,next_at=?,lease=NULL,lease_until=NULL
                          WHERE id=? AND lease=?""",
                (status, json.dumps(detail), int(time()) + retry_after, job, lease),
            )

    def run_once(self, job_id=None):
        claimed = self._claim(job_id)
        if not claimed:
            return None
        row, lease = claimed
        job, attempts = row["id"], row["attempts"] + 1
        identity = Identity.model_validate_json(row["identity_json"])
        status, detail, delay = "failed", {}, 0
        try:
            if attempts > 5:
                detail = {"reason": "retry_budget_exhausted"}
            elif self._known_core(identity.doi):
                status, detail = "core_duplicate", {"doi": identity.doi}
            else:
                identity, alternates = self._enrich(identity)
                article = self.provider.acquire(identity)
                if self._known_core(article.doi):
                    status, detail = "core_duplicate", {"doi": article.doi}
                else:
                    detail = asdict(article)
                    detail.pop("content")
                    if alternates:
                        detail["alternate_dois"] = alternates
                    detail["artifact"] = _store(
                        self.db.path.parent / "temp", article.content_hash, article.extension, article.content
                    )
                    status = "fulltext_acquired"
        except ReviewRequired as exc:
            status, detail = "quarantined", {"reason": str(exc)}
        except IdentityConflict as exc:
            status, detail = "quarantined", {"reason": "identity_conflict", "detail": str(exc)[:200]}
        except (httpx.RequestError, httpx.HTTPStatusError) as exc:
            response = exc.response if isinstance(exc, httpx.HTTPStatusError) else None
            code = response.status_code if response is not None else None
            detail = {"reason": "provider_http_error", "status_code": code}
            if attempts < 5 and (code in (None, 408, 429) or (code is not None and code >= 500)):
                delay = 30 * (2 ** (attempts - 1))
                retry_after = response.headers.get("retry-after", "") if response is not None else ""
                if retry_after.isdigit() and len(retry_after) < 10:
                    delay = max(delay, int(retry_after))
                status = "retry_wait"
        self._finish(job, lease, status, detail, retry_after=delay)
        return {"job_id": job, "status": status}
