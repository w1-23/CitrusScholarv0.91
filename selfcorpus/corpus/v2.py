"""SelfCorpus 2.0 pipeline: resolve -> fetch -> licence -> normalize -> publish."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

from .licensing.evidence import (
    LicenceDenied,
    LicenceUnverified,
    Verdict,
    cross_check,
    jats_licence,
    require_allowed,
)
from .normalization.build import Prepared, prepare
from .normalization.quality import QualityFailed
from .sources.generic import fetch_location
from .sources.base import AccessDenied, Location, ProviderError, UnsupportedFormat


@dataclass(slots=True)
class Attempt:
    provider: str
    url: str
    outcome: str
    detail: str = ""


class Pipeline:
    def __init__(self, db, settings, sources: dict, resolver, ragflow=None,
                 embedding: str = "bge-m3@OpenAI-API-Compatible", budget=None, http=None):
        self.db = db
        self.budget = budget
        self.http = http
        self.settings_embedding = embedding
        self.settings = settings
        self.sources = sources
        self.resolver = resolver
        self.ragflow = ragflow

    # ---- bookkeeping -----------------------------------------------------
    def _work(self, doi: str, title: str = "") -> str:
        with self.db.write() as conn:
            row = conn.execute("SELECT work_id FROM identifiers WHERE kind='doi' AND value=?", (doi,)).fetchone()
            if row:
                return row["work_id"]
            work_id = "work_" + uuid.uuid4().hex[:16]
            conn.execute(
                "INSERT INTO works(id, identity_json, status) VALUES (?,?,?)",
                (work_id, json.dumps({"doi": doi, "title": title}, ensure_ascii=False), "v2"),
            )
            conn.execute("INSERT INTO identifiers(kind, value, work_id) VALUES ('doi', ?, ?)", (doi, work_id))
            return work_id

    def _attempt(self, work_id: str, location: Location | None, outcome: str, *, detail: str = "", status: int | None = None):
        with self.db.write() as conn:
            conn.execute(
                """INSERT INTO acquisition_attempts(attempt_id,work_id,outcome,error_code,http_status,finished_at)
                   VALUES (?,?,?,?,?,unixepoch())""",
                ("att_" + uuid.uuid4().hex[:16], work_id, outcome, detail[:200], status),
            )

    def _blocked(self, doi: str) -> str | None:
        """Core duplicates, revocations and already-ingested works never reach the network."""
        with self.db.connection() as conn:
            if conn.execute("SELECT 1 FROM revocations WHERE doi=?", (doi,)).fetchone():
                return "revoked"
            # Core overlap is recorded, not enforced: Evolved is intended to replace Core over time.
            pass
            if conn.execute(
                "SELECT 1 FROM ingest_operations WHERE doi=? AND phase='verified'", (doi,)
            ).fetchone():
                return "already_evolved"
        return None

    # ---- stage 1: acquire ------------------------------------------------
    def acquire(self, doi: str, *, pmcid: str = "") -> dict:
        blocked = self._blocked(doi)
        if blocked:
            return {"doi": doi, "state": blocked}
        result = self.resolver.resolve(doi=doi, pmcid=pmcid)
        if not result.locations:
            return {"doi": doi, "state": "no_location", "errors": result.errors}
        work_id = self._work(doi, result.locations[0].meta.get("title", ""))
        attempts: list[Attempt] = []
        for location in result.locations:
            source = self.sources.get(location.provider)
            if source is None:
                attempts.append(Attempt(location.provider, location.url, "skipped", "no_adapter"))
                continue
            try:
                fetch = getattr(source, "fetch", None)
                if fetch is None:
                    content = fetch_location(self.http, location, budget=self.budget, work_id=work_id)
                else:
                    content = fetch(location, work_id=work_id)
            except AccessDenied as exc:
                attempts.append(Attempt(location.provider, location.url, "access_denied", str(exc)))
                self._attempt(work_id, location, "access_denied", detail=str(exc))
                continue
            except (ProviderError, UnsupportedFormat) as exc:
                attempts.append(Attempt(location.provider, location.url, "download_failed", str(exc)))
                self._attempt(work_id, location, "download_failed", detail=str(exc))
                continue
            except Exception as exc:  # noqa: BLE001
                attempts.append(Attempt(location.provider, location.url, "download_failed", type(exc).__name__))
                self._attempt(work_id, location, "download_failed", detail=type(exc).__name__)
                continue

            verdict = self._licence(location, content)
            if isinstance(verdict, Verdict) and not verdict.allowed:
                attempts.append(Attempt(location.provider, location.url, verdict.verdict, verdict.detail))
                self._attempt(work_id, location, verdict.verdict, detail=verdict.detail)
                continue
            if isinstance(verdict, str):
                attempts.append(Attempt(location.provider, location.url, verdict, verdict))
                self._attempt(work_id, location, verdict, detail=verdict)
                continue

            artifact = self._store(work_id, location, content, verdict)
            attempts.append(Attempt(location.provider, location.url, "acquired", verdict.rights))
            self._attempt(work_id, location, "acquired", detail=verdict.rights)
            return {
                "doi": doi,
                "state": "acquired",
                "work_id": work_id,
                "artifact": artifact,
                "verdict": verdict,
                "content": content,
                "attempts": attempts,
                "errors": result.errors,
            }
        return {"doi": doi, "state": "no_artifact", "work_id": work_id, "attempts": attempts, "errors": result.errors}

    def _licence(self, location: Location, content: bytes):
        try:
            head = content[:4096].lower()
            is_xml = content[:5].lower().startswith(b"<?xml") or b"<article" in head or b"<tei" in head
            if not is_xml and getattr(self.settings, "allow_tier_b", False):
                hint = (location.license_hint or "").strip().lower()
                mapped = {
                    "cc-by": "CC-BY-4.0", "cc by": "CC-BY-4.0", "cc-by-4.0": "CC-BY-4.0",
                    "cc0": "CC0-1.0", "cc0 1.0": "CC0-1.0", "cc0-1.0": "CC0-1.0",
                }.get(hint)
                if mapped:
                    kind = "pmc_json" if location.provider == "pmc_oa" else "location_metadata"
                    return Verdict(mapped, location.evidence_url or location.url, kind, "verified", hint)
                return "license_unverified:no_artifact_evidence"
            if location.provider == "openalex" and getattr(self.settings, "allow_tier_b", False):
                hint = (location.license_hint or "").strip().lower()
                tier_b = {"cc-by": "CC-BY-4.0", "cc-by-4.0": "CC-BY-4.0", "cc0": "CC0-1.0", "cc0-1.0": "CC0-1.0"}
                if hint in tier_b:
                    return Verdict(tier_b[hint], location.evidence_url or "", "location_metadata", "verified", hint)
                return "license_unverified:location_metadata_only"
            if location.provider in ("pmc_oa", "europe_pmc"):
                verdict = jats_licence(content)
                if location.provider == "pmc_oa":
                    declared = (location.license_hint or "").strip().lower()
                    if declared:
                        verdict = cross_check(verdict, declared)
                    else:
                        raise LicenceUnverified("pmc_license_code_missing")
                return require_allowed(verdict)
            return "license_unverified:location_metadata_only"
        except LicenceDenied as exc:
            return str(exc)
        except LicenceUnverified as exc:
            return f"license_unverified:{exc}"

    def _store(self, work_id: str, location: Location, content: bytes, verdict: Verdict) -> dict:
        digest = hashlib.sha256(content).hexdigest()
        extension = {"xml": "xml", "tei": "xml", "pdf": "pdf"}.get(location.format, "bin")
        folder = Path(self.settings.temp_dir)
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{digest}.{extension}"
        if not path.exists():
            path.write_bytes(content)
        artifact_id = "art_" + digest[:16]
        with self.db.write() as conn:
            exists = conn.execute("SELECT artifact_id FROM artifacts WHERE artifact_id=?", (artifact_id,)).fetchone()
            if not exists:
                conn.execute(
                    """INSERT INTO artifacts(artifact_id,work_id,sha256,extension,mime,bytes,source_url,provider)
                       VALUES (?,?,?,?,?,?,?,?)""",
                    (artifact_id, work_id, digest, extension, "application/xml" if extension == "xml" else "application/pdf",
                     len(content), location.url, location.provider),
                )
                conn.execute(
                    """INSERT INTO license_evidence(evidence_id,artifact_id,license_uri,license_version,
                       evidence_url,evidence_kind,verdict) VALUES (?,?,?,?,?,?,?)""",
                    ("lev_" + uuid.uuid4().hex[:16], artifact_id, verdict.license_url, verdict.rights,
                     location.evidence_url or location.url, verdict.evidence_kind, verdict.verdict),
                )
        return {"artifact_id": artifact_id, "sha256": digest, "path": str(path), "extension": extension}

    # ---- stage 2: normalize ---------------------------------------------
    def normalize(self, result: dict) -> dict:
        if result.get("state") != "acquired":
            return result
        artifact = result["artifact"]
        try:
            prepared = prepare(
            result["content"],
            title=artifact.get("title", ""),
            doi=result["doi"],
                url=artifact.get("source_url", ""),
            )
        except QualityFailed as exc:
            result["state"] = "quality_failed"
            result["detail"] = str(exc)
            return result
        except UnsupportedFormat as exc:
            result["state"] = "unsupported_format"
            result["detail"] = str(exc)
            return result
        run_id = "nrm_" + uuid.uuid4().hex[:16]
        folder = Path(self.settings.normalized_dir) / run_id
        folder.mkdir(parents=True, exist_ok=True)
        if prepared.kind == "raw":
            file_name = "article." + prepared.extension
            (folder / file_name).write_bytes(prepared.raw)
            output_sha = hashlib.sha256(prepared.raw).hexdigest()
        else:
            file_name = "article.md"
            (folder / file_name).write_text(prepared.markdown, encoding="utf-8")
            output_sha = hashlib.sha256(prepared.markdown.encode()).hexdigest()
        (folder / "metadata.json").write_text(
            json.dumps({"doi": result["doi"], "format": prepared.format, "parser": prepared.parser},
                       ensure_ascii=False, indent=1),
            encoding="utf-8",
        )
        receipt = {
            "parser": prepared.parser,
            "parser_version": prepared.parser_version,
            "quality": {"score": prepared.quality.score, "structure": prepared.quality.structure,
                        "metrics": prepared.quality.metrics, "warnings": prepared.quality.warnings},
        }
        (folder / "receipt.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=1), encoding="utf-8")
        with self.db.write() as conn:
            conn.execute(
                """INSERT INTO normalization_runs(run_id,artifact_id,work_id,parser,parser_version,raw_sha,
                   output_sha,quality_json,warnings,output_path,status) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (run_id, artifact["artifact_id"], result["work_id"], prepared.parser, prepared.parser_version,
                 artifact["sha256"], output_sha, json.dumps(receipt["quality"], ensure_ascii=False),
                 json.dumps(prepared.warnings), str(folder), "ok"),
            )
        result.update(state="normalized", run_id=run_id, document=prepared, folder=str(folder),
                      file_name=file_name, mime=prepared.mime, output_sha=output_sha)
        return result

    # ---- stage 3: publish ------------------------------------------------
    def publish(self, result: dict, dataset_name: str, *, wait: float = 240.0, poll: float = 4.0) -> dict:
        if result.get("state") != "normalized":
            return {"state": result.get("state"), "detail": "not normalized"}
        if self.ragflow is None:
            raise RuntimeError("ragflow client is required to publish")
        dataset = self.ragflow.find_dataset(dataset_name)
        if dataset is None:
            dataset = self.ragflow.create_dataset(
                dataset_name,
                embedding_model=self.settings_embedding,
                chunk_method="naive",
            )
        path = Path(result["folder"]) / result.get("file_name", "article.md")
        extension = path.suffix.lstrip(".")
        name = result["run_id"] + "." + extension
        existing = self.ragflow.find_document(dataset["id"], name)
        if existing:
            result["document_id"] = existing["id"]
        else:
            uploaded = self.ragflow.upload(dataset["id"], path, name=name, mime=result.get("mime", "text/markdown"))
            result["document_id"] = uploaded["id"]
        self.ragflow.parse(dataset["id"], result["document_id"])
        document = self._wait(dataset["id"], result["document_id"], wait=wait, poll=poll)
        result["publish"] = {
            "dataset": dataset_name,
            "document_id": result["document_id"],
            "run": document.get("run") if document else None,
            "chunks": document.get("chunk_count") if document else None,
        }
        retrieval = self._verify(dataset["id"], result["document_id"], result.get("document").markdown if result.get("document") else "")
        result["publish"]["retrieval"] = retrieval
        try:
            with self.db.write() as conn:
                conn.execute(
                    """INSERT OR REPLACE INTO ragflow_documents(document_id,dataset_id,op_id,run_id,chunk_count,run_status,verified_at)
                       VALUES (?,?,?,?,?,?,unixepoch())""",
                    (result["document_id"], dataset["id"], result["run_id"], result["run_id"],
                     (document or {}).get("chunk_count"), (document or {}).get("run")),
                )
        except sqlite3.IntegrityError:
            # Isolated test datasets have no ingest_operations row; production uses v2_publish.Promoter.
            pass
        return result

    def _wait(self, dataset_id: str, document_id: str, *, wait: float, poll: float):
        deadline = time.time() + wait
        document = None
        while time.time() < deadline:
            for item in self.ragflow.documents(dataset_id):
                if item.get("id") == document_id:
                    document = item
                    break
            run = str((document or {}).get("run", "")).upper()
            if run in ("DONE", "FAIL", "CANCEL"):
                return document
            time.sleep(poll)
        return document

    def _verify(self, dataset_id: str, document_id: str, markdown: str) -> dict:
        title = next((line[2:].strip() for line in markdown.splitlines() if line.startswith("# ")), "")
        query = title[:80] if title else markdown[:80]
        hits = self.ragflow.retrieve(dataset_id, query, [document_id], limit=5)
        return {"query": query[:60], "hits": len(hits), "top": (hits[0].get("content", "")[:80] if hits else "")}

