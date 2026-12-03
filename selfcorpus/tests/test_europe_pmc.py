import httpx
import pytest

from corpus.contracts import Identity
from corpus.europe_pmc import EuropePMC, ReviewRequired, verify_article

DOI = "10.1000/example"
PMCID = "PMC123"
XML = b"""<article xmlns:xlink="http://www.w3.org/1999/xlink"><front><article-meta>
<article-id pub-id-type="doi">10.1000/example</article-id><article-id pub-id-type="pmc">123</article-id>
<title-group><article-title>Example article</article-title></title-group><permissions>
<license xlink:href="https://creativecommons.org/licenses/by/4.0/"><license-p>CC BY 4.0</license-p></license>
</permissions></article-meta></front><body><sec><p>Full-text paragraph.</p></sec></body></article>"""


def test_fixed_origin_and_version_bound_license():
    def mock(request):
        assert request.url.host == "www.ebi.ac.uk"
        if request.url.path.endswith("/search"):
            return httpx.Response(
                200,
                json={
                    "resultList": {
                        "result": [
                            {
                                "doi": DOI,
                                "pmcid": PMCID,
                                "isOpenAccess": "Y",
                                "license": "cc by",
                            }
                        ]
                    }
                },
            )
        assert request.url.path.endswith("/PMC123/fullTextXML")
        return httpx.Response(200, content=XML, headers={"content-type": "application/xml"})

    with httpx.Client(transport=httpx.MockTransport(mock), trust_env=False) as client:
        artifact = EuropePMC(client).acquire(Identity(doi=DOI))
    assert artifact.rights == "CC-BY-4.0" and artifact.title == "Example article"
    assert len(artifact.content_hash) == 64


@pytest.mark.parametrize(
    "xml",
    [
        XML.replace(b"/by/4.0", b"/by-nc/4.0"),
        XML.replace(b"example</article-id", b"wrong</article-id"),
        XML.replace(b"<p>Full-text paragraph.</p>", b""),
    ],
)
def test_missing_identity_body_or_rights_fails_closed(xml):
    with pytest.raises(ReviewRequired):
        verify_article(xml, PMCID, DOI, "https://example.org")
