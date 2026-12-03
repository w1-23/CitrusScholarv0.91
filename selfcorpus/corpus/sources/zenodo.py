"""Zenodo records: resolve 10.5281/zenodo.N to the record's PDF file."""

from __future__ import annotations

import re

import httpx

from .base import ProviderError, Location, safe_url

API = "https://zenodo.org/api/records"
ZENODO_DOI = re.compile(r"^10\.5281/zenodo\.(\d+)$", re.I)


class Zenodo:
    name = "zenodo"

    def __init__(self, http: httpx.Client, budget):
        self.http = http
        self.budget = budget

    def discover(self, *, doi: str = "", work_id: str = "") -> list[Location]:
        if not doi:
            return []
        match = ZENODO_DOI.match(doi.strip())
        if not match:
            return []

        def call():
            url = f"{API}/{match.group(1)}"
            safe_url(url)
            response = self.http.get(url)
            if response.status_code == 404:
                return {}
            if response.status_code >= 400:
                raise ProviderError(f"http_{response.status_code}")
            return response.json()

        record = self.budget.run("zenodo", "location", work_id or doi, call)
        if not record:
            return []
        metadata = record.get("metadata") or {}
        if (metadata.get("resource_type") or {}).get("type", "") not in ("publication", "preprint", "article", "other"):
            return []
        license_hint = ((metadata.get("license") or {}).get("id") or "").lower()
        located: list[Location] = []
        for item in record.get("files") or []:
            key = (item.get("key") or "").lower()
            link = ((item.get("links") or {}).get("self") or "")
            if not link:
                continue
            fmt = "pdf" if key.endswith(".pdf") else ("xml" if key.endswith(".xml") else "")
            if not fmt:
                continue
            located.append(
                Location(
                    provider=self.name,
                    url=link,
                    format=fmt,
                    version_type="published",
                    license_hint=license_hint,
                    evidence_url=record.get("links", {}).get("html") or link,
                    meta={"doi": doi, "record": record.get("id")},
                )
            )
        return located

    def fetch(self, location: Location, *, work_id: str = "") -> bytes:
        def call():
            safe_url(location.url, allow_any_public=True)
            chunks: list[bytes] = []
            total = 0
            with self.http.stream("GET", location.url) as response:
                if response.status_code >= 400:
                    raise ProviderError(f"http_{response.status_code}")
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > 50 * 1024 * 1024:
                        raise ProviderError("payload_too_large")
                    chunks.append(chunk)
            return b"".join(chunks)

        return self.budget.run("zenodo", "download", work_id or location.url[:80], call)
