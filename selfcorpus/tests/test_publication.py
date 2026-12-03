from unittest.mock import Mock

import pytest
from test_acquisition import setup_case

from corpus.db import Database
from corpus.ingestion import Ingestion
from corpus.publication import Publication
from corpus.ragflow import OutcomeUnknown


def seed(db, operations):
    with db.write() as conn:
        job_id = conn.execute("SELECT id FROM acquisition_jobs LIMIT 1").fetchone()[0]
        for op, doc, phase in operations:
            conn.execute(
                """INSERT INTO ingest_operations(id,job_id,dataset_id,artifact_sha,doi,title,remote_name,phase,document_id)
                VALUES (?,?,?,?,?,?,?,?,?)""",
                (op, job_id, "evolved", "a" * 64, "10.1000/" + op, op, op + ".xml", phase, doc),
            )


def test_release_visibility_rollback_and_revocation(tmp_path):
    db, _, _ = setup_case(tmp_path)
    seed(db, [("first", "doc1", "verified"), ("second", "doc2", "verified"), ("third", "doc3", "uploaded")])
    pub = Publication(db, "evolved")
    assert pub.manifest()["documents"] == []
    first = pub.publish(["first"])
    with pytest.raises(ValueError, match="eligible"):
        pub.publish(["second", "third"])
    assert pub.manifest()["release_id"] == first
    second = pub.publish(["second"])
    assert pub.publish(["second"]) == second
    assert {d["document_id"] for d in pub.manifest()["documents"]} == {"doc1", "doc2"}
    pub.revoke("10.1000/first", "rights withdrawn")
    assert pub.rollback(second, "verification") == first
    assert pub.manifest()["documents"] == []
    with pytest.raises(ValueError, match="changed"):
        pub.rollback(second, "stale operator action")


def test_unknown_upload_reconciles_without_resending(tmp_path):
    from hashlib import sha256

    db, _, _ = setup_case(tmp_path)
    temp = tmp_path / "temp"
    temp.mkdir()
    content = b"<article/>"
    digest = sha256(content).hexdigest()
    (temp / (digest + ".xml")).write_bytes(content)
    seed(db, [("first", None, "staged")])
    with db.write() as conn:
        conn.execute("UPDATE ingest_operations SET artifact_sha=? WHERE id='first'", (digest,))
    rag = Mock()
    rag.find_document.side_effect = [None, None, {"name": "first.xml", "id": "doc1", "run": "UNSTART"}]
    rag.upload.side_effect = OutcomeUnknown("timeout")
    ingest = Ingestion(db, rag, "evolved", core_dataset="core")
    assert ingest.step("first", xml_supported=True) == "upload_unknown"
    assert ingest.step("first", xml_supported=True) == "upload_unknown"
    assert ingest.step("first", xml_supported=True) == "uploaded"
    rag.upload.assert_called_once()


def test_ingest_cannot_target_core(tmp_path):
    with pytest.raises(ValueError, match="distinct"):
        Ingestion(Database(tmp_path / "test.sqlite"), Mock(), "core", core_dataset="core")
