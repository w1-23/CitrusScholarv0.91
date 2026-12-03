import json
from hashlib import sha256
from unittest.mock import Mock

import httpx

from corpus.acquisition import Acquisition
from corpus.artifacts import AcquiredArticle
from corpus.candidates import Candidates
from corpus.contracts import CandidateEvent
from corpus.db import Database
from corpus.registry import replace_core_registry


def setup_case(tmp_path, doi="10.1000/novel", identity=None):
    db = Database(tmp_path / "state.sqlite")
    db.initialize()
    snapshot = tmp_path / "core.csv"
    snapshot.write_text("doi,title,year\n10.1000/core,Existing,2020\n")
    assert replace_core_registry(db, snapshot) == 1
    c = Candidates(db)
    result = c.submit(
        CandidateEvent.model_validate(
            {
                "event_id": "evt",
                "event_type": "source_read",
                "identity": identity or {"doi": doi},
                "usage": {"read": True, "read_scope": "abstract"},
            }
        )
    )
    return db, c, result["candidate_id"]


def test_core_dedup_skips_upstream(tmp_path):
    db, c, candidate = setup_case(tmp_path, "10.1000/core")
    provider = Mock()
    worker = Acquisition(db, provider)
    assert worker.run_once()["status"] == "core_duplicate"
    assert c.get(candidate)["acquisition_status"] == "core_duplicate"
    assert worker.run_once() is None
    provider.acquire.assert_not_called()


def test_artifact_and_provenance_are_durable(tmp_path):
    db, c, candidate = setup_case(tmp_path)
    xml = b"<article/>"
    digest = sha256(xml).hexdigest()
    provider = Mock()
    provider.acquire.return_value = AcquiredArticle(
        "10.1000/novel",
        "PMC123",
        "Novel article",
        "CC-BY-4.0",
        "https://creativecommons.org/licenses/by/4.0/",
        "https://example.org/xml",
        "CC BY 4.0",
        "2026-11-29T00:00:00Z",
        digest,
        xml,
    )
    assert Acquisition(db, provider).run_once()["status"] == "fulltext_acquired"
    assert (tmp_path / "temp" / (digest + ".xml")).read_bytes() == xml
    assert c.get(candidate)["acquisition_status"] == "fulltext_acquired"
    with db.connection() as conn:
        detail = json.loads(conn.execute("SELECT detail FROM acquisition_jobs").fetchone()[0])
    assert detail["rights"] == "CC-BY-4.0" and detail["artifact"] == digest + ".xml"
    assert "content" not in detail


def test_timeout_persists_retry_state_and_delay(tmp_path):
    db, c, candidate = setup_case(tmp_path)
    provider = Mock()
    provider.acquire.side_effect = httpx.ConnectTimeout("timeout")
    worker = Acquisition(db, provider)
    assert worker.run_once()["status"] == "retry_wait"
    assert c.get(candidate)["acquisition_status"] == "retry_wait"
    assert worker.run_once() is None
    provider.acquire.assert_called_once()


def test_title_only_candidate_is_enriched_before_download(tmp_path):
    from corpus.providers import Metadata

    db, _, _ = setup_case(tmp_path, identity={"title": "Some paper about citrus"})
    provider = Mock()
    provider.acquire.return_value = AcquiredArticle(
        "10.1000/found",
        "PMC1",
        "Some paper about citrus",
        "CC-BY-4.0",
        "https://creativecommons.org/licenses/by/4.0/",
        "https://example.org",
        "CC BY",
        "2026-11-29T00:00:00Z",
        sha256(b"x").hexdigest(),
        b"x",
        "xml",
        "application/xml",
    )
    resolver = Mock()
    resolver.resolve.return_value = Metadata(doi="10.1000/found", title="Some paper about citrus", year=2024)
    Acquisition(db, provider, resolver).run_once()
    assert provider.acquire.call_args[0][0].doi == "10.1000/found"


def test_conflicting_provider_metadata_is_quarantined(tmp_path):
    from corpus.providers import IdentityConflict

    db, c, candidate = setup_case(tmp_path)
    provider = Mock()
    resolver = Mock()
    resolver.resolve.side_effect = IdentityConflict("crossref disagrees")
    assert Acquisition(db, provider, resolver).run_once()["status"] == "quarantined"
    provider.acquire.assert_not_called()
    assert c.get(candidate)["acquisition_status"] == "quarantined"
