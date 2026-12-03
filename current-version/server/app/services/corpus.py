"""Server-side bridge to SelfCorpus.

The service token never leaves the gateway: Desktop talks to these routes, the
gateway forwards with its own bearer, and the published manifest is cached here
so ordinary searches do not add a round trip per request.
"""

from __future__ import annotations

import threading
import time

import httpx

from ..config import Settings
from ..errors import ApiError

MANIFEST_TTL = 30.0


class CorpusBridge:
    def __init__(self, settings: Settings):
        self.base = (settings.corpus_base or "").rstrip("/")
        self.token = settings.corpus_token
        self.timeout = min(settings.request_timeout, 20.0)
        self._lock = threading.Lock()
        self._manifest_at = 0.0
        self._manifest: dict = {"release_id": None, "documents": []}

    @property
    def enabled(self) -> bool:
        return bool(self.base and self.token)

    def _headers(self) -> dict:
        return {"Authorization": f"Bearer {self.token}", "User-Agent": "CitrusScholar-V3/3.1"}

    def _request(self, method: str, path: str, **kwargs):
        if not self.enabled:
            raise ApiError("corpus_unconfigured", "自进化库未配置", 503)
        try:
            headers = {**self._headers(), **kwargs.pop("headers", {})}
            with httpx.Client(timeout=self.timeout) as client:
                response = client.request(method, self.base + path, headers=headers, **kwargs)
        except httpx.HTTPError as exc:
            raise ApiError("corpus_unreachable", "自进化库暂不可达", 503, detail={"reason": type(exc).__name__})
        if response.status_code == 401:
            raise ApiError("corpus_unauthorized", "自进化库鉴权失败", 502)
        if response.status_code >= 400:
            raise ApiError(
                "corpus_rejected",
                "自进化库拒绝了该请求",
                400 if response.status_code in (400, 409, 422) else 502,
                detail={"status": response.status_code},
            )
        try:
            return response.json()
        except ValueError:
            raise ApiError("corpus_bad_response", "自进化库返回非 JSON", 502)

    def submit(self, payload: dict, event_id: str) -> dict:
        return self._request(
            "POST", "/corpus/v1/candidates", json=payload, headers={**self._headers(), "Idempotency-Key": event_id}
        )

    def candidate(self, candidate_id: str) -> dict:
        return self._request("GET", f"/corpus/v1/candidates/{candidate_id}")

    def manifest(self, *, max_age: float = MANIFEST_TTL) -> dict:
        if not self.enabled:
            return {"release_id": None, "documents": []}
        now = time.time()
        with self._lock:
            if now - self._manifest_at > max_age:
                self._manifest = self._request("GET", "/corpus/v1/releases/active")
                self._manifest_at = now
            return self._manifest

    def allowed_documents(self) -> set[str]:
        return {item["document_id"] for item in self.manifest().get("documents") or [] if item.get("document_id")}

    def documents_by_id(self) -> dict[str, dict]:
        return {item["document_id"]: item for item in self.manifest().get("documents") or []}


_bridges: dict[str, CorpusBridge] = {}


def get_bridge(settings: Settings) -> CorpusBridge:
    key = settings.corpus_base + "|" + settings.ragflow_evolved_dataset
    bridge = _bridges.get(key)
    if bridge is None:
        bridge = _bridges[key] = CorpusBridge(settings)
    return bridge
