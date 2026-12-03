import json
from hashlib import sha256
from time import time

from corpus.cleanup import Cleanup
from corpus.db import Database
from corpus.publication import Publication


def seed(db, tmp_path, *, doi, phase="verified", published_age=8 * 86400, revoked=False, publish=True):
    content = b"%PDF-test " + doi.encode()
    digest = sha256(content).hexdigest()
    temp = tmp_path / "temp"
    temp.mkdir(exist_ok=True)
    (temp / f"{digest}.pdf").write_bytes(content)
    detail = {
        "doi": doi,
        "title": doi,
        "content_hash": digest,
        "artifact": f"{digest}.pdf",
        "rights": "CC-BY-4.0",
    }
    op = "op" + doi
    with db.write() as conn:
        conn.execute("INSERT INTO works(id,identity_json) VALUES (?,?)", (doi, "{}"))
        conn.execute("INSERT INTO candidates VALUES (?,?,?,?)", ("cand" + doi, doi, 0, "accepted"))
        conn.execute(
            "INSERT INTO acquisition_jobs(id,candidate_id,status,detail) VALUES (?,?,?,?)",
            ("job" + doi, "cand" + doi, "fulltext_acquired", json.dumps(detail)),
        )
        conn.execute(
            """INSERT INTO ingest_operations(id,job_id,dataset_id,artifact_sha,doi,title,remote_name,phase,document_id)
            VALUES (?,?,?,?,?,?,?,?,?)""",
            (
                op,
                "job" + doi,
                "evolved",
                digest,
                doi,
                doi,
                op + ".pdf",
                phase,
                "doc" + doi if publish else None,
            ),
        )
    if publish:
        Publication(db, "evolved").publish([op])
        if revoked:
            Publication(db, "evolved").revoke(doi, "license withdrawn")
        with db.write() as conn:
            conn.execute(
                "UPDATE release_documents SET published_at=? WHERE operation_id=?",
                (int(time()) - published_age, op),
            )
    return digest, op


def test_only_verified_aged_and_still_published_copies_are_removed(tmp_path):
    db = Database(tmp_path / "state.sqlite")
    db.initialize()
    with db.write() as conn:
        conn.execute("INSERT INTO core_registry VALUES ('10.1/core','Core',2020)")
    aged, _ = seed(db, tmp_path, doi="10.1/aged")
    fresh, _ = seed(db, tmp_path, doi="10.1/fresh", published_age=86400)
    revoked, _ = seed(db, tmp_path, doi="10.1/revoked", revoked=True)
    unpublished, _ = seed(db, tmp_path, doi="10.1/unpublished", phase="uploaded", publish=False)

    temp = tmp_path / "temp"
    cleanup = Cleanup(db)
    assert cleanup.run(dry_run=True) == [f"{aged}.pdf"]
    assert len(list(temp.glob("*.pdf"))) == 4
    assert cleanup.run(dry_run=False) == [f"{aged}.pdf"]
    assert sorted(p.name for p in temp.glob("*.pdf")) == sorted(
        f"{digest}.pdf" for digest in (fresh, revoked, unpublished)
    )


def test_shared_artifact_blocks_cleanup(tmp_path):
    db = Database(tmp_path / "state.sqlite")
    db.initialize()
    aged, _unused = seed(db, tmp_path, doi="10.1/aged")
    with db.write() as conn:
        conn.execute("INSERT INTO works(id,identity_json) VALUES ('10.1/sibling','{}')")
        conn.execute("INSERT INTO candidates VALUES ('cand-sibling','10.1/sibling',0,'accepted')")
        conn.execute(
            """INSERT INTO acquisition_jobs(id,candidate_id,status,detail) VALUES ('job-sibling','cand-sibling','pending','{}')"""
        )
        conn.execute(
            """INSERT INTO ingest_operations(id,job_id,dataset_id,artifact_sha,doi,title,remote_name,phase)
            VALUES ('op-sibling','job-sibling','evolved',?,'10.1/sibling','sibling','op-sibling.pdf','uploaded')""",
            (aged,),
        )
    assert Cleanup(db).run(dry_run=False) == []
    assert (tmp_path / "temp" / f"{aged}.pdf").is_file()
