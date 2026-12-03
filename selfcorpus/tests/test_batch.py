import json

from corpus.batch import Cycle
from corpus.candidates import Candidates
from corpus.contracts import CandidateEvent
from corpus.db import Database
from corpus.registry import replace_core_registry


def seed(tmp_path, dois):
    db = Database(tmp_path / "state.sqlite")
    db.initialize()
    snapshot = tmp_path / "core.csv"
    snapshot.write_text("doi,title,year\n10.1000/core,Existing,2020\n")
    replace_core_registry(db, snapshot)
    c = Candidates(db)
    ids = {}
    for doi in dois:
        result = c.submit(
            CandidateEvent.model_validate(
                {
                    "event_id": "evt-" + doi.replace(".", "-").replace("/", "-"),
                    "event_type": "source_read",
                    "identity": {"doi": doi},
                    "usage": {"read": True, "read_scope": "abstract"},
                }
            )
        )
        ids[doi] = result
    return db, ids


def job_id(db, candidate_id):
    with db.connection() as conn:
        return conn.execute(
            "SELECT id FROM acquisition_jobs WHERE candidate_id=?", (candidate_id,)
        ).fetchone()[0]


def add_operation(db, job, op, phase):
    with db.write() as conn:
        conn.execute(
            """INSERT INTO ingest_operations(id,job_id,dataset_id,artifact_sha,doi,title,remote_name,phase,document_id)
            VALUES (?,?,?,?,?,?,?,?,?)""",
            (op, job, "evolved", "a" * 64, "10.1000/" + op, op, op + ".pdf", phase, "doc-" + op),
        )


class FakeAcquisition:
    def __init__(self, statuses):
        self.statuses = statuses
        self.calls = []

    def run_once(self, job_id=None):
        self.calls.append(job_id)
        return {"job_id": job_id, "status": self.statuses.get(job_id, "failed")}


class FakeIngestion:
    def __init__(self, steps, stage_result="op-staged"):
        self.steps = list(steps)
        self.stage_result = stage_result
        self.staged = []

    def stage(self, job):
        self.staged.append(job)
        return self.stage_result

    def step(self, op):
        return self.steps.pop(0) if self.steps else "uploaded"


class FakePublication:
    def __init__(self, release="rel-test", error=None):
        self.release = release
        self.error = error
        self.published = []

    def publish(self, ops):
        self.published.append(list(ops))
        if self.error:
            raise ValueError(self.error)
        return self.release


def test_partial_success_publishes_only_verified(tmp_path):
    db, ids = seed(tmp_path, ["10.1000/a", "10.1000/b"])
    a, b = ids["10.1000/a"], ids["10.1000/b"]
    with db.write() as conn:
        conn.execute(
            "UPDATE acquisition_jobs SET status='fulltext_acquired' WHERE candidate_id=?",
            (b["candidate_id"],),
        )
    add_operation(db, b["acquisition_job_id"], "op-ok", "staged")
    acquisition = FakeAcquisition({job_id(db, a["candidate_id"]): "quarantined"})
    publication = FakePublication("rel-1")
    cycle = Cycle(
        db,
        acquisition,
        FakeIngestion(["uploaded", "verified"]),
        publication,
        sleeper=lambda _s: None,
        poll_seconds=0,
    )
    result = cycle.run(limit=10)
    assert result["status"] == "partial"
    assert result["release_id"] == "rel-1"
    assert result["counts"] == {"quarantined": 1, "verified": 1}
    assert publication.published == [["op-ok"]]
    assert acquisition.calls == [a["acquisition_job_id"]]


def test_empty_cycle_is_a_noop(tmp_path):
    db, _ = seed(tmp_path, [])
    publication = FakePublication()
    result = Cycle(db, FakeAcquisition({}), FakeIngestion([]), publication).run()
    assert result == {"batch_id": None, "status": "empty", "counts": {}, "release_id": None}
    assert publication.published == []


def test_publish_failure_keeps_items_recorded(tmp_path):
    db, ids = seed(tmp_path, ["10.1000/c"])
    entry = ids["10.1000/c"]
    with db.write() as conn:
        conn.execute(
            "UPDATE acquisition_jobs SET status='fulltext_acquired' WHERE candidate_id=?",
            (entry["candidate_id"],),
        )
    add_operation(db, entry["acquisition_job_id"], "op-c", "staged")
    publication = FakePublication(error="operation is not eligible")
    cycle = Cycle(
        db,
        FakeAcquisition({}),
        FakeIngestion(["verified"]),
        publication,
        sleeper=lambda _s: None,
        poll_seconds=0,
    )
    result = cycle.run()
    assert result["status"] == "partial" and result["release_id"] is None
    assert "not eligible" in result["publish_error"]
    with db.connection() as conn:
        batch = conn.execute("SELECT status,detail FROM batches").fetchone()
        assert batch["status"] == "partial"
        assert json.loads(batch["detail"])["items"][0]["status"] == "verified"


def test_verified_work_is_not_frozen_again(tmp_path):
    db, ids = seed(tmp_path, ["10.1000/d"])
    entry = ids["10.1000/d"]
    with db.write() as conn:
        conn.execute(
            "UPDATE acquisition_jobs SET status='fulltext_acquired' WHERE candidate_id=?",
            (entry["candidate_id"],),
        )
    add_operation(db, entry["acquisition_job_id"], "op-d", "verified")
    result = Cycle(db, FakeAcquisition({}), FakeIngestion(["verified"]), FakePublication()).run()
    assert result["status"] == "empty"


def test_timeout_marks_the_batch_failed_without_publishing(tmp_path):
    db, ids = seed(tmp_path, ["10.1000/e"])
    entry = ids["10.1000/e"]
    with db.write() as conn:
        conn.execute(
            "UPDATE acquisition_jobs SET status='fulltext_acquired' WHERE candidate_id=?",
            (entry["candidate_id"],),
        )
    add_operation(db, entry["acquisition_job_id"], "op-e", "uploaded")
    publication = FakePublication()
    cycle = Cycle(
        db,
        FakeAcquisition({}),
        FakeIngestion([]),
        publication,
        sleeper=lambda _s: None,
        poll_seconds=0,
        max_steps=2,
    )
    result = cycle.run()
    assert result["counts"] == {"timeout": 1}
    assert result["status"] == "failed"
    assert publication.published == []


def test_core_duplicates_only_is_a_noop_not_a_failure(tmp_path):
    db, ids = seed(tmp_path, ["10.1000/f"])
    entry = ids["10.1000/f"]
    acquisition = FakeAcquisition({entry["acquisition_job_id"]: "core_duplicate"})
    result = Cycle(db, acquisition, FakeIngestion([]), FakePublication()).run()
    assert result["status"] == "noop" and result["release_id"] is None
