"""Loopback-oriented API. The service token is never forwarded to Desktop."""

from contextlib import asynccontextmanager
from hmac import compare_digest
from os import environ
from pathlib import Path
from typing import Annotated, Literal

import hashlib

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from .candidates import Candidates, Conflict
from .contracts import CandidateEvent
from .db import Database
from .maintenance import status as operational_status
from .publication import Publication


class BatchItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    doi: str | None = None
    title: str | None = None
    priority: Literal["normal", "high"] = "normal"


class BatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[BatchItem]


def create_app(db: Database | None = None, token: str | None = None, dataset: str | None = None):
    @asynccontextmanager
    async def lifecycle(app):
        key = token if token is not None else environ.get("SELFCORPUS_SERVICE_TOKEN", "")
        if len(key) < 32:
            raise RuntimeError("configure a dedicated service token of at least 32 characters")
        database = db or Database(Path(environ["SELFCORPUS_DATA_DIR"]) / "selfcorpus.sqlite")
        database.initialize()
        app.state.auth_key = ("Bearer " + key).encode()
        app.state.db = database
        app.state.candidates = Candidates(database)
        target = dataset or environ.get("SELFCORPUS_RAGFLOW_DATASET")
        app.state.publication = Publication(database, target) if target else None
        yield

    app = FastAPI(title="SelfCorpus", lifespan=lifecycle, docs_url=None, redoc_url=None, openapi_url=None)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_request, _error):
        # FastAPI's default 422 echoes input, which may contain private material.
        return JSONResponse({"detail": "invalid_candidate_contract"}, status_code=422)

    def authorize(request: Request, authorization: Annotated[str | None, Header()] = None):
        if not compare_digest((authorization or "").encode(), request.app.state.auth_key):
            raise HTTPException(status_code=401, detail="unauthorized")

    @app.get("/health")
    def health():
        return {"service": "selfcorpus", "status": "ok"}

    @app.post("/corpus/v1/candidates", status_code=202, dependencies=[Depends(authorize)])
    def submit(request: Request, event: CandidateEvent, idempotency_key: Annotated[str, Header()]):
        if idempotency_key != event.event_id:
            raise HTTPException(status_code=400, detail="idempotency_key_must_match_event")
        try:
            return request.app.state.candidates.submit(event)
        except Conflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc


    @app.post("/corpus/v1/candidates/batch", status_code=202, dependencies=[Depends(authorize)])
    def submit_batch(request: Request, body: BatchRequest):
        """Second intake path: a literature list uploaded directly.

        Each item becomes a source_read event with a deterministic id, so a list
        can be re-uploaded without creating duplicates.
        """
        results = []
        for item in body.items[:500]:
            doi = (item.doi or "").strip().lower()
            doi = doi.removeprefix("https://doi.org/").removeprefix("doi:").strip()
            title = (item.title or "").strip()[:240]
            if not doi and not title:
                results.append({"error": "identity_required"})
                continue
            seed = doi or title
            event_id = "evt_batch_" + hashlib.sha1(seed.encode()).hexdigest()[:20]
            event = CandidateEvent(
                event_id=event_id,
                event_type="source_read",
                priority=item.priority,
                identity={"doi": doi, **({"title": title} if title else {})} if doi else {"title": title},
                locations=[],
                usage={"read": True, "read_scope": "fulltext"},
            )
            try:
                outcome = request.app.state.candidates.submit(event)
                results.append({"doi": doi or None, "event_id": event_id, **outcome})
            except Conflict:
                results.append({"doi": doi or None, "event_id": event_id, "status": "idempotency_conflict"})
        return {"submitted": len(results), "results": results}
    @app.get("/corpus/v1/candidates/{candidate_id}", dependencies=[Depends(authorize)])
    def status(request: Request, candidate_id: str):
        result = request.app.state.candidates.get(candidate_id)
        if result is None:
            raise HTTPException(status_code=404, detail="candidate_not_found")
        return result

    @app.get("/corpus/v1/status", dependencies=[Depends(authorize)])
    def service_status(request: Request):
        return JSONResponse(operational_status(request.app.state.db), headers={"Cache-Control": "no-store"})

    @app.get("/corpus/v1/releases/active", dependencies=[Depends(authorize)])
    def manifest(request: Request):
        publication = request.app.state.publication
        if publication is None:
            raise HTTPException(status_code=503, detail="evolved_dataset_unconfigured")
        return JSONResponse(publication.manifest(), headers={"Cache-Control": "no-store"})

    return app
