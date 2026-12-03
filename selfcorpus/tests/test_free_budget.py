import time

import pytest

from corpus.db import Database
from corpus.free.budget import Budget, BudgetExhausted, CircuitOpen


@pytest.fixture()
def budget(tmp_path, monkeypatch):
    import dataclasses

    import corpus.free.budget as budget_module
    from corpus.free.registry import REGISTRY

    fast = {name: dataclasses.replace(item, local_safe_rps=1000.0) for name, item in REGISTRY.items()}
    monkeypatch.setattr(budget_module, "policy", lambda name: fast[name])
    db = Database(tmp_path / "state.sqlite")
    db.initialize()
    return Budget(db, max_daily_openalex_files=3, max_daily_free_usd=1.0)


def _drain(budget, provider, times):
    for _ in range(times):
        reservation, wait, reason = budget.reserve(provider, files=1, usd=0.01)
        assert reservation is not None, reason
        reservation.settle(budget, True)
        time.sleep(0.0)


def test_daily_file_cap(budget):
    _drain(budget, "openalex", 3)
    reservation, _, reason = budget.reserve("openalex", files=1, usd=0.01)
    assert reservation is None and reason == "daily_files_exhausted"
    with pytest.raises(BudgetExhausted):
        budget.acquire("openalex", files=1, usd=0.01, max_wait=0.1)


def test_usd_cap_applies_even_with_file_headroom(budget):
    budget.max_usd = 0.02
    _drain(budget, "openalex", 2)
    reservation, _, reason = budget.reserve("openalex", files=1, usd=0.01)
    assert reservation is None and reason == "daily_usd_exhausted"


def test_failures_open_the_circuit(budget):
    for _ in range(5):
        reservation, _, _ = budget.reserve("pmc_oa", files=1)
        assert reservation is not None
        reservation.settle(budget, False)
    reservation, _, reason = budget.reserve("pmc_oa", files=1)
    assert reservation is None and reason == "circuit_open"
    with pytest.raises(CircuitOpen):
        budget.acquire("pmc_oa", files=1, max_wait=0.1)


def test_rate_limit_spacing(tmp_path, monkeypatch):
    import dataclasses

    import corpus.free.budget as budget_module
    from corpus.free.registry import REGISTRY

    slow = {name: dataclasses.replace(item, local_safe_rps=1.0) for name, item in REGISTRY.items()}
    monkeypatch.setattr(budget_module, "policy", lambda name: slow[name])
    db = Database(tmp_path / "slow.sqlite")
    db.initialize()
    budget = Budget(db, max_daily_openalex_files=3, max_daily_free_usd=1.0)

    first, _, reason = budget.reserve("unpaywall", files=1)
    assert first is not None and reason == "ok"
    second, wait, reason = budget.reserve("unpaywall", files=1)
    assert second is None and reason == "rate_limited" and wait > 0


def test_utc_rollover_resets_counters(budget):
    _drain(budget, "openalex", 3)
    with budget.db.write() as conn:
        conn.execute("UPDATE provider_state SET day_utc='2000-01-01' WHERE provider='openalex'")
    reservation, _, reason = budget.reserve("openalex", files=1, usd=0.01)
    assert reservation is not None, reason
    assert budget.snapshot("openalex")["files_used"] == 0


def test_unlimited_provider_is_not_capped(budget):
    for _ in range(10):
        reservation, _, reason = budget.reserve("pmc_oa", files=1)
        assert reservation is not None, reason
        reservation.settle(budget, True)
