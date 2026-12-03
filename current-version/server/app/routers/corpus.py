"""Candidate ingestion for SelfCorpus.

Desktop sends the minimal paper identity it already has. This router rejects
anything that looks like conversation content, and forwards with the gateway's
own service token.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from ..deps import current_user, state_of
from ..services.corpus import get_bridge
from ..services.users import User
from ..state import AppState

router = APIRouter(prefix="/corpus/v1", tags=["corpus"])

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]


class Identity(BaseModel):
    model_config = ConfigDict(extra="forbid")
    doi: str | None = Field(default=None, max_length=300)
    pmid: str | None = Field(default=None, max_length=16)
    pmcid: str | None = Field(default=None, max_length=20)
    openalex_id: str | None = Field(default=None, max_length=24)
    semantic_scholar_id: str | None = Field(default=None, max_length=40)
    title: Short | None = None
    authors: list[Short] = Field(default_factory=list, max_length=100)
    publication_year: int | None = Field(default=None, ge=1500, le=2100)


class Location(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(max_length=2048)
    provider: Short
    location_type: Short

    @field_validator("url")
    @classmethod
    def public_http(cls, value: str):
        if not re.match(r"^https?://[^/\s]+", value) or "\\" in value:
            raise ValueError("http(s) URL required")
        return value


class Usage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    read: bool = False
    read_scope: Literal["abstract", "fulltext"] | None = None
    cited: bool = False
    user_requested: bool = False


class Candidate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    event_id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,128}$")]
    event_type: Literal["source_discovered", "source_read", "source_cited"]
    priority: Literal["normal", "high"] = "normal"
    identity: Identity
    locations: list[Location] = Field(default_factory=list, max_length=12)
    usage: Usage = Field(default_factory=Usage)


@router.post("/candidates")
def submit(body: Candidate, request: Request, user: User = Depends(current_user)) -> dict:
    state: AppState = state_of(request)
    bridge = get_bridge(state.settings)
    result = bridge.submit(body.model_dump(mode="json"), body.event_id)
    state.audit.record("corpus.candidate", user_id=user.id, target=body.event_id, detail={"status": result.get("status")})
    return result


@router.get("/candidates/{candidate_id}")
def status(candidate_id: str, request: Request, user: User = Depends(current_user)) -> dict:
    if not re.fullmatch(r"cand_[a-f0-9]{32}", candidate_id):
        return {"error": {"code": "bad_candidate_id"}}
    return get_bridge(state_of(request).settings).candidate(candidate_id)


@router.get("/release")
def release(request: Request, user: User = Depends(current_user)) -> dict:
    manifest = get_bridge(state_of(request).settings).manifest()
    return {"release_id": manifest.get("release_id"), "documents": len(manifest.get("documents") or [])}
