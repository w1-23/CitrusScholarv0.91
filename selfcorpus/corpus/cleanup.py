"""Remove only verified local copies still covered by the effective release."""

import json
import re
from time import time

from .db import Database


class Cleanup:
    def __init__(self, db: Database):
        self.db = db

    def run(self, *, now=None, dry_run=True):
        cutoff = int(time() if now is None else now) - 7 * 86400
        with self.db.write() as conn:
            # Use the active snapshot's time. A more recent publication delays cleanup conservatively.
            rows = conn.execute(
                """SELECT DISTINCT o.artifact_sha,o.remote_name,j.detail
                FROM active_release a JOIN releases r ON r.id=a.release_id
                JOIN release_documents d ON d.release_id=r.id
                JOIN ingest_operations o ON o.id=d.operation_id AND o.dataset_id=r.dataset_id
                JOIN acquisition_jobs j ON j.id=o.job_id
                WHERE d.published_at<=? AND o.phase='verified' AND j.status='fulltext_acquired'
                  AND o.document_id IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM revocations x WHERE x.doi=o.doi)
                  AND NOT EXISTS (SELECT 1 FROM core_registry c WHERE c.doi=o.doi)
                  AND NOT EXISTS (SELECT 1 FROM ingest_operations other
                      WHERE other.artifact_sha=o.artifact_sha AND other.phase!='verified')
                  AND (SELECT count(*) FROM acquisition_jobs ref
                      WHERE json_extract(ref.detail,'$.content_hash')=o.artifact_sha)=1""",
                (cutoff,),
            ).fetchall()
            root = self.db.path.parent / "temp"
            if not root.is_dir() or root.is_symlink():
                return []
            matched = []
            for row in rows:
                detail = json.loads(row["detail"])
                filename = detail.get("artifact", "")
                if detail.get("rights") not in ("CC-BY-4.0", "CC0-1.0"):
                    continue
                if not re.fullmatch(r"[a-f0-9]{64}\.(xml|pdf)", filename):
                    continue
                if filename.split(".")[0] != row["artifact_sha"]:
                    continue
                path = root / filename
                if path.is_symlink() or not path.is_file():
                    continue
                if not dry_run:
                    path.unlink()
                    conn.execute(
                        "INSERT INTO publication_audit(action,target,reason) VALUES(?,?,?)",
                        ("cleanup", filename, "verified active release aged seven days"),
                    )
                matched.append(filename)
            return matched
