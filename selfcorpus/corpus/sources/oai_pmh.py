"""Generic OAI-PMH client for institutional and subject repositories."""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import urlencode

import httpx
from defusedxml.ElementTree import fromstring

NS = {
    "oai": "http://www.openarchives.org/OAI/2.0/",
    "dc": "http://purl.org/dc/elements/1.1/",
    "oai_dc": "http://www.openarchives.org/OAI/2.0/oai_dc/",
}


class OaiError(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class Record:
    identifier: str
    datestamp: str
    title: str
    doi: str
    urls: tuple[str, ...]


def _text(element) -> str:
    return " ".join(" ".join(element.itertext()).split()) if element is not None else ""


class OaiPmh:
    """Read-only OAI-PMH: Identify, ListRecords with resumption tokens."""

    def __init__(self, client: httpx.Client, budget, *, name: str = "oai_pmh"):
        self.client = client
        self.budget = budget
        self.name = name

    def _call(self, base: str, params: dict, work_id: str = "") -> bytes:
        query = urlencode(params)

        def call():
            response = self.client.get(f"{base}?{query}")
            if response.status_code >= 400:
                raise OaiError(f"http_{response.status_code}")
            return response.content

        return self.budget.run(self.name, "oai", work_id or base, call)

    @staticmethod
    def _error(root) -> str:
        node = root.find(".//oai:error", NS)
        return _text(node) if node is not None else ""

    def identify(self, base: str) -> dict:
        root = fromstring(self._call(base, {"verb": "Identify"}))
        error = self._error(root)
        if error:
            raise OaiError(error)
        return {
            "repository": _text(root.find(".//oai:repositoryName", NS)),
            "base_url": _text(root.find(".//oai:baseURL", NS)),
            "protocol": _text(root.find(".//oai:protocolVersion", NS)),
            "earliest": _text(root.find(".//oai:earliestDatestamp", NS)),
        }

    def list_records(
        self,
        base: str,
        *,
        metadata_prefix: str = "oai_dc",
        set_spec: str | None = None,
        from_date: str | None = None,
        until_date: str | None = None,
        limit: int = 50,
    ) -> tuple[list[Record], str]:
        params = {"verb": "ListRecords", "metadataPrefix": metadata_prefix}
        if set_spec:
            params["set"] = set_spec
        if from_date:
            params["from"] = from_date
        if until_date:
            params["until"] = until_date
        records: list[Record] = []
        token = ""
        while True:
            root = fromstring(self._call(base, params))
            error = self._error(root)
            if error:
                raise OaiError(error)
            for node in root.findall(".//oai:record", NS):
                header = node.find("oai:header", NS)
                identifier = _text(header.find("oai:identifier", NS)) if header is not None else ""
                datestamp = _text(header.find("oai:datestamp", NS)) if header is not None else ""
                title = _text(node.find(".//dc:title", NS))
                doi = ""
                urls: list[str] = []
                for ident in node.findall(".//dc:identifier", NS):
                    value = _text(ident)
                    if not value:
                        continue
                    if value.startswith("http"):
                        urls.append(value)
                    if "doi.org/10." in value.lower() or value.lower().startswith("10."):
                        doi = re.split(r"doi\.org/", value, flags=re.I)[-1].strip().lower()
                urls_tuple = tuple(urls)
                if identifier:
                    records.append(Record(identifier, datestamp, title[:300], doi, urls_tuple))
                if len(records) >= limit:
                    return records, ""
            token_node = root.find(".//oai:resumptionToken", NS)
            token = _text(token_node) if token_node is not None else ""
            if not token:
                return records, ""
            params = {"verb": "ListRecords", "resumptionToken": token}

    def get_record(self, base: str, identifier: str, *, metadata_prefix: str = "oai_dc") -> Record | None:
        root = fromstring(self._call(base, {"verb": "GetRecord", "identifier": identifier, "metadataPrefix": metadata_prefix}))
        node = root.find(".//oai:record", NS)
        if node is None:
            return None
        header = node.find("oai:header", NS)
        return Record(
            _text(header.find("oai:identifier", NS)) if header is not None else identifier,
            _text(header.find("oai:datestamp", NS)) if header is not None else "",
            _text(node.find(".//dc:title", NS))[:300],
            "",
            tuple(
                value for value in (_text(item) for item in node.findall(".//dc:identifier", NS))
                if value.startswith("http")
            ),
        )