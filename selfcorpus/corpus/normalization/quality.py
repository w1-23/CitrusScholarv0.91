"""Quality: hard checks first, then a format-aware soft score."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

WEIGHTS = {
    "jats": {"metadata": 25, "structure": 25, "length": 15, "references": 15, "figures": 10, "noise": 10},
    "tei": {"metadata": 25, "structure": 25, "length": 15, "references": 15, "figures": 10, "noise": 10},
    "html": {"metadata": 20, "structure": 15, "length": 25, "references": 10, "figures": 10, "noise": 20},
    "pdf": {"metadata": 10, "structure": 10, "length": 30, "references": 10, "figures": 10, "noise": 30},
}

NOISE_HINTS = ("cookie", "sign in", "subscribe", "javascript", "enable cookies", "privacy policy")


class QualityFailed(ValueError):
    pass


@dataclass(slots=True)
class Quality:
    score: int
    structure: str
    metrics: dict = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return self.structure in ("strong", "weak") and self.score >= 0


def assess(markdown: str, *, format: str, title: str = "", doi: str = "") -> Quality:
    text = markdown or ""
    body = re.sub(r"^#.*$", "", text, flags=re.M)
    length = len(body.strip())
    if length < 500:
        raise QualityFailed("body_too_short")
    lowered = body[:4000].lower()
    if sum(1 for hint in NOISE_HINTS if hint in lowered) >= 3:
        raise QualityFailed("looks_like_a_web_page_not_an_article")

    headings = re.findall(r"^#{1,3} ", text, flags=re.M)
    references = len(re.findall(r"^\d+\. ", text, flags=re.M))
    figures = len(re.findall(r"^\*\*(Fig|Figure|Table)", text, flags=re.M))
    metrics = {
        "characters": length,
        "headings": len(headings),
        "references": references,
        "figures": figures,
        "has_doi": bool(doi and doi.lower() in text.lower()),
        "has_title": bool(title and title.split()[0].lower() in text.lower()[:2000]),
    }
    weights = WEIGHTS.get(format, WEIGHTS["jats"])
    score = 0
    score += weights["metadata"] if (metrics["has_doi"] or metrics["has_title"]) else 0
    score += weights["structure"] if len(headings) >= 3 else (weights["structure"] // 2 if headings else 0)
    score += weights["length"] if length >= 6000 else (weights["length"] // 2 if length >= 2500 else 0)
    score += weights["references"] if references >= 5 else (weights["references"] // 2 if references else 0)
    score += weights["figures"] if figures else 0
    score += weights["noise"]

    warnings: list[str] = []
    structure = "strong"
    if format in ("html", "pdf") or len(headings) < 3:
        structure = "weak"
        warnings.append("weak_structure")
    if format == "pdf":
        warnings.append("pdf_text_extraction")
    if references == 0:
        warnings.append("no_references")
    return Quality(score=min(score, 100), structure=structure, metrics=metrics, warnings=warnings)
