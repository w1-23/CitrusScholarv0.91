"""Verified full-text artifact produced by a trusted provider adapter."""

from dataclasses import dataclass


class ReviewRequired(ValueError):
    """The result lacks sufficient identity, full-text or rights evidence."""


@dataclass(frozen=True, slots=True)
class AcquiredArticle:
    doi: str
    pmcid: str | None
    title: str
    rights: str
    license_url: str
    evidence_url: str
    evidence_text: str
    retrieved_at: str
    content_hash: str
    content: bytes
    extension: str = "xml"
    mime: str = "application/xml"
    rights_rule: str = "explicit-cc-v1"
