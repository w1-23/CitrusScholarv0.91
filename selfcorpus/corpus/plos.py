"""PLOS ONE published PDFs with Crossref and publisher-side license evidence."""

import json
import re
from datetime import UTC, datetime
from hashlib import sha256
from html.parser import HTMLParser
from io import BytesIO
from urllib.parse import urlencode

import httpx
from pypdf import PdfReader
from pypdf.errors import PdfReadError

from .artifacts import AcquiredArticle, ReviewRequired
from .contracts import Identity

BASE = "https://journals.plos.org/plosone/article"
CC = "https://creativecommons.org/licenses/by/4.0/"


def fetch(client: httpx.Client, url, expected, maximum, *, params=None):
    body = bytearray()
    with client.stream("GET", url, params=params, follow_redirects=False) as response:
        response.raise_for_status()
        if response.headers.get("content-type", "").split(";", 1)[0].lower().strip() != expected:
            raise ReviewRequired("unexpected_source_media_type")
        for block in response.iter_bytes(chunk_size=65536):
            if len(body) + len(block) > maximum:
                raise ReviewRequired("provider_response_too_large")
            body.extend(block)
    return bytes(body)


class PublisherMetadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta = {}
        self.links = set()

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "meta" and values.get("name") and values.get("content"):
            self.meta.setdefault(values["name"], set()).add(values["content"])
        if tag == "a" and values.get("href"):
            self.links.add(values["href"])


class PlosOne:
    def __init__(self, client: httpx.Client):
        self.client = client

    @staticmethod
    def supports(identity: Identity):
        return bool(identity.doi and re.fullmatch(r"10\.1371/journal\.pone\.[0-9]+", identity.doi))

    def acquire(self, identity: Identity):
        doi = identity.doi
        if not self.supports(identity):
            raise ReviewRequired("outside_verified_publisher_scope")
        crossref = "https://api.crossref.org/works/" + doi

        record = json.loads(fetch(self.client, crossref, "application/json", 1_000_000))["message"]
        if record.get("DOI", "").lower() != doi or not record.get("title"):
            raise ReviewRequired("crossref_identity_mismatch")
        vor = [entry for entry in record.get("license", []) if entry.get("content-version") == "vor"]
        if not vor or any(
            e.get("URL", "").replace("http://", "https://", 1) != CC or e.get("delay-in-days") != 0
            for e in vor
        ):
            raise ReviewRequired("crossref_has_no_unambiguous_published_version_license")
        page = BASE + "?" + urlencode({"id": doi})
        pdf_url = BASE + "/file?id=" + doi + "&type=printable"
        parser = PublisherMetadata()
        parser.feed(fetch(self.client, page, "text/html", 2_000_000).decode("utf-8"))
        if parser.meta.get("citation_doi") != {doi} or parser.meta.get("citation_pdf_url") != {pdf_url}:
            raise ReviewRequired("publisher_pdf_identity_mismatch")
        if not any(link in parser.links for link in (CC, CC.replace("https:", "http:"))):
            raise ReviewRequired("publisher_license_not_confirmed")
        content = fetch(self.client, pdf_url, "application/pdf", 20 * 1024 * 1024)
        if not content.startswith(b"%PDF-") or b"%%EOF" not in content[-1024:]:
            raise ReviewRequired("invalid_pdf_signature")
        try:
            reader = PdfReader(BytesIO(content), strict=True)
            if reader.is_encrypted or not 1 <= len(reader.pages) <= 500:
                raise ReviewRequired("encrypted_or_unsupported_pdf")
            first = reader.pages[0].extract_text()
        except (PdfReadError, UnicodeError, ValueError, TypeError, KeyError) as exc:
            raise ReviewRequired("invalid_pdf_structure") from exc
        if doi not in re.sub(r"\s+", "", first).lower():
            raise ReviewRequired("pdf_first_page_doi_not_verified")
        evidence = f"Crossref published version reports CC BY 4.0: {crossref}. Publisher page links the same DOI, PDF and license."
        return AcquiredArticle(
            doi,
            identity.pmcid,
            record["title"][0],
            "CC-BY-4.0",
            CC,
            page,
            evidence,
            datetime.now(UTC).isoformat(),
            sha256(content).hexdigest(),
            content,
            "pdf",
            "application/pdf",
        )
