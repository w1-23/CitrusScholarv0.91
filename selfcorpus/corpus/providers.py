"""Discovery/metadata providers. Fixed origins only; candidate URLs are never fetched.

Each provider reports honest capability and raises `Unsupported` instead of
guessing. Resolution merges identifiers and refuses to merge conflicting DOIs.
"""

import re
from dataclasses import dataclass, fields
from typing import ClassVar

import httpx

USER_AGENT = "SelfCorpus/0.1 (+https://github.com/w1-23/CitrusScholar)"
CONTACT = "SELFCORPUS_CONTACT_EMAIL"


class Unsupported(Exception):
    pass


class IdentityConflict(Exception):
    pass


class ProviderUnavailable(Exception):
    pass


PREPRINT_PREFIXES = ("10.1101/", "10.21203/", "10.48550/", "10.36227/", "10.20944/", "10.31219/", "10.2139/")


def is_preprint(doi):
    return bool(doi) and doi.lower().startswith(PREPRINT_PREFIXES)


@dataclass(slots=True)
class Metadata:
    doi: str | None = None
    pmid: str | None = None
    pmcid: str | None = None
    openalex_id: str | None = None
    semantic_scholar_id: str | None = None
    title: str = ""
    year: int | None = None
    alternate_dois: list[str] | None = None

    def merge(self, other):
        for field in fields(self):
            if field.name == "alternate_dois":
                continue
            mine, theirs = getattr(self, field.name), getattr(other, field.name)
            if mine in (None, "") and theirs not in (None, ""):
                setattr(self, field.name, theirs)

    def conflicts(self) -> list[str]:
        return []


class Provider:
    name = "base"
    capabilities: ClassVar[dict] = {"lookup": False, "title_search": False}

    def __init__(self, client: httpx.Client, contact: str = ""):
        self.client = client
        self.contact = contact

    def _get(self, url, *, params=None, accept="application/json"):
        try:
            response = self.client.get(
                url,
                params=params,
                headers={"User-Agent": USER_AGENT, "Accept": accept},
                follow_redirects=False,
            )
        except httpx.HTTPError as exc:
            raise ProviderUnavailable(f"{self.name}: {type(exc).__name__}") from exc
        if response.status_code == 404:
            return None
        if response.status_code == 429:
            raise ProviderUnavailable(f"{self.name}: rate limited")
        if response.status_code >= 400:
            raise ProviderUnavailable(f"{self.name}: HTTP {response.status_code}")
        try:
            return response.json()
        except ValueError as exc:
            raise ProviderUnavailable(f"{self.name}: non-JSON response") from exc

    def lookup(self, identity) -> Metadata | None:
        raise Unsupported(f"{self.name} has no identifier lookup")

    def search(self, title: str, year: int | None = None) -> Metadata | None:
        raise Unsupported(f"{self.name} has no title search")


def _doi(value):
    return (value or "").strip().lower().removeprefix("https://doi.org/").removeprefix("doi:") or None


def _pmcid(value):
    """Providers return PMC123, a bare number, or a full URL; the wire contract always wants PMC123."""
    text = (value or "").strip().upper()
    if not text:
        return None
    digits = re.sub(r"[^0-9]", "", text.rstrip("/").rsplit("/", 1)[-1])
    return "PMC" + digits if digits else None


def _pmid(value):
    text = (value or "").strip()
    return text if text.isdigit() else None


class Crossref(Provider):
    name = "crossref"
    capabilities: ClassVar[dict] = {"lookup": True, "title_search": True}

    @staticmethod
    def _record(item):
        year = None
        for key in ("published-print", "published-online", "issued"):
            parts = (item.get(key) or {}).get("date-parts") or [[None]]
            if parts and parts[0] and parts[0][0]:
                year = int(parts[0][0])
                break
        return Metadata(
            doi=_doi(item.get("DOI")),
            title=(item.get("title") or [""])[0],
            year=year,
        )

    def lookup(self, identity):
        if not identity.doi:
            raise Unsupported("crossref lookup needs a DOI")
        data = self._get(f"https://api.crossref.org/works/{identity.doi}")
        return self._record(data["message"]) if data else None

    def search(self, title, year=None):
        params = {"query.bibliographic": title, "rows": 5, "select": "DOI,title,issued"}
        if self.contact:
            params["mailto"] = self.contact
        data = self._get("https://api.crossref.org/works", params=params)
        if not data or not data.get("message", {}).get("items"):
            return None
        candidates = [self._record(item) for item in data["message"]["items"]]
        return _best_title_match(title, year, candidates)


class OpenAlex(Provider):
    name = "openalex"
    capabilities: ClassVar[dict] = {"lookup": True, "title_search": True}

    @staticmethod
    def _record(item):
        ids = item.get("ids") or {}
        return Metadata(
            doi=_doi(item.get("doi")),
            pmid=_pmid((ids.get("pmid") or "").rstrip("/").split("/")[-1]),
            pmcid=_pmcid(ids.get("pmcid")),
            openalex_id=(item.get("id") or "").rstrip("/").split("/")[-1] or None,
            title=item.get("title") or item.get("display_name") or "",
            year=item.get("publication_year"),
        )

    def lookup(self, identity):
        path = None
        if identity.doi:
            path = f"https://api.openalex.org/works/doi:{identity.doi}"
        elif identity.openalex_id:
            path = f"https://api.openalex.org/works/{identity.openalex_id}"
        elif identity.pmid:
            return self._search_ids(f"pmid:{identity.pmid}")
        if not path:
            raise Unsupported("openalex lookup needs DOI, OpenAlex ID or PMID")
        data = self._get(path)
        return self._record(data) if data else None

    def _search_ids(self, term):
        data = self._get("https://api.openalex.org/works", params={"filter": term, "per-page": 1})
        results = (data or {}).get("results") or []
        return self._record(results[0]) if results else None

    def search(self, title, year=None):
        params = {"search": title, "per-page": 5}
        if self.contact:
            params["mailto"] = self.contact
        data = self._get("https://api.openalex.org/works", params=params)
        candidates = [self._record(item) for item in (data or {}).get("results") or []]
        return _best_title_match(title, year, candidates)


class SemanticScholar(Provider):
    name = "semantic_scholar"
    capabilities: ClassVar[dict] = {"lookup": True, "title_search": True}
    FIELDS = "title,year,externalIds"

    def _record(self, item):
        ids = item.get("externalIds") or {}
        return Metadata(
            doi=_doi(ids.get("DOI")),
            pmid=_pmid(ids.get("PubMed")),
            pmcid=_pmcid(ids.get("PubMedCentral")),
            semantic_scholar_id=item.get("paperId"),
            title=item.get("title") or "",
            year=item.get("year"),
        )

    def lookup(self, identity):
        if identity.doi:
            key = f"DOI:{identity.doi}"
        elif identity.semantic_scholar_id:
            key = identity.semantic_scholar_id
        else:
            raise Unsupported("semantic scholar lookup needs DOI or paper ID")
        data = self._get(
            f"https://api.semanticscholar.org/graph/v1/paper/{key}", params={"fields": self.FIELDS}
        )
        return self._record(data) if data else None

    def search(self, title, year=None):
        params = {"query": title, "limit": 5, "fields": self.FIELDS}
        data = self._get("https://api.semanticscholar.org/graph/v1/paper/search", params=params)
        candidates = [self._record(item) for item in (data or {}).get("data") or []]
        return _best_title_match(title, year, candidates)


class PubMed(Provider):
    name = "pubmed"
    capabilities: ClassVar[dict] = {"lookup": True, "title_search": False}
    BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"

    def _summary(self, pmid):
        data = self._get(f"{self.BASE}/esummary.fcgi", params={"db": "pubmed", "id": pmid, "retmode": "json"})
        item = ((data or {}).get("result") or {}).get(pmid)
        if not item or "error" in item:
            return None
        ids = {entry.get("idtype"): entry.get("value") for entry in item.get("articleids") or []}
        return Metadata(
            doi=_doi(ids.get("doi")),
            pmid=_pmid(pmid),
            pmcid=_pmcid(ids.get("pmc")),
            title=item.get("title") or "",
            year=int((item.get("pubdate") or "0")[:4]) if (item.get("pubdate") or "")[:4].isdigit() else None,
        )

    def lookup(self, identity):
        if identity.pmid:
            return self._summary(identity.pmid)
        if not identity.doi:
            raise Unsupported("pubmed lookup needs PMID or DOI")
        data = self._get(
            f"{self.BASE}/esearch.fcgi",
            params={"db": "pubmed", "term": f"{identity.doi}[doi]", "retmode": "json"},
        )
        ids = ((data or {}).get("esearchresult") or {}).get("idlist") or []
        return self._summary(ids[0]) if ids else None


class EuropePMCMetadata(Provider):
    name = "europe_pmc"
    capabilities: ClassVar[dict] = {"lookup": True, "title_search": True}
    BASE = "https://www.ebi.ac.uk/europepmc/webservices/rest"

    @staticmethod
    def _record(item):
        return Metadata(
            doi=_doi(item.get("doi")),
            pmid=_pmid(item.get("pmid")),
            pmcid=_pmcid(item.get("pmcid")),
            title=item.get("title") or "",
            year=int(item["pubYear"]) if str(item.get("pubYear") or "").isdigit() else None,
        )

    def _query(self, query):
        data = self._get(
            f"{self.BASE}/search",
            params={"query": query, "format": "json", "resultType": "lite", "pageSize": 5},
        )
        results = ((data or {}).get("resultList") or {}).get("result") or []
        return [self._record(item) for item in results]

    def lookup(self, identity):
        if identity.doi:
            query = f'DOI:"{identity.doi}"'
        elif identity.pmcid:
            query = f"PMCID:{identity.pmcid}"
        elif identity.pmid:
            query = f"EXT_ID:{identity.pmid} AND SRC:MED"
        else:
            raise Unsupported("europe pmc lookup needs DOI, PMID or PMCID")
        records = self._query(query)
        return records[0] if records else None

    def search(self, title, year=None):
        escaped = title.replace('"', " ")
        return _best_title_match(title, year, self._query(f'TITLE:"{escaped}"'))


def _normalize_title(value):
    return " ".join(
        "".join(ch.lower() if ch.isalnum() or ch.isspace() else " " for ch in value or "").split()
    )


def _titles_agree(primary, others):
    wanted = _normalize_title(primary)
    if not wanted:
        return False
    for other in others:
        got = _normalize_title(other)
        if got and len(set(wanted.split()) & set(got.split())) / max(len(set(wanted.split())), 1) >= 0.85:
            return True
    return False


def _best_title_match(title, year, candidates):
    wanted = _normalize_title(title)
    if not wanted:
        return None
    best, score = None, 0.0
    for candidate in candidates:
        got = _normalize_title(candidate.title)
        if not got:
            continue
        overlap = len(set(wanted.split()) & set(got.split())) / max(len(set(wanted.split())), 1)
        if year and candidate.year and abs(candidate.year - year) > 1:
            overlap -= 0.3
        if overlap > score:
            best, score = candidate, overlap
    return best if score >= 0.8 else None


class Resolver:
    """Merge identifiers from every provider that can answer, refusing conflicts."""

    def __init__(self, providers):
        self.providers = providers

    @property
    def capabilities(self):
        return {provider.name: dict(provider.capabilities) for provider in self.providers}

    def resolve(self, identity) -> Metadata:
        has_id = any(
            (identity.doi, identity.pmid, identity.pmcid, identity.openalex_id, identity.semantic_scholar_id)
        )
        merged = Metadata(
            doi=identity.doi,
            pmid=identity.pmid,
            pmcid=identity.pmcid,
            openalex_id=identity.openalex_id,
            semantic_scholar_id=identity.semantic_scholar_id,
            title=identity.title or "",
            year=identity.publication_year,
        )
        records, errors = [], []
        for provider in self.providers:
            try:
                record = (
                    provider.lookup(identity)
                    if has_id and provider.capabilities["lookup"]
                    else provider.search(identity.title or "", identity.publication_year)
                    if provider.capabilities["title_search"]
                    else None
                )
            except (Unsupported, ProviderUnavailable) as exc:
                errors.append(str(exc))
                continue
            if record:
                records.append(record)
        if not records:
            if errors:
                raise ProviderUnavailable("; ".join(errors[:3]))
            return merged
        dois = {record.doi for record in records if record.doi}
        if merged.doi:
            dois.add(merged.doi)
        if len(dois) > 1:
            published = [doi for doi in dois if not is_preprint(doi)]
            preprints = [doi for doi in dois if is_preprint(doi)]
            titled = [record for record in records if record.title]
            same_work = _titles_agree(
                identity.title or (titled[0].title if titled else ""), [r.title for r in titled]
            )
            if len(published) == 1 and preprints and same_work:
                merged.doi = published[0]
                merged.alternate_dois = sorted(preprints)
                dois = {published[0]}
            else:
                raise IdentityConflict(f"providers disagree on DOI: {', '.join(sorted(dois))}")
        elif dois and not merged.doi:
            merged.doi = next(iter(dois))
        for record in records:
            if record.doi and record.doi != merged.doi:
                continue
            merged.merge(record)
        return merged
