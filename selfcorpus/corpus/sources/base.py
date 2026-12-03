"""Shared provider plumbing: safe URLs, bounded downloads, location records."""

from __future__ import annotations

import ipaddress
import socket
from dataclasses import dataclass, field
from urllib.parse import urlsplit

import httpx


class ProviderError(RuntimeError):
    """A provider could not return a usable result."""


class AccessDenied(ProviderError):
    pass


class UnsupportedFormat(ProviderError):
    pass


@dataclass(frozen=True, slots=True)
class Location:
    provider: str
    url: str
    format: str  # xml | pdf | tei | html | txt
    version_type: str = "unknown"  # published | accepted | preprint | unknown
    license_hint: str = ""
    evidence_url: str = ""
    meta: dict = field(default_factory=dict)

    @property
    def key(self) -> tuple[str, str]:
        return (self.provider, self.url)


ALLOWED_HOSTS = {
    "pmc-oa-opendata.s3.amazonaws.com",
    "www.ebi.ac.uk",
    "europepmc.org",
    "www.ebi.ac.uk",
    "api.openalex.org",
    "content.openalex.org",
    "api.unpaywall.org",
    "api.biorxiv.org",
    "zenodo.org",
    "api.archives-ouvertes.fr",
    "api.openaire.eu",
    "doaj.org",
}


def _is_public_host(host: str) -> bool:
    try:
        infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except OSError:
        return False
    for info in infos:
        address = info[4][0]
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            return False
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return False
    return True


def safe_url(url: str, *, allow_any_public: bool = False) -> str:
    """Reject non-HTTPS, credentialed, private-network or unexpected-origin URLs."""
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password:
        raise AccessDenied("unsafe_url")
    if parts.port not in (None, 443):
        raise AccessDenied("unsafe_port")
    host = parts.hostname.lower()
    if not allow_any_public and host not in ALLOWED_HOSTS:
        raise AccessDenied(f"host_not_allowlisted:{host}")
    if not _is_public_host(host):
        raise AccessDenied("private_network")
    return url


def client(*, connect: float = 5.0, read: float = 30.0) -> httpx.Client:
    return httpx.Client(
        timeout=httpx.Timeout(connect=connect, read=read, write=read, pool=connect),
        trust_env=False,
        follow_redirects=False,
        headers={"User-Agent": "SelfCorpus/2.0 (+library ingestion; contact configured)"},
    )


def fetch_bytes(http: httpx.Client, url: str, *, max_bytes: int) -> tuple[bytes, str]:
    safe_url(url, allow_any_public=True)
    chunks: list[bytes] = []
    total = 0
    with http.stream("GET", url) as response:
        if response.status_code in (401, 402, 403, 451):
            raise AccessDenied(f"http_{response.status_code}")
        if response.status_code >= 400:
            raise ProviderError(f"http_{response.status_code}")
        for chunk in response.iter_bytes():
            total += len(chunk)
            if total > max_bytes:
                raise ProviderError("payload_too_large")
            chunks.append(chunk)
        mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
    return b"".join(chunks), mime


def detect_format(content: bytes, declared: str = "") -> str:
    head = content[:8]
    if head.startswith(b"%PDF-"):
        return "pdf"
    if content[:5].lower().startswith(b"<?xml") or b"<TEI" in content[:2048] or b"<article" in content[:4096]:
        lowered = content[:4096].lower()
        if b"<tei" in lowered:
            return "tei"
        return "xml"
    if head[:4] == b"PK\x03\x04":
        return "zip"
    lowered = content[:4096].lower()
    if b"<html" in lowered or b"<!doctype html" in lowered:
        return "html"
    if declared in ("application/pdf",):
        return "pdf"
    if declared in ("application/xml", "text/xml", "application/tei+xml"):
        return "xml"
    if declared.startswith("text/"):
        return "txt"
    return "unknown"
