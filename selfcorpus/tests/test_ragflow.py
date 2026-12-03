import httpx
import pytest

from corpus.ragflow import OutcomeUnknown, Ragflow, RagflowError


def client(mock):
    return Ragflow(httpx.Client(transport=httpx.MockTransport(mock)), "http://localhost:9380", "test-key")


def test_empty_allowlist_never_falls_back_and_unexpected_docs_are_rejected():
    hits = []

    def mock(request):
        hits.append(request)
        return httpx.Response(200, json={"code": 0, "data": {"chunks": [{"document_id": "other"}]}})

    c = client(mock)
    assert c.retrieve("ds", "title", []) == []
    assert not hits
    with pytest.raises(RagflowError, match="outside"):
        c.retrieve("ds", "title", ["allowed"])
    assert len(hits) == 1


def test_mutation_is_not_repeated_after_transport_failure(tmp_path):
    requests = []

    def mock(request):
        requests.append(request)
        raise httpx.ReadTimeout("lost response", request=request)

    p = tmp_path / "test.pdf"
    p.write_bytes(b"test")
    with pytest.raises(OutcomeUnknown):
        client(mock).upload("ds", p, name="doc.pdf", mime="application/pdf")
    assert len(requests) == 1


def test_business_error_is_not_a_valid_response():
    c = client(lambda _: httpx.Response(200, json={"code": 102, "message": "not found"}))
    with pytest.raises(RagflowError, match="102"):
        c.retrieve("ds", "title", ["allowed"])


def test_missing_allowlist_is_rejected_instead_of_querying_everything():
    c = client(lambda _: httpx.Response(200, json={"code": 0, "data": {"chunks": []}}))
    with pytest.raises(ValueError, match="allowlist"):
        c.retrieve("ds", "title", None)
