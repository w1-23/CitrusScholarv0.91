"""Free-source registry: what each source can do, at what limit, under which terms.

Official limits and our own conservative limits are kept apart on purpose: a
provider that publishes no rate limit is not an invitation to request freely.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ProviderPolicy:
    name: str
    capability: str  # fulltext | location | metadata
    official_limit: str
    local_safe_rps: float
    daily_files: int | None
    daily_usd: float | None
    policy_url: str
    terms_url: str
    last_verified_at: str
    enabled: bool = True
    circuit_failures: int = 5
    circuit_seconds: int = 600


REGISTRY: dict[str, ProviderPolicy] = {
    "pmc_oa": ProviderPolicy(
        name="pmc_oa",
        capability="fulltext",
        official_limit="official channels only (Cloud Service / OAI-PMH / E-Utilities / BioC); no published rps",
        local_safe_rps=2.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://pmc.ncbi.nlm.nih.gov/tools/pmcaws/",
        terms_url="https://www.ncbi.nlm.nih.gov/home/about/policies/",
        last_verified_at="2026-12-02",
    ),
    "europe_pmc": ProviderPolicy(
        name="europe_pmc",
        capability="fulltext",
        official_limit="no published rps; REST usage policy applies",
        local_safe_rps=2.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://europepmc.org/RestfulWebService",
        terms_url="https://europepmc.org/terms",
        last_verified_at="2026-12-02",
    ),
    "openalex": ProviderPolicy(
        name="openalex",
        capability="fulltext",
        official_limit="30 requests/s; fulltext files cost $0.01 and 100 credits each",
        local_safe_rps=5.0,
        daily_files=70,
        daily_usd=1.00,
        policy_url="https://help.openalex.org/access/fulltext/",
        terms_url="https://openalex.org/about#terms",
        last_verified_at="2026-12-02",
    ),
    "unpaywall": ProviderPolicy(
        name="unpaywall",
        capability="location",
        official_limit="10 requests/s",
        local_safe_rps=10.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://unpaywall.org/products/api",
        terms_url="https://unpaywall.org/legal",
        last_verified_at="2026-12-02",
    ),
    "biorxiv": ProviderPolicy(
        name="biorxiv",
        capability="fulltext",
        official_limit="no published rps; 30 results per call",
        local_safe_rps=1.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://api.biorxiv.org/",
        terms_url="https://www.biorxiv.org/about/terms",
        last_verified_at="2026-12-02",
    ),
    "zenodo": ProviderPolicy(
        name="zenodo",
        capability="fulltext",
        official_limit="guest 60 requests/min; search 30 requests/min",
        local_safe_rps=0.5,
        daily_files=None,
        daily_usd=None,
        policy_url="https://developers.zenodo.org/",
        terms_url="https://zenodo.org/policies",
        last_verified_at="2026-12-02",
    ),
    "hal": ProviderPolicy(
        name="hal",
        capability="fulltext",
        official_limit="no published rps",
        local_safe_rps=1.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://api.archives-ouvertes.fr/docs/search",
        terms_url="https://hal.science/legal",
        last_verified_at="2026-12-02",
    ),
    "openaire": ProviderPolicy(
        name="openaire",
        capability="location",
        official_limit="anonymous 60 requests/hour",
        local_safe_rps=1.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://graph.openaire.eu/docs/access/",
        terms_url="https://www.openaire.eu/privacy-policy",
        last_verified_at="2026-12-02",
    ),
    "doaj": ProviderPolicy(
        name="doaj",
        capability="metadata",
        official_limit="no published rps",
        local_safe_rps=1.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://doaj.org/api/v3/docs",
        terms_url="https://doaj.org/terms",
        last_verified_at="2026-12-02",
    ),
    "oai_pmh": ProviderPolicy(
        name="oai_pmh",
        capability="location",
        official_limit="per-repository policy",
        local_safe_rps=1.0,
        daily_files=None,
        daily_usd=None,
        policy_url="https://www.openarchives.org/pmh/",
        terms_url="https://www.openarchives.org/pmh/",
        last_verified_at="2026-12-02",
    ),
    "arxiv": ProviderPolicy(
        name="arxiv",
        capability="fulltext",
        official_limit="relevant requests ~1 per 3 seconds",
        local_safe_rps=0.33,
        daily_files=None,
        daily_usd=None,
        policy_url="https://info.arxiv.org/help/api/index.html",
        terms_url="https://info.arxiv.org/help/api/tou.html",
        last_verified_at="2026-12-02",
        enabled=False,  # 403 on this network; re-enable after verification
    ),
    "agris": ProviderPolicy(
        name="agris",
        capability="metadata",
        official_limit="no public machine access observed",
        local_safe_rps=0.5,
        daily_files=None,
        daily_usd=None,
        policy_url="https://www.fao.org/agris/agris-ods",
        terms_url="https://www.fao.org/contact-us/terms/en/",
        last_verified_at="2026-12-02",
        enabled=False,
    ),
}

FULLTEXT_ORDER = ("pmc_oa", "europe_pmc", "openalex", "biorxiv", "zenodo", "hal")
LOCATION_ORDER = ("unpaywall", "openaire")


def policy(name: str) -> ProviderPolicy:
    try:
        return REGISTRY[name]
    except KeyError:
        raise KeyError(f"unknown provider: {name}") from None


def enabled_providers(capability: str | None = None) -> list[ProviderPolicy]:
    items = [item for item in REGISTRY.values() if item.enabled]
    if capability:
        items = [item for item in items if item.capability == capability]
    return items
