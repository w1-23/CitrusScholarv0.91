import httpx
import pytest

from corpus.contracts import Identity
from corpus.providers import (
    Crossref,
    EuropePMCMetadata,
    IdentityConflict,
    OpenAlex,
    ProviderUnavailable,
    PubMed,
    Resolver,
    SemanticScholar,
    Unsupported,
)


def provider(cls, handler, **kwargs):
    return cls(httpx.Client(transport=httpx.MockTransport(handler)), **kwargs)


def test_crossref_normalizes_and_searches_only_on_a_confident_title():
    def handler(request):
        if request.url.path.endswith("/works/10.1000/a"):
            return httpx.Response(
                200,
                json={
                    "message": {
                        "DOI": "10.1000/A",
                        "title": ["Known paper"],
                        "published-print": {"date-parts": [[2024]]},
                    }
                },
            )
        return httpx.Response(
            200,
            json={
                "message": {
                    "items": [
                        {
                            "DOI": "10.1000/b",
                            "title": ["A different study"],
                            "issued": {"date-parts": [[2020]]},
                        },
                    ]
                }
            },
        )

    crossref = provider(Crossref, handler)
    record = crossref.lookup(Identity(doi="10.1000/a"))
    assert record.doi == "10.1000/a" and record.year == 2024
    assert crossref.search("Known paper", 2024) is None


def test_openalex_maps_ids_and_rejects_implausible_title_matches():
    def handler(request):
        if "/works/doi:" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "id": "https://openalex.org/W42",
                    "doi": "https://doi.org/10.1000/a",
                    "title": "Known paper",
                    "publication_year": 2024,
                    "ids": {
                        "pmid": "https://pubmed.ncbi.nlm.nih.gov/1234",
                        "pmcid": "https://www.ncbi.nlm.nih.gov/pmc/articles/PMC99",
                    },
                },
            )
        return httpx.Response(
            200, json={"results": [{"id": "W1", "title": "Something else", "publication_year": 1999}]}
        )

    openalex = provider(OpenAlex, handler)
    record = openalex.lookup(Identity(doi="10.1000/a"))
    assert (record.pmid, record.pmcid, record.openalex_id) == ("1234", "PMC99", "W42")
    assert openalex.search("Known paper", 2024) is None


def test_semantic_scholar_and_europe_pmc_map_external_ids():
    def s2(request):
        return httpx.Response(
            200,
            json={
                "paperId": "abc123",
                "title": "Known paper",
                "year": 2024,
                "externalIds": {"DOI": "10.1000/a", "PubMed": "1234", "PubMedCentral": "PMC99"},
            },
        )

    def epmc(request):
        return httpx.Response(
            200,
            json={
                "resultList": {
                    "result": [
                        {
                            "doi": "10.1000/a",
                            "pmid": "1234",
                            "pmcid": "PMC99",
                            "title": "Known paper",
                            "pubYear": "2024",
                        },
                    ]
                }
            },
        )

    s2_record = provider(SemanticScholar, s2).lookup(Identity(doi="10.1000/a"))
    epmc_record = provider(EuropePMCMetadata, epmc).lookup(Identity(doi="10.1000/a"))
    assert (s2_record.pmid, s2_record.pmcid, s2_record.semantic_scholar_id) == ("1234", "PMC99", "abc123")
    assert (epmc_record.doi, epmc_record.year) == ("10.1000/a", 2024)


def test_pubmed_resolves_doi_through_esearch_then_esummary():
    def handler(request):
        if request.url.path.endswith("/esearch.fcgi"):
            assert "10.1000/a[doi]" in request.url.params["term"]
            return httpx.Response(200, json={"esearchresult": {"idlist": ["1234"]}})
        return httpx.Response(
            200,
            json={
                "result": {
                    "1234": {
                        "title": "Known paper",
                        "pubdate": "2024 Jan",
                        "articleids": [
                            {"idtype": "doi", "value": "10.1000/a"},
                            {"idtype": "pmc", "value": "PMC99"},
                        ],
                    }
                }
            },
        )

    record = provider(PubMed, handler).lookup(Identity(doi="10.1000/a"))
    assert (record.pmid, record.pmcid, record.year) == ("1234", "PMC99", 2024)


def test_pubmed_has_no_title_search():
    with pytest.raises(Unsupported):
        provider(PubMed, lambda _: httpx.Response(200, json={})).search("Known paper")


def test_resolver_merges_and_refuses_conflicting_dois():
    def agreeing(request):
        if request.url.host == "api.crossref.org":
            return httpx.Response(200, json={"message": {"DOI": "10.1000/a", "title": ["Known paper"]}})
        if request.url.host == "api.openalex.org":
            return httpx.Response(
                200,
                json={
                    "id": "https://openalex.org/W1",
                    "doi": "https://doi.org/10.1000/a",
                    "title": "Known paper",
                    "ids": {"pmcid": "https://x/PMC99"},
                },
            )
        return httpx.Response(404)

    resolver = Resolver(
        [provider(Crossref, agreeing), provider(OpenAlex, agreeing), provider(PubMed, agreeing)]
    )
    merged = resolver.resolve(Identity(doi="10.1000/a"))
    assert (merged.doi, merged.pmcid) == ("10.1000/a", "PMC99")

    def conflicting(request):
        return httpx.Response(
            200,
            json={
                "message": {"DOI": "10.1000/other"} if request.url.host == "api.crossref.org" else "x",
                "id": "W1",
                "doi": "https://doi.org/10.1000/a",
                "title": "Known paper",
            },
        )

    with pytest.raises(IdentityConflict):
        Resolver([provider(Crossref, conflicting), provider(OpenAlex, conflicting)]).resolve(
            Identity(doi="10.1000/a")
        )


def test_resolver_turns_title_only_identity_into_a_doi():
    def handler(request):
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "id": "https://openalex.org/W7",
                        "doi": "https://doi.org/10.1000/found",
                        "title": "Plastome evolution in Aurantioideae",
                        "publication_year": 2026,
                    }
                ]
            },
        )

    resolved = Resolver([provider(OpenAlex, handler)]).resolve(
        Identity(title="Plastome evolution in Aurantioideae", publication_year=2026)
    )
    assert resolved.doi == "10.1000/found"


def test_provider_outage_is_reported_not_swallowed():
    def handler(request):
        raise httpx.ConnectTimeout("down", request=request)

    with pytest.raises(ProviderUnavailable):
        Resolver([provider(OpenAlex, handler)]).resolve(Identity(doi="10.1000/a"))


def test_numeric_pmcid_is_normalized_to_the_wire_contract():
    def handler(request):
        return httpx.Response(
            200,
            json={
                "id": "https://openalex.org/W1",
                "doi": "https://doi.org/10.1000/a",
                "title": "Known paper",
                "ids": {
                    "pmid": "https://pubmed.ncbi.nlm.nih.gov/1234",
                    "pmcid": "https://www.ncbi.nlm.nih.gov/pmc/articles/13645046",
                },
            },
        )

    record = provider(OpenAlex, handler).lookup(Identity(doi="10.1000/a"))
    assert record.pmcid == "PMC13645046"
    assert Identity(doi=record.doi, pmcid=record.pmcid).pmcid == "PMC13645046"


TITLE = "PCR-based detection of Candidatus Liberibacter asiaticus in citrus orchards across Nepal"


def test_preprint_and_published_versions_merge_into_one_work():
    def handler(request):
        if request.url.host == "api.crossref.org":
            return httpx.Response(
                200,
                json={
                    "message": {
                        "items": [
                            {
                                "DOI": "10.1101/2025.09.19.677271",
                                "title": [TITLE],
                            }
                        ]
                    }
                },
            )
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "id": "https://openalex.org/W1",
                        "doi": "https://doi.org/10.1371/journal.pone.0333726",
                        "title": TITLE,
                    }
                ]
            },
        )

    merged = Resolver([provider(Crossref, handler), provider(OpenAlex, handler)]).resolve(
        Identity(title=TITLE)
    )
    assert merged.doi == "10.1371/journal.pone.0333726"
    assert merged.alternate_dois == ["10.1101/2025.09.19.677271"]


def test_two_published_dois_for_the_same_title_are_still_a_conflict():
    def handler(request):
        if request.url.host == "api.crossref.org":
            return httpx.Response(200, json={"message": {"DOI": "10.1000/published-a", "title": [TITLE]}})
        return httpx.Response(
            200,
            json={
                "id": "https://openalex.org/W2",
                "doi": "https://doi.org/10.1000/published-b",
                "title": TITLE,
            },
        )

    with pytest.raises(IdentityConflict):
        Resolver([provider(Crossref, handler), provider(OpenAlex, handler)]).resolve(
            Identity(doi="10.1000/published-a")
        )
