import hashlib
import json

import httpx
import pytest

from corpus.sources.base import ProviderError
from corpus.sources.pmc_oa import BUCKET, PmcOa

PMCID = "PMC123"
XML_BODY = b"<article><body><p>text</p></body></article>"
PDF_BODY = b"%PDF-1.7\nfake\n"


class FakeBudget:
    def run(self, provider, kind, work_id, call, files=1, usd=0.0):
        return call()


def _listing(*versions):
    prefixes = "".join(f"<CommonPrefixes><Prefix>{PMCID}.{v}/</Prefix></CommonPrefixes>" for v in versions)
    return (
        '<?xml version="1.0"?><ListBucketResult>'
        f"{prefixes}</ListBucketResult>"
    ).encode()


def _record(version=2, retracted=False, manuscript=False, license_code="CC BY"):
    xml_md5 = hashlib.md5(XML_BODY).hexdigest()
    pdf_md5 = hashlib.md5(PDF_BODY).hexdigest()
    payload = {
        "pmcid": PMCID,
        "version": version,
        "doi": "10.1000/example",
        "pmid": "1",
        "title": "Example",
        "license_code": license_code,
        "is_pmc_openaccess": True,
        "is_manuscript": manuscript,
        "is_historical_ocr": False,
        "is_retracted": retracted,
        "xml_url": f"s3://pmc-oa-opendata/{PMCID}.{version}/{PMCID}.{version}.xml?md5={xml_md5}",
        "pdf_url": f"s3://pmc-oa-opendata/{PMCID}.{version}/{PMCID}.{version}.pdf?md5={pdf_md5}",
    }
    return json.dumps(payload).encode()


def _transport(record_bytes=None, xml_bytes=XML_BODY, pdf_bytes=PDF_BODY):
    record_bytes = record_bytes if record_bytes is not None else _record()

    def mock(request):
        url = str(request.url)
        if url.startswith(BUCKET + "/?list-type=2"):
            return httpx.Response(200, content=_listing(1, 2), headers={"content-type": "application/xml"})
        if url.endswith(".json"):
            return httpx.Response(200, content=record_bytes, headers={"content-type": "application/json"})
        if url.endswith(".xml"):
            return httpx.Response(200, content=xml_bytes, headers={"content-type": "application/xml"})
        if url.endswith(".pdf"):
            return httpx.Response(200, content=pdf_bytes, headers={"content-type": "application/pdf"})
        return httpx.Response(404)

    return httpx.MockTransport(mock)


def test_discover_picks_highest_version_and_both_formats():
    with httpx.Client(transport=_transport(), trust_env=False) as client:
        source = PmcOa(client, FakeBudget())
        locations, record = source.discover(pmcid=PMCID)
    assert record is not None and record.version == 2
    assert [item.format for item in locations] == ["xml", "pdf"]
    assert record.license_code == "cc by"
    assert locations[0].version_type == "published"
    assert locations[0].meta["md5"] == hashlib.md5(XML_BODY).hexdigest()


def test_manuscript_marks_accepted_version():
    with httpx.Client(transport=_transport(_record(manuscript=True)), trust_env=False) as client:
        locations, _ = PmcOa(client, FakeBudget()).discover(pmcid=PMCID)
    assert locations[0].version_type == "accepted"


def test_retracted_and_closed_are_skipped():
    with httpx.Client(transport=_transport(_record(retracted=True)), trust_env=False) as client:
        locations, record = PmcOa(client, FakeBudget()).discover(pmcid=PMCID)
    assert locations == [] and record.is_retracted is True


def test_download_verifies_md5():
    with httpx.Client(transport=_transport(), trust_env=False) as client:
        source = PmcOa(client, FakeBudget())
        locations, _ = source.discover(pmcid=PMCID)
        assert source.fetch(locations[0]) == XML_BODY


def test_download_rejects_checksum_mismatch():
    with httpx.Client(transport=_transport(xml_bytes=b"<article>tampered</article>"), trust_env=False) as client:
        source = PmcOa(client, FakeBudget())
        locations, _ = source.discover(pmcid=PMCID)
        with pytest.raises(ProviderError):
            source.fetch(locations[0])
