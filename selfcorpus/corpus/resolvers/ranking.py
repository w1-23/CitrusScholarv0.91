"""Location ranking: licence first, then version, then format, then source."""

from __future__ import annotations

from ..sources.base import Location

LICENSE_SCORE = {
    "cc-by-4.0": 40,
    "cc0-1.0": 40,
    "cc by 4.0": 40,
    "cc0 1.0": 40,
    "cc by": 12,
    "cc0": 12,
    "cc-by": 12,
}
VERSION_SCORE = {"published": 30, "accepted": 20, "preprint": 8, "unknown": 0}
FORMAT_SCORE = {"tei": 18, "xml": 18, "pdf": 12, "html": 4, "txt": 2}
PROVIDER_SCORE = {
    "pmc_oa": 24,
    "europe_pmc": 22,
    "openalex": 18,
    "biorxiv": 6,
    "zenodo": 6,
    "hal": 6,
    "unpaywall": 4,
}


def score(location: Location) -> int:
    licence = (location.license_hint or "").strip().lower()
    return (
        LICENSE_SCORE.get(licence, 0)
        + VERSION_SCORE.get(location.version_type, 0)
        + FORMAT_SCORE.get(location.format, 0)
        + PROVIDER_SCORE.get(location.provider, 0)
    )


def rank(locations: list[Location]) -> list[Location]:
    """Stable order: highest score first, deduplicated by canonical URL."""
    seen: set[str] = set()
    unique: list[Location] = []
    for item in locations:
        key = item.url.split("?")[0].lower()
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    return sorted(unique, key=lambda item: (-score(item), item.provider, item.url))


def explain(location: Location) -> dict:
    return {
        "provider": location.provider,
        "format": location.format,
        "version": location.version_type,
        "license_hint": location.license_hint,
        "score": score(location),
        "url": location.url,
    }
