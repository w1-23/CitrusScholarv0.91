"""Europe PMC adapter. Candidate-supplied URLs are never fetched."""

from datetime import UTC, datetime
from hashlib import sha256
from urllib.parse import urlsplit
from xml.etree.ElementTree import ParseError

import httpx
from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import fromstring

from .artifacts import AcquiredArticle, ReviewRequired
from .jats import to_markdown
from .contracts import Identity

BASE = "https://www.ebi.ac.uk/europepmc/webservices/rest"
MAX_XML = 16 * 1024 * 1024
XLINK = "{http://www.w3.org/1999/xlink}href"


def _text(element):
    return " ".join(" ".join(element.itertext()).split()) if element is not None else ""


def verify_article(xml: bytes, pmcid: str, doi: str, evidence_url: str):
    if len(xml) > MAX_XML:
        raise ReviewRequired("fulltext_too_large")
    try:
        article = fromstring(xml)
    except (ParseError, DefusedXmlException) as exc:
        raise ReviewRequired("invalid_jats") from exc
    if article.tag != "article" or not article.findall("./body//p"):
        raise ReviewRequired("missing_article_body")
    meta = article.find("./front/article-meta")
    if meta is None:
        raise ReviewRequired("missing_article_metadata")
    ids = {(item.get("pub-id-type"), _text(item).lower()) for item in meta.findall("article-id")}
    if ("doi", doi.lower()) not in ids or not any(
        (kind, value) in ids for kind in ("pmc", "pmcid") for value in (pmcid.lower(), pmcid[3:])
    ):
        raise ReviewRequired("fulltext_identity_mismatch")
    title = _text(meta.find("./title-group/article-title"))
    if not title:
        raise ReviewRequired("missing_article_title")
    licenses = meta.findall("./permissions/license")
    if len(licenses) != 1:
        raise ReviewRequired("ambiguous_article_license")
    license_tag = licenses[0]
    links = {el.get(XLINK) or el.get("href") for el in license_tag.iter()}
    links.discard(None)
    for link in links:
        parsed = urlsplit(link)
        if parsed.scheme not in ("https", "http") or parsed.netloc != "creativecommons.org":
            continue
        rule = {"/licenses/by/4.0": "CC-BY-4.0", "/publicdomain/zero/1.0": "CC0-1.0"}
        rights = rule.get(parsed.path.rstrip("/"))
        if rights and len(links) == 1 and not parsed.query and not parsed.fragment:
            # RAGFlow cannot parse JATS XML; store a faithful Markdown rendition.
            markdown = to_markdown(article).encode("utf-8")
            return AcquiredArticle(
                doi,
                pmcid,
                title,
                rights,
                "https://creativecommons.org" + parsed.path,
                evidence_url,
                _text(license_tag)[:2000],
                datetime.now(UTC).isoformat(),
                sha256(markdown).hexdigest(),
                markdown,
                extension="md",
                mime="text/markdown",
            )
    raise ReviewRequired("license_not_on_auto_acquisition_allowlist")


class EuropePMC:
    def __init__(self, client: httpx.Client):
        self.client = client

    def acquire(self, identity: Identity):
        if identity.pmcid:
            query = "PMCID:" + identity.pmcid
        elif identity.pmid:
            query = "EXT_ID:" + identity.pmid + " AND SRC:MED"
        elif identity.doi:
            query = 'DOI:"' + identity.doi.replace('"', '\\"') + '"'
        else:
            raise ReviewRequired("verified_external_id_required")
        response = self.client.get(
            BASE + "/search",
            params={
                "query": query,
                "format": "json",
                "resultType": "core",
                "pageSize": 10,
            },
            follow_redirects=False,
        )
        response.raise_for_status()
        candidates = response.json()["resultList"]["result"]
        matching = []
        for item in candidates:
            doi, pmcid, pmid = (item.get(k) or "" for k in ("doi", "pmcid", "pmid"))
            if (identity.doi and doi.lower() != identity.doi) or (identity.pmcid and pmcid != identity.pmcid):
                continue
            if identity.pmid and pmid != identity.pmid:
                continue
            if (
                doi
                and pmcid
                and item.get("isOpenAccess") == "Y"
                and item.get("license", "").lower()
                in (
                    "cc by",
                    "cc by 4.0",
                    "cc0",
                    "cc0 1.0",
                )
            ):
                matching.append((doi.lower(), pmcid))
        if len(set(matching)) != 1:
            raise ReviewRequired("no_unique_open_access_identity_with_license")
        doi, pmcid = matching[0]
        verified = Identity(doi=doi, pmcid=pmcid)
        url = BASE + "/" + verified.pmcid + "/fullTextXML"
        result = bytearray()
        with self.client.stream("GET", url, follow_redirects=False) as response:
            response.raise_for_status()
            mime = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
            if mime not in ("application/xml", "text/xml", "application/jats+xml"):
                raise ReviewRequired("unexpected_fulltext_mime")
            for block in response.iter_bytes(chunk_size=65536):
                if len(result) + len(block) > MAX_XML:
                    raise ReviewRequired("fulltext_too_large")
                result.extend(block)
        return verify_article(bytes(result), pmcid, doi, url)
