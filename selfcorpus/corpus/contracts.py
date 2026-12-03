"""Minimal PiScholar wire contract. Unknown fields are rejected, never stored."""

from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
DOI = Annotated[str, StringConstraints(pattern=r"^10\.[0-9]{4,9}/[^\s]+$", max_length=300)]
EventID = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,128}$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Identity(StrictModel):
    doi: DOI | None = None
    pmid: Annotated[str, StringConstraints(pattern=r"^[0-9]{1,16}$")] | None = None
    pmcid: Annotated[str, StringConstraints(pattern=r"^PMC[0-9]{1,16}$")] | None = None
    openalex_id: Annotated[str, StringConstraints(pattern=r"^W[0-9]{1,20}$")] | None = None
    semantic_scholar_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{40}$")] | None = None
    title: Short | None = None
    authors: list[Short] = Field(default_factory=list, max_length=100)
    publication_year: int | None = Field(None, ge=1500, le=2100)

    @field_validator("doi", "pmcid", "openalex_id", "semantic_scholar_id", mode="before")
    @classmethod
    def normalize_ids(cls, value, info):
        if not isinstance(value, str):
            return value
        value = value.strip()
        if info.field_name == "doi":
            return value.lower().removeprefix("https://doi.org/").removeprefix("doi:").strip()
        return value.upper() if info.field_name in ("pmcid", "openalex_id") else value.lower()

    @model_validator(mode="after")
    def require_identity(self):
        if not any((self.doi, self.pmid, self.pmcid, self.openalex_id, self.semantic_scholar_id, self.title)):
            raise ValueError("at least one identifier or a title is required")
        return self


class Location(StrictModel):
    url: Annotated[str, StringConstraints(max_length=2048)]
    provider: Short
    location_type: Short

    @field_validator("url")
    @classmethod
    def safe_metadata_url(cls, value):
        u = urlsplit(value)
        if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
            raise ValueError("a public HTTP(S) source URL without credentials is required")
        if u.port not in (None, 80, 443) or "\\" in value or any(ord(c) < 33 for c in value):
            raise ValueError("invalid source URL")
        # Citation metadata only: never dereferenced and no tracking/query credentials are persisted.
        return u._replace(query="", fragment="").geturl()


class Usage(StrictModel):
    read: bool = False
    read_scope: Literal["abstract", "fulltext"] | None = None
    cited: bool = False
    user_requested: bool = False


class ResearchContext(StrictModel):
    topic: Short | None = None


class CandidateEvent(StrictModel):
    event_id: EventID
    event_type: Literal["source_discovered", "source_read", "source_cited"]
    priority: Literal["normal", "high"] = "normal"
    identity: Identity
    locations: list[Location] = Field(default_factory=list, max_length=12)
    usage: Usage = Field(default_factory=Usage)
    research_context: ResearchContext | None = Field(None, exclude=True)

    @model_validator(mode="after")
    def check_usage(self):
        u = self.usage
        if self.event_type == "source_discovered" and (u.read or u.read_scope or u.cited or u.user_requested):
            raise ValueError("a discovery is not a read or citation")
        if self.event_type == "source_read" and not ((u.read and u.read_scope) or u.user_requested):
            raise ValueError("a read requires scope unless explicitly requested by the user")
        if self.event_type == "source_cited" and not u.cited:
            raise ValueError("a citation must be marked cited")
        return self

    @property
    def effective_priority(self):
        return "high" if self.event_type == "source_cited" or self.usage.user_requested else "normal"
