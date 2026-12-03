"""OpenAlex: free-tier metadata plus PDF/TEI content, never beyond the free budget."""

from __future__ import annotations

import time
from urllib.parse import quote

import httpx

from .base import ProviderError, Location, safe_url

API = "https://api.openalex.org"
CONTENT = "https://content.openalex.org"
LICENSE_HINT: dict[str, str] = {}  # location metadata is a hint only, never an upgrade


class OpenAlex:
    name = "openalex"

    def __init__(self, http: httpx.Client, budget, *, api_key: str, allow_prepaid: bool = False):
        self.http = http
        self.budget = budget
        self.api_key = api_key
        self.allow_prepaid = allow_prepaid

    # ---- metadata --------------------------------------------------------
    def work(self, identifier: str, *, work_id: str = "") -> dict:
        if not self.api_key:
            raise ProviderError("openalex_key_missing")
        key = identifier if identifier.startswith("W") else f"doi:{identifier}"

        def call():
            url = f"{API}/works/{quote(key, safe=':')}?api_key={quote(self.api_key)}"
            safe_url(url)
            response = self.http.get(url)
            if response.status_code == 404:
                return {}
            if response.status_code >= 400:
                raise ProviderError(f"http_{response.status_code}")
            return response.json()

        return self.budget.run("openalex", "metadata", work_id or identifier, call, files=0, usd=0.0001)

    def rate_limit(self) -> dict:
        """Free daily budget as reported by OpenAlex. The body echoes the key, so it is never logged."""
        if not self.api_key:
            return {}

        def call():
            url = f"{API}/rate-limit?api_key={quote(self.api_key)}"
            safe_url(url)
            response = self.http.get(url)
            if response.status_code >= 400:
                raise ProviderError(f"http_{response.status_code}")
            return response.json()

        return self.budget.run("openalex", "rate-limit", "-", call, files=0, usd=0.0)

    # ---- discovery -------------------------------------------------------
    def discover(self, *, doi: str = "", work_id: str = "") -> list[Location]:
        if not doi:
            return []
        work = self.work(doi, work_id=work_id)
        if not work:
            return []
        content = work.get("has_content") or {}
        urls = work.get("content_urls") or {}
        version_type = "published"
        located: list[Location] = []
        primary = work.get("best_oa_location") or {}
        license_hint = (primary.get("license") or "").strip().lower()
        evidence = primary.get("landing_page_url") or work.get("doi") or ""
        for kind, fmt in (("grobid_xml", "tei"), ("pdf", "pdf")):
            if content.get(kind) and urls.get(kind):
                located.append(
                    Location(
                        provider=self.name,
                        url=urls[kind],
                        format=fmt,
                        version_type=version_type,
                        license_hint=license_hint,
                        evidence_url=evidence,
                        meta={"work_id": work.get("id", ""), "doi": (work.get("doi") or "").lower()},
                    )
                )
        return located

    # ---- retrieval -------------------------------------------------------
    def _prepaid_forbidden(self) -> None:
        data = self.rate_limit()
        limits = (data or {}).get("rate_limit") or {}
        remaining = float(limits.get("daily_remaining_usd") or 0.0)
        prepaid = float(limits.get("prepaid_remaining_usd") or 0.0)
        if remaining < 0.01 and prepaid > 0 and not self.allow_prepaid:
            raise ProviderError("openalex_free_budget_exhausted")
        if remaining < 0.01:
            raise ProviderError("openalex_free_budget_exhausted")

    def fetch(self, location: Location, *, work_id: str = "") -> bytes:
        self._prepaid_forbidden()

        def call():
            url = f"{location.url}?api_key={quote(self.api_key)}"
            safe_url(url)
            last: Exception | None = None
            for attempt in range(3):
                chunks: list[bytes] = []
                total = 0
                try:
                    with self.http.stream("GET", url) as response:
                        if response.status_code in (429, 500, 502, 503, 504):
                            retry_after = float(response.headers.get("retry-after") or 2 ** attempt)
                            time.sleep(min(retry_after, 20.0))
                            last = ProviderError(f"http_{response.status_code}")
                            continue
                        if response.status_code in (401, 402, 403):
                            raise ProviderError(f"http_{response.status_code}")
                        if response.status_code >= 400:
                            raise ProviderError(f"http_{response.status_code}")
                        for chunk in response.iter_bytes():
                            total += len(chunk)
                            if total > 50 * 1024 * 1024:
                                raise ProviderError("payload_too_large")
                            chunks.append(chunk)
                    return b"".join(chunks)
                except (httpx.TransportError, httpx.ReadTimeout) as exc:
                    last = exc
                    time.sleep(2 ** attempt)
            raise ProviderError("openalex_download_unreachable") from last

        return self.budget.run("openalex", "download", work_id or location.meta.get("doi", ""), call, files=1, usd=0.01)
