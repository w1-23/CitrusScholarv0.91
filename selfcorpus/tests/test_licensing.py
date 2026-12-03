import pytest

from corpus.licensing.evidence import LicenceDenied, LicenceUnverified, cross_check, jats_licence, require_allowed

CC_BY = b"""<article xmlns:xlink="http://www.w3.org/1999/xlink"><front><article-meta><permissions>
<license xlink:href="https://creativecommons.org/licenses/by/4.0/"><license-p>CC BY 4.0</license-p></license>
</permissions></article-meta></front><body><p>x</p></body></article>"""

NC = b"""<article xmlns:xlink="http://www.w3.org/1999/xlink"><front><article-meta><permissions>
<license xlink:href="https://creativecommons.org/licenses/by-nc/4.0/"></license>
</permissions></article-meta></front></article>"""


def test_cc_by_is_verified():
    verdict = jats_licence(CC_BY)
    assert verdict.rights == "CC-BY-4.0" and verdict.allowed


def test_nc_is_rejected():
    with pytest.raises(LicenceDenied):
        jats_licence(NC)


def test_missing_licence_is_unverified():
    with pytest.raises(LicenceUnverified):
        jats_licence(b"<article><front><article-meta/></front></article>")


def test_pmc_code_must_agree():
    verdict = jats_licence(CC_BY)
    assert cross_check(verdict, "CC BY").rights == "CC-BY-4.0"
    with pytest.raises(LicenceUnverified):
        cross_check(verdict, "CC BY-NC-ND")