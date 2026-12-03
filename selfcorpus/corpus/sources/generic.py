"""Generic fetcher for location-only sources (Unpaywall, OAI-PMH, …)."""

from __future__ import annotations

import httpx

from .base import AccessDenied, Location, ProviderError, safe_url

LIMITS = {"pdf": 50 * 1024 * 1024, "html": 8 * 1024 * 1024, "tei": 16 * 1024 * 1024, "xml": 16 * 1024 * 1024}


def fetch_location(client: httpx.Client, location: Location, *, budget=None, work_id: str = "") -> bytes:
    limit = LIMITS.get(location.format, 8 * 1024 * 1024)

    def call() -> bytes:
        safe_url(location.url, allow_any_public=True)
        chunks: list[bytes] = []
        total = 0
        with client.stream(
            "GET",
            location.url,
            headers={"Accept": "application/pdf,text/html;q=0.9,*/*;q=0.8", "User-Agent": "SelfCorpus/2.0"},
        ) as response:
            if response.status_code in (401, 402, 403, 451):
                raise AccessDenied(f"http_{response.status_code}")
            if response.status_code >= 400:
                raise ProviderError(f"http_{response.status_code}")
            for chunk in response.iter_bytes():
                total += len(chunk)
                if total > limit:
                    raise ProviderError("payload_too_large")
                chunks.append(chunk)
        return b"".join(chunks)

    if budget is None:
        return call()
    return budget.run(location.provider, "download", work_id or location.url[:80], call)
