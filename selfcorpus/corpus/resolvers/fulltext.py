"""Parallel, bounded location discovery across free sources."""

from __future__ import annotations

import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

from ..free.budget import BudgetExhausted, CircuitOpen
from ..sources.base import Location, ProviderError
from .ranking import explain, rank


@dataclass(slots=True)
class ResolveResult:
    work_id: str
    doi: str
    pmcid: str
    locations: list[Location] = field(default_factory=list)
    errors: dict[str, str] = field(default_factory=dict)
    records: dict[str, dict] = field(default_factory=dict)

    @property
    def best(self) -> Location | None:
        return self.locations[0] if self.locations else None

    def summary(self) -> dict:
        return {
            "work_id": self.work_id,
            "doi": self.doi,
            "pmcid": self.pmcid,
            "locations": [explain(item) for item in self.locations],
            "errors": self.errors,
        }


class FulltextResolver:
    """Queries each enabled free source once, then ranks the union."""

    def __init__(self, db, providers: dict, *, concurrency: int = 3):
        self.db = db
        self.providers = providers
        self.concurrency = max(1, concurrency)

    def _guard(self, name: str, call, result: ResolveResult) -> list[Location]:
        try:
            return call()
        except (ProviderError, BudgetExhausted, CircuitOpen) as exc:
            result.errors[name] = type(exc).__name__ + ":" + str(exc)
        except Exception as exc:  # noqa: BLE001 - a broken source must never block the others
            result.errors[name] = type(exc).__name__ + ":" + str(exc)[:120]
        return []

    def resolve(self, *, work_id: str = "", doi: str = "", pmcid: str = "") -> ResolveResult:
        result = ResolveResult(work_id=work_id or "work_" + uuid.uuid4().hex[:12], doi=doi.lower(), pmcid=pmcid.upper())
        jobs: list[tuple[str, callable]] = []

        pmc = self.providers.get("pmc_oa")
        if pmc and pmcid:
            def _pmc():
                located, record = pmc.discover(pmcid=pmcid, work_id=result.work_id)
                if record:
                    result.records["pmc_oa"] = {
                        "version": record.version,
                        "license_code": record.license_code,
                        "is_manuscript": record.is_manuscript,
                        "is_retracted": record.is_retracted,
                        "is_historical_ocr": record.is_historical_ocr,
                    }
                return located

            jobs.append(("pmc_oa", _pmc))

        epmc = self.providers.get("europe_pmc")
        if epmc:
            def _epmc():
                located, match = epmc.discover(doi=doi, pmcid=pmcid, work_id=result.work_id)
                if match:
                    result.records["europe_pmc"] = {
                        "pmcid": (match.get("pmcid") or "").upper(),
                        "license": match.get("license") or "",
                        "is_open": str(match.get("isOpenAccess") or "").upper() == "Y",
                    }
                return located

            jobs.append(("europe_pmc", _epmc))

        openalex = self.providers.get("openalex")
        if openalex and doi:
            jobs.append(("openalex", lambda: openalex.discover(doi=doi, work_id=result.work_id)))

        unpaywall = self.providers.get("unpaywall")
        if unpaywall and doi:
            jobs.append(("unpaywall", lambda: unpaywall.discover(doi=doi, work_id=result.work_id)))

        biorxiv = self.providers.get("biorxiv")
        if biorxiv and doi:
            jobs.append(("biorxiv", lambda: biorxiv.discover(doi=doi, work_id=result.work_id)))

        zenodo = self.providers.get("zenodo")
        if zenodo and doi:
            jobs.append(("zenodo", lambda: zenodo.discover(doi=doi, work_id=result.work_id)))

        if not jobs:
            return result
        with ThreadPoolExecutor(max_workers=min(self.concurrency, len(jobs))) as pool:
            futures = {name: pool.submit(self._guard, name, call, result) for name, call in jobs}
            for name, future in futures.items():
                result.locations.extend(future.result())

        # Second pass: Europe PMC often knows the PMCID even when PMC S3 is our best file host.
        found_pmcid = (result.records.get("europe_pmc") or {}).get("pmcid") or pmcid
        if pmc and found_pmcid and not any(item.provider == "pmc_oa" for item in result.locations):
            def _pmc_second():
                located, record = pmc.discover(pmcid=found_pmcid, work_id=result.work_id)
                if record:
                    result.records["pmc_oa"] = {
                        "version": record.version,
                        "license_code": record.license_code,
                        "is_manuscript": record.is_manuscript,
                        "is_retracted": record.is_retracted,
                    }
                return located

            result.locations.extend(self._guard("pmc_oa", _pmc_second, result))

        result.locations = rank(result.locations)
        return result
