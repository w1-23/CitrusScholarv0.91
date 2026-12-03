"""bioRxiv / medRxiv preprints: JATS when available, PDF otherwise."""

from __future__ import annotations

import httpx

from .base import ProviderError, Location, safe_url

BASE = "https://api.biorxiv.org/details"


class Biorxiv:
    name = "biorxiv"

    def __init__(self, http: httpx.Client, budget, *, server: str = "biorxiv"):
        self.http = http
        self.budget = budget
        self.server = server

    def discover(self, *, doi: str = "", work_id: str = "") -> list[Location]:
        if not doi:
            return []

        def call():
            url = f"{BASE}/{self.server}/{doi}"
            safe_url(url)
            response = self.http.get(url)
            if response.status_code >= 400:
                raise ProviderError(f"http_{response.status_code}")
            return response.json()

        payload = self.budget.run(self.name, "location", work_id or doi, call)
        posts = (payload or {}).get("collection") or []
        if not posts:
            return []
        latest = posts[-1]
        located: list[Location] = []
        jats = latest.get("jatsxml") or ""
        if jats and "/api/" not in jats:
            located.append(
                Location(
                    provider=self.name,
                    url=jats,
                    format="xml",
                    version_type="preprint",
                    license_hint=(latest.get("license") or "").replace("_", " ").lower(),
                    evidence_url=latest.get("doi") or "",
                    meta={"doi": doi, "version": latest.get("version")},
                )
            )
        pdf = latest.get("pdf") or ""
        if pdf:
            located.append(
                Location(
                    provider=self.name,
                    url=pdf,
                    format="pdf",
                    version_type="preprint",
                    license_hint=(latest.get("license") or "").replace("_", " ").lower(),
                    evidence_url=latest.get("doi") or "",
                    meta={"doi": doi, "version": latest.get("version")},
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

        return self.budget.run(self.name, "download", work_id or location.url[:80], call)
