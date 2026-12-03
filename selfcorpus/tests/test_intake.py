import sqlite3

from fastapi.testclient import TestClient

from corpus.api import create_app
from corpus.db import Database

TOKEN = "test-only-token-xxxxxxxxxxxxxxxxxx"
PATH = "/corpus/v1/candidates"


def send(client, event_id, kind="source_read", identity=None, **extra):
    usage = (
        {"read": True, "read_scope": "abstract"}
        if kind == "source_read"
        else {"cited": True}
        if kind == "source_cited"
        else {}
    )
    return client.post(
        PATH,
        headers={"Authorization": "Bearer " + TOKEN, "Idempotency-Key": event_id},
        json={
            "event_id": event_id,
            "event_type": kind,
            "usage": usage,
            "identity": identity or {"doi": "https://doi.org/10.1000/Example"},
            **extra,
        },
    )


def test_intake_idempotency_and_escalation(tmp_path):
    db = Database(tmp_path / "state.sqlite")
    with TestClient(create_app(db, TOKEN)) as client:
        disc = send(client, "discover", "source_discovered")
        assert disc.status_code == 202
        assert disc.json()["acquisition_job_id"] is None
        read = send(client, "read")
        assert read.status_code == 202 and read.json()["acquisition_job_id"]
        assert read.json()["candidate_id"] == disc.json()["candidate_id"]
        assert send(client, "read").json() == read.json()
        assert send(client, "read", identity={"doi": "10.1000/other"}).status_code == 409
        cite = send(client, "cite", "source_cited")
        assert cite.json() == read.json()
        endpoint = PATH + "/" + cite.json()["candidate_id"]
        assert client.get(endpoint).status_code == 401
        assert client.get(endpoint, headers={"Authorization": "Bearer " + TOKEN}).json()["priority"] == "high"
    with sqlite3.connect(db.path) as conn:
        assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
        assert conn.execute("SELECT count(*) FROM acquisition_jobs").fetchone()[0] == 1


def test_privacy_and_conflicting_exact_identity(tmp_path):
    db = Database(tmp_path / "state.sqlite")
    with TestClient(create_app(db, TOKEN)) as client:
        private = send(client, "private", conversation="sensitive content")
        assert private.status_code == 422 and "sensitive content" not in private.text
        title = send(
            client,
            "title",
            identity={"title": "A title without any identifier"},
            research_context={"topic": "private topic"},
        )
        assert title.status_code == 202
        a = send(client, "a", identity={"doi": "10.1000/a", "pmcid": "PMC100"})
        b = send(client, "b", identity={"doi": "10.1000/b", "pmcid": "PMC100"})
        assert a.json()["candidate_id"] != b.json()["candidate_id"]
        assert b.json()["status"] == "identity_review" and not b.json()["acquisition_job_id"]
    with sqlite3.connect(db.path) as conn:
        assert (
            conn.execute("SELECT payload FROM events WHERE id='title'").fetchone()[0].find("private topic")
            == -1
        )


def test_status_endpoint_requires_auth(tmp_path):
    db = Database(tmp_path / "state.sqlite")
    with TestClient(create_app(db, TOKEN)) as client:
        assert client.get("/corpus/v1/status").status_code == 401
        body = client.get("/corpus/v1/status", headers={"Authorization": "Bearer " + TOKEN}).json()
        assert "acquisition" in body and "active_release" in body
