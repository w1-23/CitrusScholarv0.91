"""PMC Open Access subset on the public CDN.

Discovery and file retrieval only through the official Cloud Service layout:
`pmc-oa-opendata/{PMCID}.{version}/` holds the JATS XML, PDF and figures, and
the sibling JSON carries licence, version semantics and per-file md5 checksums.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from urllib.parse import urlsplit, parse_qs

import httpx
from defusedxml.ElementTree import fromstring

from .base import ProviderError, Location, safe_url

BUCKET = "https://pmc-oa-opendata.s3.amazonaws.com"


@dataclass(frozen=True, slots=True)
class PmcRecord:
    pmcid: str
    version: int
    doi: str
    pmid: str
    title: str
    license_code: str
    is_manuscript: bool
    is_historical_ocr: bool
    is_retracted: bool
    is_openaccess: bool
    xml_url: str
    pdf_url: str


def _flag(value) -> bool:
    return bool(value)


def _s3_to_https(uri: str) -> tuple[str, str]:
    """s3://bucket/key?md5=... -> (https url, md5)."""
    parts = urlsplit(uri)
    key = parts.path.lstrip("/")
    md5 = (parse_qs(parts.query).get("md5") or [""])[0]
    return f"{BUCKET}/{key}", md5


class PmcOa:
    name = "pmc_oa"

    def __init__(self, http: httpx.Client, budget, *, max_xml: int = 16 * 1024 * 1024, max_pdf: int = 50 * 1024 * 1024):
        self.http = http
        self.budget = budget
        self.max_xml = max_xml
        self.max_pdf = max_pdf

    # ---- discovery -------------------------------------------------------
    def versions(self, pmcid: str, *, work_id: str = "") -> list[int]:
        def call():
            url = f"{BUCKET}/?list-type=2&prefix={pmcid}.&delimiter=/"
            safe_url(url)
            response = self.http.get(url)
            response.raise_for_status()
            return response.content

        payload = self.budget.run("pmc_oa", "list", work_id or pmcid, call)
        try:
            root = fromstring(payload)
        except Exception as exc:  # noqa: BLE001
            raise ProviderError("invalid_listing") from exc
        found = set()
        for node in root.iter():
            if node.tag.endswith("CommonPrefixes"):
                for child in node:
                    if child.tag.endswith("Prefix") and child.text:
                        tail = child.text.rstrip("/").rsplit(".", 1)
                        if len(tail) == 2 and tail[1].isdigit():
                            found.add(int(tail[1]))
        return sorted(found)

    def record(self, pmcid: str, version: int, *, work_id: str = "") -> PmcRecord:
        def call():
            url = f"{BUCKET}/{pmcid}.{version}/{pmcid}.{version}.json"
            safe_url(url)
            response = self.http.get(url)
            response.raise_for_status()
            return response.json()

        data = self.budget.run("pmc_oa", "metadata", work_id or pmcid, call)
        return PmcRecord(
            pmcid=data.get("pmcid") or pmcid,
            version=int(data.get("version") or version),
            doi=(data.get("doi") or "").lower(),
            pmid=str(data.get("pmid") or ""),
            title=data.get("title") or "",
            license_code=(data.get("license_code") or "").strip().lower(),
            is_manuscript=_flag(data.get("is_manuscript")),
            is_historical_ocr=_flag(data.get("is_historical_ocr")),
            is_retracted=_flag(data.get("is_retracted")),
            is_openaccess=_flag(data.get("is_pmc_openaccess")),
            xml_url=data.get("xml_url") or "",
            pdf_url=data.get("pdf_url") or "",
        )

    def discover(self, *, pmcid: str, work_id: str = "") -> tuple[list[Location], PmcRecord | None]:
        if not pmcid.upper().startswith("PMC"):
            raise ProviderError("pmcid_required")
        candidates = self.versions(pmcid, work_id=work_id)
        if not candidates:
            return [], None
        record = self.record(pmcid, candidates[-1], work_id=work_id)
        if record.is_retracted or not record.is_openaccess:
            return [], record
        version_type = "accepted" if record.is_manuscript else "published"
        locations: list[Location] = []
        if record.xml_url:
            url, md5 = _s3_to_https(record.xml_url)
            locations.append(
                Location(
                    provider=self.name,
                    url=url,
                    format="xml",
                    version_type=version_type,
                    license_hint=record.license_code,
                    evidence_url=f"{BUCKET}/{pmcid}.{record.version}/{pmcid}.{record.version}.json",
                    meta={"pmcid": pmcid, "version": record.version, "md5": md5, "doi": record.doi},
                )
            )
        if record.pdf_url:
            url, md5 = _s3_to_https(record.pdf_url)
            locations.append(
                Location(
                    provider=self.name,
                    url=url,
                    format="pdf",
                    version_type=version_type,
                    license_hint=record.license_code,
                    evidence_url=f"{BUCKET}/{pmcid}.{record.version}/{pmcid}.{record.version}.json",
                    meta={"pmcid": pmcid, "version": record.version, "md5": md5, "doi": record.doi},
                )
            )
        return locations, record

    # ---- retrieval -------------------------------------------------------
    def fetch(self, location: Location, *, work_id: str = "") -> bytes:
        limit = self.max_pdf if location.format == "pdf" else self.max_xml

        def call():
            safe_url(location.url)
            chunks: list[bytes] = []
            total = 0
            with self.http.stream("GET", location.url) as response:
                if response.status_code >= 400:
                    raise ProviderError(f"http_{response.status_code}")
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > limit:
                        raise ProviderError("payload_too_large")
                    chunks.append(chunk)
            return b"".join(chunks)

        content = self.budget.run("pmc_oa", "download", work_id or location.meta.get("pmcid", ""), call)
        expected = (location.meta.get("md5") or "").lower()
        if expected and hashlib.md5(content).hexdigest() != expected:
            raise ProviderError("checksum_mismatch")
        return content
