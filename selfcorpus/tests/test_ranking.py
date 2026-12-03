from corpus.resolvers.ranking import rank, score
from corpus.sources.base import Location


def make(provider="pmc_oa", format="xml", version="published", license_hint="cc by 4.0", url="https://a/1"):
    return Location(provider=provider, url=url, format=format, version_type=version, license_hint=license_hint)


def test_verified_license_beats_metadata_hint():
    strong = make(provider="pmc_oa", license_hint="cc by 4.0", url="https://a/strong")
    weak = make(provider="openalex", format="tei", license_hint="cc-by", url="https://a/weak")
    assert score(strong) > score(weak)
    assert rank([weak, strong])[0] is strong


def test_version_beats_format():
    published_pdf = make(format="pdf", version="published", url="https://a/pub")
    preprint_xml = make(format="xml", version="preprint", url="https://a/pre")
    assert rank([preprint_xml, published_pdf])[0].version_type == "published"


def test_format_order_within_same_version():
    xml = make(format="xml", url="https://a/xml")
    pdf = make(format="pdf", url="https://a/pdf")
    html = make(format="html", url="https://a/html")
    ordered = [item.format for item in rank([html, pdf, xml])]
    assert ordered == ["xml", "pdf", "html"]


def test_duplicate_urls_collapse():
    first = make(url="https://a/1?x=1", provider="pmc_oa")
    duplicate = make(url="https://a/1?x=2", provider="openalex")
    assert len(rank([first, duplicate])) == 1


def test_source_preference_between_equals():
    pmc = make(provider="pmc_oa", url="https://a/pmc")
    epmc = make(provider="europe_pmc", url="https://a/epmc")
    openalex = make(provider="openalex", format="tei", url="https://a/oa")
    assert rank([openalex, epmc, pmc])[0].provider == "pmc_oa"
