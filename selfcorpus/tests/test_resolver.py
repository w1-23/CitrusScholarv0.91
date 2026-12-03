import pytest

from corpus.resolvers.fulltext import FulltextResolver
from corpus.sources.base import Location, ProviderError


def loc(provider, url, format="xml", version="published", license_hint="cc by 4.0"):
    return Location(provider=provider, url=url, format=format, version_type=version, license_hint=license_hint)


class FakeProvider:
    """Mimics a source that returns (locations, record), like PMC/EPMC."""

    def __init__(self, locations=None, match=None, error=None):
        self.locations = locations or []
        self.match = match or {}
        self.error = error
        self.calls = []

    def discover(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.locations, self.match


class FakeListProvider(FakeProvider):
    """Mimics a source that returns a bare list, like OpenAlex/Unpaywall."""

    def discover(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.locations


def test_merges_ranks_and_dedupes():
    pmc = FakeProvider([loc("pmc_oa", "https://pmc/1.xml")])
    epmc = FakeProvider([loc("europe_pmc", "https://epmc/1.xml")])
    unpaywall = FakeListProvider([loc("unpaywall", "https://repo/1.pdf", "pdf", license_hint="")])
    resolver = FulltextResolver(db=None, providers={"pmc_oa": pmc, "europe_pmc": epmc, "unpaywall": unpaywall})
    result = resolver.resolve(doi="10.1000/x", pmcid="PMC1")
    assert [item.provider for item in result.locations] == ["pmc_oa", "europe_pmc", "unpaywall"]
    assert result.best.provider == "pmc_oa"


def test_a_broken_source_never_blocks_the_others():
    broken = FakeListProvider(error=ProviderError("boom"))
    working = FakeProvider([loc("europe_pmc", "https://epmc/1.xml")])
    resolver = FulltextResolver(db=None, providers={"openalex": broken, "europe_pmc": working})
    result = resolver.resolve(doi="10.1000/x")
    assert len(result.locations) == 1
    assert result.errors["openalex"].startswith("ProviderError")


def test_europe_pmc_pmcid_triggers_pmc_second_pass():
    epmc = FakeProvider([], match={"pmcid": "PMC42", "license": "cc by", "isOpenAccess": "Y"})
    pmc = FakeProvider([loc("pmc_oa", "https://pmc/42.xml")])
    resolver = FulltextResolver(db=None, providers={"europe_pmc": epmc, "pmc_oa": pmc})
    result = resolver.resolve(doi="10.1000/x")
    assert pmc.calls and pmc.calls[0]["pmcid"] == "PMC42"
    assert result.best.provider == "pmc_oa"


def test_no_providers_returns_empty():
    result = FulltextResolver(db=None, providers={}).resolve(doi="10.1000/x")
    assert result.locations == [] and result.errors == {}
