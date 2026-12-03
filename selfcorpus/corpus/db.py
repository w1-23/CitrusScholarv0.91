"""SQLite connections and single-writer transactions, shared by API and worker."""

import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS works (
    id TEXT PRIMARY KEY, identity_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'candidate',
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS identifiers (
    kind TEXT NOT NULL, value TEXT NOT NULL, work_id TEXT NOT NULL REFERENCES works(id),
    PRIMARY KEY(kind, value)
);
CREATE TABLE IF NOT EXISTS candidates (
    id TEXT PRIMARY KEY, work_id TEXT NOT NULL UNIQUE REFERENCES works(id),
    priority INTEGER NOT NULL CHECK(priority IN (0,1)),
    status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS acquisition_jobs (
    id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL UNIQUE REFERENCES candidates(id),
    status TEXT NOT NULL DEFAULT 'pending', next_at INTEGER NOT NULL DEFAULT (unixepoch()),
    attempts INTEGER NOT NULL DEFAULT 0, lease TEXT, lease_until INTEGER, detail TEXT
);
CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, candidate_id TEXT NOT NULL REFERENCES candidates(id),
    payload TEXT NOT NULL, response TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS core_registry (
    doi TEXT PRIMARY KEY, title TEXT NOT NULL, year INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_by_schedule ON acquisition_jobs(status, next_at);
CREATE TABLE IF NOT EXISTS ingest_operations (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES acquisition_jobs(id),
    dataset_id TEXT NOT NULL, artifact_sha TEXT NOT NULL, doi TEXT NOT NULL, title TEXT NOT NULL,
    remote_name TEXT NOT NULL, phase TEXT NOT NULL, document_id TEXT,
    UNIQUE(dataset_id, doi), UNIQUE(dataset_id, remote_name), UNIQUE(dataset_id, document_id)
);
CREATE TABLE IF NOT EXISTS releases (
    id TEXT PRIMARY KEY, previous_id TEXT REFERENCES releases(id), dataset_id TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS release_documents (
    release_id TEXT NOT NULL REFERENCES releases(id),
    operation_id TEXT NOT NULL REFERENCES ingest_operations(id),
    published_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY(release_id, operation_id)
);
CREATE TABLE IF NOT EXISTS active_release (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), release_id TEXT REFERENCES releases(id)
);
INSERT OR IGNORE INTO active_release VALUES (1,NULL);
CREATE TABLE IF NOT EXISTS revocations (
    doi TEXT PRIMARY KEY, reason TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY, status TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()), finished_at INTEGER,
    release_id TEXT, detail TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS batch_items (
    batch_id TEXT NOT NULL REFERENCES batches(id), candidate_id TEXT NOT NULL,
    operation_id TEXT, status TEXT NOT NULL, detail TEXT,
    PRIMARY KEY(batch_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS metadata_records (
    work_id TEXT PRIMARY KEY REFERENCES works(id), doi TEXT UNIQUE,
    title TEXT NOT NULL, authors TEXT NOT NULL DEFAULT '[]', journal TEXT, year INTEGER,
    abstract TEXT, source TEXT, document_id TEXT, dataset_id TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS publication_audit (
    id INTEGER PRIMARY KEY, action TEXT NOT NULL, target TEXT NOT NULL, reason TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS provider_state (
    provider TEXT PRIMARY KEY, day_utc TEXT NOT NULL,
    files_today INTEGER NOT NULL DEFAULT 0, usd_today REAL NOT NULL DEFAULT 0,
    inflight_reserved INTEGER NOT NULL DEFAULT 0, reset_at INTEGER NOT NULL,
    circuit_open_until INTEGER, failures INTEGER NOT NULL DEFAULT 0,
    last_request_at REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS provider_runs (
    id INTEGER PRIMARY KEY, provider TEXT NOT NULL, request_kind TEXT NOT NULL,
    work_id TEXT, ok INTEGER NOT NULL, http_status INTEGER, ms INTEGER, bytes INTEGER,
    usd_cost REAL NOT NULL DEFAULT 0, retry_after INTEGER, day_utc TEXT NOT NULL,
    error TEXT, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS versions (
    id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id),
    version_type TEXT NOT NULL, doi TEXT, pmid TEXT, pmcid TEXT, openalex_id TEXT,
    title TEXT, year INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS fulltext_locations (
    location_id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id),
    version_id TEXT REFERENCES versions(id), provider TEXT NOT NULL,
    canonical_url TEXT NOT NULL, format TEXT, version_type TEXT, license_hint TEXT,
    evidence_url TEXT, status TEXT NOT NULL DEFAULT 'candidate',
    discovered_at INTEGER NOT NULL DEFAULT (unixepoch()), last_checked_at INTEGER,
    UNIQUE(work_id, provider, canonical_url)
);
CREATE TABLE IF NOT EXISTS acquisition_attempts (
    attempt_id TEXT PRIMARY KEY, location_id TEXT REFERENCES fulltext_locations(location_id),
    work_id TEXT NOT NULL REFERENCES works(id), started_at INTEGER NOT NULL DEFAULT (unixepoch()),
    finished_at INTEGER, outcome TEXT NOT NULL, http_status INTEGER, error_code TEXT,
    bytes INTEGER, retry_after INTEGER, artifact_id TEXT
);
CREATE TABLE IF NOT EXISTS artifacts (
    artifact_id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id),
    version_id TEXT REFERENCES versions(id), sha256 TEXT NOT NULL, extension TEXT NOT NULL,
    mime TEXT, bytes INTEGER NOT NULL, source_url TEXT NOT NULL, provider TEXT NOT NULL,
    fetched_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS artifacts_by_sha ON artifacts(sha256);
CREATE TABLE IF NOT EXISTS license_evidence (
    evidence_id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    license_uri TEXT, license_version TEXT, applies_to_version TEXT, evidence_url TEXT,
    evidence_kind TEXT NOT NULL, verdict TEXT NOT NULL,
    verified_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS normalization_runs (
    run_id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    work_id TEXT NOT NULL REFERENCES works(id), parser TEXT NOT NULL, parser_version TEXT NOT NULL,
    raw_sha TEXT NOT NULL, output_sha TEXT NOT NULL, quality_json TEXT NOT NULL DEFAULT '{}',
    warnings TEXT NOT NULL DEFAULT '[]', output_path TEXT, status TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS ragflow_documents (
    document_id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL,
    op_id TEXT NOT NULL REFERENCES ingest_operations(id),
    run_id TEXT REFERENCES normalization_runs(run_id), chunk_count INTEGER,
    run_status TEXT, verified_at INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
"""


class Database:
    def __init__(self, path: Path):
        self.path = Path(path)

    def initialize(self):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with self.connection() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)
            columns = {row[1] for row in db.execute("PRAGMA table_info(release_documents)")}
            info = {row[1]: row for row in db.execute("PRAGMA table_info(metadata_records)")}
            if info.get("doi") and info["doi"][3]:  # notnull=1 -> rebuild without it
                db.executescript(
                    """CREATE TABLE metadata_records_new (
                           work_id TEXT PRIMARY KEY REFERENCES works(id), doi TEXT UNIQUE,
                           title TEXT NOT NULL, authors TEXT NOT NULL DEFAULT '[]', journal TEXT, year INTEGER,
                           abstract TEXT, source TEXT, document_id TEXT, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
                           dataset_id TEXT);
                       INSERT INTO metadata_records_new(work_id,doi,title,authors,journal,year,abstract,source,
                           document_id,created_at,dataset_id)
                       SELECT work_id, NULLIF(doi,''),title,authors,journal,year,abstract,source,
                           document_id,created_at,dataset_id FROM metadata_records;
                       DROP TABLE metadata_records;
                       ALTER TABLE metadata_records_new RENAME TO metadata_records;"""
                )
            meta_columns = {row[1] for row in db.execute("PRAGMA table_info(metadata_records)")}
            if "dataset_id" not in meta_columns:
                db.execute("ALTER TABLE metadata_records ADD COLUMN dataset_id TEXT")
            op_columns = {row[1] for row in db.execute("PRAGMA table_info(ingest_operations)")}
            if "normalization_id" not in op_columns:
                db.execute("ALTER TABLE ingest_operations ADD COLUMN normalization_id TEXT")
            if "published_at" not in columns:
                db.execute("ALTER TABLE release_documents ADD COLUMN published_at INTEGER NOT NULL DEFAULT 0")
                db.execute(
                    """UPDATE release_documents SET published_at=(
                       SELECT created_at FROM releases WHERE releases.id=release_documents.release_id)"""
                )

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.path, isolation_level=None, timeout=8)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            yield db
        finally:
            db.close()

    @contextmanager
    def write(self):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
                db.commit()
            except BaseException:
                db.rollback()
                raise
