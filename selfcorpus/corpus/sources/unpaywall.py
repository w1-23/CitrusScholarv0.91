"""Unpaywall: DOI -> open-access locations. Position discovery only."""

from __future__ import annotations

from urllib.parse import quote

import httpx

from .base import ProviderError, Location, safe_url

BASE = "https://api.unpaywall.org/v2"

VERSIONS = {
    "publishedversion": "published",
    "acceptedversion": "accepted",
    "submittedversion": "preprint",
}


class Unpaywall:
    name = "unpaywall"

    def __init__(self, http: httpx.Client, budget, email: str):
        self.http = http
        self.budget = budget
        self.email = email

    def discover(self, *, doi: str, work_id: str = "") -> list[Location]:
        if not doi or not self.email:
            return []

        def call():
            url = f"{BASE}/{quote(doi, safe='')}?email={quote(self.email)}"
            safe_url(url)
            response = self.http.get(url)
            if response.status_code == 404:
                return {}
            if response.status_code >= 400:
                raise ProviderError(f"http_{response.status_code}")
            return response.json()

        data = self.budget.run("unpaywall", "location", work_id or doi, call)
        if not data or not data.get("is_oa"):
            return []
        located: list[Location] = []
        for item in (data.get("oa_locations") or []):
            license_hint = (item.get("license") or "").strip().lower()
            version = VERSIONS.get((item.get("version") or "").lower(), "unknown")
            pdf = item.get("url_for_pdf")
            landing = item.get("url_for_landing_page") or item.get("url")
            if pdf:
                located.append(
                    Location(
                        provider=self.name,
                        url=pdf,
                        format="pdf",
                        version_type=version,
                        license_hint=license_hint,
                        evidence_url=landing or pdf,
                        meta={"host_type": item.get("host_type") or "", "doi": doi},
                    )
                )
            elif landing:
                located.append(
                    Location(
                        provider=self.name,
                        url=landing,
                        format="html",
                        version_type=version,
                        license_hint=license_hint,
                        evidence_url=landing,
                        meta={"host_type": item.get("host_type") or "", "doi": doi},
                    )
                )
        return located
