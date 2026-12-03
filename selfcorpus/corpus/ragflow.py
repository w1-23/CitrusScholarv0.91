"""RAGFlow v0.20.5 official HTTP API; no automatic mutation retries."""

from pathlib import Path
from re import fullmatch

import httpx


class RagflowError(RuntimeError):
    pass


class OutcomeUnknown(RagflowError):
    """The mutation may have taken effect. Reconcile before using it again."""


def _identifier(value: str):
    if not fullmatch(r"[a-zA-Z0-9_-]{1,128}", value):
        raise ValueError("invalid RAGFlow identifier")
    return value


class Ragflow:
    def __init__(self, client: httpx.Client, base: str, api_key: str):
        if not api_key or not base:
            raise ValueError("RAGFlow base and a dedicated API key are required")
        self.client = client
        self.base = base.rstrip("/") + "/api/v1"
        self.headers = {"Authorization": "Bearer " + api_key}

    def _call(self, method, path, *, mutation=False, **kwargs):
        try:
            r = self.client.request(
                method, self.base + path, headers=self.headers, follow_redirects=False, **kwargs
            )
        except httpx.RequestError:
            if mutation:
                raise OutcomeUnknown("transport error on mutation") from None
            raise RagflowError("transport error") from None
        if mutation and (r.status_code >= 500 or r.status_code == 408):
            raise OutcomeUnknown(f"HTTP {r.status_code} on mutation")
        if not r.is_success:
            raise RagflowError(f"HTTP {r.status_code}")
        try:
            body = r.json()
            code = body["code"]
        except (KeyError, TypeError, ValueError):
            if mutation:
                raise OutcomeUnknown("unconfirmed mutation response") from None
            raise RagflowError("invalid RAGFlow response") from None
        if code != 0:
            if mutation and code not in (101, 102):
                raise OutcomeUnknown("RAGFlow mutation not confirmed")
            message = str(body.get("message") or "")[:200]
            raise RagflowError(f"RAGFlow business code {code}: {message}")
        return body.get("data")

    def datasets(self, page=1):
        return self._call("GET", "/datasets", params={"page": page, "page_size": 100}) or []

    def find_dataset(self, name):
        matches = [item for item in self.datasets() if item.get("name") == name]
        if len(matches) > 1:
            raise RagflowError("ambiguous dataset name")
        return matches[0] if matches else None

    def create_dataset(self, name, *, embedding_model, chunk_method="naive", parser_config=None):
        if not fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9 _-]{2,127}", name):
            raise ValueError("invalid dataset name")
        body = {
            "name": name,
            "chunk_method": chunk_method,
            "embedding_model": embedding_model,
            "permission": "me",
        }
        allowed = {
            "auto_keywords",
            "auto_questions",
            "chunk_token_num",
            "delimiter",
            "graphrag",
            "html4excel",
            "layout_recognize",
            "raptor",
            "tag_kb_ids",
            "topn_tags",
            "filename_embd_weight",
            "task_page_size",
            "pages",
        }
        if parser_config:
            body["parser_config"] = {k: v for k, v in parser_config.items() if k in allowed}
        data = self._call("POST", "/datasets", mutation=True, json=body)
        if not isinstance(data, dict) or not data.get("id") or data.get("name") != name:
            raise OutcomeUnknown("dataset creation was not confirmed")
        return data

    def documents(self, dataset, *, page=1, keywords=None):
        params = {"page": page, "page_size": 100, "orderby": "create_time", "desc": "False"}
        if keywords:
            params["keywords"] = keywords
        data = self._call("GET", f"/datasets/{_identifier(dataset)}/documents", params=params) or {}
        return data.get("docs") or data.get("documents") or []

    def find_document(self, dataset, name):
        """v0.20.5 rejects an unknown `name` query instead of returning [], so match client-side."""
        matches = []
        for page in range(1, 51):
            batch = self.documents(dataset, page=page)
            matches.extend(item for item in batch if item.get("name") == name)
            if len(batch) < 100:
                break
        if len(matches) > 1:
            raise RagflowError("ambiguous remote document name")
        return matches[0] if matches else None

    def upload(self, dataset, path: Path, *, name, mime):
        if not fullmatch(r"[a-zA-Z0-9_-]{1,110}\.[a-zA-Z0-9]{1,12}", name):
            raise ValueError("invalid deterministic upload name")
        with path.open("rb") as payload:
            data = self._call(
                "POST",
                f"/datasets/{_identifier(dataset)}/documents",
                mutation=True,
                files=[("file", (name, payload, mime))],
            )
        if (
            not isinstance(data, list)
            or len(data) != 1
            or not isinstance(data[0], dict)
            or not data[0].get("id")
        ):
            raise OutcomeUnknown("upload did not confirm a single document ID")
        return data[0]

    def parse(self, dataset, document_id):
        self._call(
            "POST",
            f"/datasets/{_identifier(dataset)}/chunks",
            mutation=True,
            json={"document_ids": [_identifier(document_id)]},
        )

    def stop_parse(self, dataset, document_id):
        self._call(
            "DELETE",
            f"/datasets/{_identifier(dataset)}/chunks",
            mutation=True,
            json={"document_ids": [_identifier(document_id)]},
        )


    def delete_document(self, dataset, document_id):
        return self._call(
            "DELETE",
            f"datasets/{dataset}/documents",
            mutation=True,
            json={"ids": [document_id]},
        )

    def probe(self, dataset, query, *, limit=3):
        """Whole-dataset retrieval used only for duplicate detection.

        Never returns results to a client: callers use it to decide whether a
        candidate already exists in Core before any upload happens.
        """
        body = {
            "dataset_ids": [_identifier(dataset)],
            "question": query,
            "page_size": max(1, min(limit, 10)),
        }
        data = self._call("POST", "/retrieval", json=body) or {}
        return data.get("chunks") or []

    def chunks(self, dataset, document_id, *, page=1):
        path = f"/datasets/{_identifier(dataset)}/documents/{_identifier(document_id)}/chunks"
        return (self._call("GET", path, params={"page": page, "page_size": 100}) or {}).get("chunks") or []

    def retrieve(self, dataset, query, document_ids, *, limit=8):
        if document_ids is None:
            raise ValueError("an explicit document allowlist is required")
        allowed = {_identifier(d) for d in document_ids}
        if not allowed:
            return []
        body = {
            "dataset_ids": [_identifier(dataset)],
            "document_ids": sorted(allowed),
            "question": query,
            "page_size": max(1, min(limit, 30)),
        }
        data = self._call("POST", "/retrieval", json=body) or {}
        chunks = data.get("chunks") or []
        if any(c.get("document_id") not in allowed for c in chunks):
            raise RagflowError("retrieval returned results outside the document allowlist")
        return chunks
