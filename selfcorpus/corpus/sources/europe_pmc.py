"""Europe PMC discovery: DOI/PMCID -> open-access JATS location."""

from __future__ import annotations

from urllib.parse import quote

import httpx

from .base import ProviderError, Location, safe_url

BASE = "https://www.ebi.ac.uk/europepmc/webservices/rest"
ALLOWED_LICENSES = {"cc by", "cc by 4.0", "cc0", "cc0 1.0"}


class EuropePmc:
    name = "europe_pmc"

    def __init__(self, http: httpx.Client, budget, *, retries: int = 1):
        self.http = http
        self.budget = budget
        self.retries = retries

    def discover(self, *, doi: str = "", pmcid: str = "", work_id: str = "") -> tuple[list[Location], dict]:
        if pmcid:
            query = f"PMCID:{pmcid}"
        elif doi:
            query = f'DOI:"{doi}"'
        else:
            return [], {}

        def call():
            url = f"{BASE}/search?query={quote(query)}&format=json&resultType=core&pageSize=10"
            safe_url(url)
            last: Exception | None = None
            for attempt in range(self.retries + 1):
                try:
                    response = self.http.get(url, timeout=httpx.Timeout(60.0, connect=8.0))
                    if response.status_code >= 500:
                        raise ProviderError(f"http_{response.status_code}")
                    if response.status_code >= 400:
                        return {}
                    return response.json()
                except (httpx.TimeoutException, httpx.TransportError) as exc:
                    last = exc
                    if attempt < self.retries:
                        continue
            raise ProviderError("europe_pmc_unreachable") from last

        payload = self.budget.run("europe_pmc", "location", work_id or doi or pmcid, call)
        results = ((payload or {}).get("resultList") or {}).get("result") or []
        match = None
        for item in results:
            item_doi = (item.get("doi") or "").lower()
            item_pmcid = (item.get("pmcid") or "").upper()
            if doi and item_doi and item_doi != doi.lower():
                continue
            if pmcid and item_pmcid and item_pmcid != pmcid.upper():
                continue
            match = item
            break
        if not match:
            return [], {}
        open_access = str(match.get("isOpenAccess") or "").upper() == "Y"
        license_hint = (match.get("license") or "").strip().lower()
        pmcid_value = (match.get("pmcid") or "").upper()
        if not (open_access and pmcid_value and license_hint in ALLOWED_LICENSES):
            return [], match
        url = f"{BASE}/{pmcid_value}/fullTextXML"
        return (
            [
                Location(
                    provider=self.name,
                    url=url,
                    format="xml",
                    version_type="published",
                    license_hint=license_hint,
                    evidence_url=f"https://europepmc.org/article/{match.get('source', 'MED')}/{match.get('id', '')}",
                    meta={"pmcid": pmcid_value, "doi": (match.get("doi") or "").lower()},
                )
            ],
            match,
        )

    def fetch(self, location: Location, *, work_id: str = "") -> bytes:
        def call():
            safe_url(location.url)
            chunks: list[bytes] = []
            total = 0
            with self.http.stream("GET", location.url) as response:
                if response.status_code >= 400:
                    raise ProviderError(f"http_{response.status_code}")
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > 16 * 1024 * 1024:
                        raise ProviderError("payload_too_large")
                    chunks.append(chunk)
            return b"".join(chunks)

        return self.budget.run("europe_pmc", "download", work_id or location.meta.get("pmcid", ""), call)
