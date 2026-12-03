"""Free budget: token buckets, daily quotas, circuits — all persisted.

Nothing here ever spends money. A provider whose free allowance is exhausted is
merely paused; every other source keeps running.
"""

from __future__ import annotations

import datetime as _dt
import time
from dataclasses import dataclass

from ..db import Database
from .registry import ProviderPolicy, policy


class BudgetExhausted(RuntimeError):
    """The provider has no free capacity left right now."""


class CircuitOpen(BudgetExhausted):
    """Too many consecutive failures; the provider is paused."""


@dataclass(slots=True)
class Reservation:
    provider: str
    files: int
    usd: float
    opened_at: float

    def settle(self, budget: "Budget", ok: bool) -> None:
        budget._settle(self, ok)


def _utc_day(now: float | None = None) -> str:
    stamp = _dt.datetime.fromtimestamp(now if now is not None else time.time(), _dt.UTC)
    return stamp.date().isoformat()


def _utc_midnight(now: float | None = None) -> int:
    stamp = _dt.datetime.fromtimestamp(now if now is not None else time.time(), _dt.UTC)
    midnight = stamp.replace(hour=0, minute=0, second=0, microsecond=0) + _dt.timedelta(days=1)
    return int(midnight.timestamp())


class Budget:
    def __init__(self, db: Database, *, max_daily_openalex_files: int = 70, max_daily_free_usd: float = 1.0):
        self.db = db
        self.max_files = max_daily_openalex_files
        self.max_usd = max_daily_free_usd

    # ---- state -----------------------------------------------------------
    def _row(self, provider: str) -> dict:
        with self.db.write() as conn:
            row = conn.execute("SELECT * FROM provider_state WHERE provider=?", (provider,)).fetchone()
            day = _utc_day()
            if row is None:
                conn.execute(
                    """INSERT INTO provider_state(provider,day_utc,reset_at,updated_at)
                       VALUES (?,?,?,unixepoch())""",
                    (provider, day, _utc_midnight()),
                )
                row = conn.execute("SELECT * FROM provider_state WHERE provider=?", (provider,)).fetchone()
            elif row["day_utc"] != day:
                conn.execute(
                    """UPDATE provider_state SET day_utc=?,files_today=0,usd_today=0,
                       inflight_reserved=0,reset_at=?,circuit_open_until=NULL,failures=0,
                       updated_at=unixepoch() WHERE provider=?""",
                    (day, _utc_midnight(), provider),
                )
                row = conn.execute("SELECT * FROM provider_state WHERE provider=?", (provider,)).fetchone()
        return dict(row)

    def limits(self, provider: str) -> tuple[int | None, float | None]:
        item: ProviderPolicy = policy(provider)
        files = item.daily_files
        usd = item.daily_usd
        if provider == "openalex":
            files = self.max_files if files is None else min(files, self.max_files)
            usd = self.max_usd if usd is None else min(usd, self.max_usd)
        return files, usd

    # ---- reservation -----------------------------------------------------
    def reserve(self, provider: str, *, files: int = 1, usd: float = 0.0) -> tuple[Reservation | None, float, str]:
        """Return (reservation, wait_seconds, reason). wait>0 means retry later."""
        item = policy(provider)
        row = self._row(provider)
        now = time.time()

        if row["circuit_open_until"] and int(row["circuit_open_until"]) > now:
            return None, int(row["circuit_open_until"]) - now, "circuit_open"

        limit_files, limit_usd = self.limits(provider)
        if limit_files is not None and row["files_today"] + row["inflight_reserved"] + files > limit_files:
            return None, 0.0, "daily_files_exhausted"
        if limit_usd is not None and row["usd_today"] + usd > limit_usd + 1e-9:
            return None, 0.0, "daily_usd_exhausted"

        interval = 1.0 / item.local_safe_rps if item.local_safe_rps > 0 else 0.0
        earliest = float(row["last_request_at"] or 0.0) + interval
        if now < earliest:
            return None, earliest - now, "rate_limited"

        with self.db.write() as conn:
            conn.execute(
                """UPDATE provider_state SET inflight_reserved=inflight_reserved+?,
                   last_request_at=?, updated_at=unixepoch() WHERE provider=?""",
                (files, now, provider),
            )
        return Reservation(provider, files, usd, now), 0.0, "ok"

    def _settle(self, reservation: Reservation, ok: bool) -> None:
        item = policy(reservation.provider)
        with self.db.write() as conn:
            row = conn.execute("SELECT * FROM provider_state WHERE provider=?", (reservation.provider,)).fetchone()
            if row is None:
                return
            failures = 0 if ok else int(row["failures"] or 0) + 1
            circuit = None
            if failures and failures >= item.circuit_failures:
                circuit = int(time.time()) + item.circuit_seconds
                failures = 0
            if ok:
                conn.execute(
                    """UPDATE provider_state SET inflight_reserved=MAX(0,inflight_reserved-?),
                       files_today=files_today+?, usd_today=usd_today+?, failures=0,
                       circuit_open_until=NULL, updated_at=unixepoch() WHERE provider=?""",
                    (reservation.files, reservation.files, reservation.usd, reservation.provider),
                )
            else:
                conn.execute(
                    """UPDATE provider_state SET inflight_reserved=MAX(0,inflight_reserved-?),
                       failures=?, circuit_open_until=?, updated_at=unixepoch() WHERE provider=?""",
                    (reservation.files, failures, circuit, reservation.provider),
                )

    # ---- convenience -----------------------------------------------------
    def acquire(self, provider: str, *, files: int = 1, usd: float = 0.0, max_wait: float = 60.0):
        """Blocking reserve with bounded waiting. Raises BudgetExhausted/CircuitOpen."""
        deadline = time.time() + max_wait
        while True:
            reservation, wait, reason = self.reserve(provider, files=files, usd=usd)
            if reservation is not None:
                return reservation
            if reason in ("daily_files_exhausted", "daily_usd_exhausted"):
                raise BudgetExhausted(reason)
            if reason == "circuit_open":
                raise CircuitOpen(reason)
            if time.time() + wait > deadline:
                raise BudgetExhausted(reason)
            time.sleep(max(0.05, wait))


    # ---- metered call ----------------------------------------------------
    def run(self, provider: str, kind: str, work_id: str, call, *, files: int = 1, usd: float = 0.0):
        """Reserve, execute, record and settle one external call."""
        reservation = self.acquire(provider, files=files, usd=usd)
        started = time.monotonic()
        try:
            value = call()
        except Exception as exc:
            self._record(provider, kind, work_id, False, None, started, 0, files, usd, getattr(exc, "http_status", None) or getattr(exc, "status_code", None), type(exc).__name__)
            reservation.settle(self, False)
            raise
        size = len(value) if isinstance(value, (bytes, bytearray)) else 0
        self._record(provider, kind, work_id, True, None, started, size, files, usd, None, None)
        reservation.settle(self, True)
        return value

    def _record(self, provider, kind, work_id, ok, http_status, started, size, files, usd, error_code, error):
        try:
            with self.db.write() as conn:
                conn.execute(
                    """INSERT INTO provider_runs(provider,request_kind,work_id,ok,http_status,ms,
                       bytes,usd_cost,day_utc,error) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                    (provider, kind, work_id, 1 if ok else 0, http_status,
                     int((time.monotonic() - started) * 1000), size, usd, _utc_day(),
                     error or error_code),
                )
        except Exception:
            pass

    def snapshot(self, provider: str) -> dict:
        row = self._row(provider)
        files, usd = self.limits(provider)
        return {
            "provider": provider,
            "day_utc": row["day_utc"],
            "files_used": row["files_today"],
            "files_limit": files,
            "usd_used": round(float(row["usd_today"]), 4),
            "usd_limit": usd,
            "inflight": row["inflight_reserved"],
            "circuit_open_until": row["circuit_open_until"],
            "failures": row["failures"],
        }
