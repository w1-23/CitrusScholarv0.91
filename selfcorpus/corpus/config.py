"""Environment-backed settings. Secrets are never logged or persisted."""

from __future__ import annotations

from dataclasses import dataclass, field
from os import environ
from pathlib import Path


def _flag(name: str, default: bool = False) -> bool:
    raw = environ.get(name, "").strip().lower()
    return raw in ("1", "true", "yes", "on") if raw else default


def _int(name: str, default: int) -> int:
    try:
        return int(environ.get(name, "") or default)
    except ValueError:
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(environ.get(name, "") or default)
    except ValueError:
        return default


@dataclass(frozen=True, slots=True)
class Settings:
    data_dir: Path
    openalex_key: str = ""
    unpaywall_email: str = ""
    # legacy keeps the current PLOS/EPMC path; shadow resolves only; v2 activates the new pipeline.
    resolver: str = "legacy"
    allow_prepaid: bool = False
    allow_auto_recharge: bool = False
    allow_tier_b: bool = False
    max_daily_free_usd: float = 1.00
    max_daily_openalex_files: int = 70
    download_concurrency: int = 3
    batch_size: int = 20
    daily_publish_target: int = 50
    http_connect_timeout: float = 5.0
    http_read_timeout: float = 30.0
    pdf_max_bytes: int = 50 * 1024 * 1024
    xml_max_bytes: int = 16 * 1024 * 1024
    enabled: tuple[str, ...] = field(default_factory=tuple)

    @property
    def temp_dir(self) -> Path:
        return self.data_dir / "temp"

    @property
    def normalized_dir(self) -> Path:
        return self.data_dir / "normalized"

    def provider_enabled(self, name: str) -> bool:
        return not self.enabled or name in self.enabled


def load_settings(data_dir: Path | None = None) -> Settings:
    directory = data_dir or Path(environ.get("SELFCORPUS_DATA_DIR", "") or "var/selfcorpus")
    raw_enabled = environ.get("SELFCORPUS_PROVIDERS", "").strip()
    enabled = tuple(item.strip() for item in raw_enabled.split(",") if item.strip())
    return Settings(
        data_dir=Path(directory),
        openalex_key=environ.get("OPENALEX_API_KEY", "").strip(),
        unpaywall_email=environ.get("UNPAYWALL_EMAIL", "").strip(),
        resolver=(environ.get("SELFCORPUS_RESOLVER", "legacy").strip() or "legacy").lower(),
        allow_prepaid=_flag("SELFCORPUS_ALLOW_PREPAID", False),
        allow_auto_recharge=_flag("SELFCORPUS_ALLOW_AUTO_RECHARGE", False),
        allow_tier_b=_flag("SELFCORPUS_LICENSE_TIER_B", False),
        max_daily_free_usd=_float("SELFCORPUS_MAX_DAILY_FREE_USD", 1.00),
        max_daily_openalex_files=_int("SELFCORPUS_MAX_DAILY_OPENALEX_FILES", 70),
        download_concurrency=_int("SELFCORPUS_DOWNLOAD_CONCURRENCY", 3),
        batch_size=_int("SELFCORPUS_BATCH_SIZE", 20),
        daily_publish_target=_int("SELFCORPUS_DAILY_PUBLISH_TARGET", 50),
        http_connect_timeout=_float("SELFCORPUS_HTTP_CONNECT_TIMEOUT", 5.0),
        http_read_timeout=_float("SELFCORPUS_HTTP_READ_TIMEOUT", 30.0),
        pdf_max_bytes=_int("SELFCORPUS_PDF_MAX_BYTES", 50 * 1024 * 1024),
        xml_max_bytes=_int("SELFCORPUS_XML_MAX_BYTES", 16 * 1024 * 1024),
        enabled=enabled,
    )
