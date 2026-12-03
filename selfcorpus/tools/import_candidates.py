#!/usr/bin/env python3
"""批量导入候选名单。

用法：
  python tools/import_candidates.py list.csv            # 空转，只出报告
  python tools/import_candidates.py list.csv --apply    # 真正提交候选
  python tools/import_candidates.py list.csv --probe    # 额外预检 Europe PMC 是否开放获取

输入：
  - .txt  每行一个 DOI
  - .csv  含 doi 列（可选 title）
  - .jsonl  每行 {"doi": "...", "title": "..."}

判定：
  - duplicate_core  已在主库（core_registry）
  - duplicate_candidate  已经是候选（identifiers）
  - ready          可以获取（PLOS ONE 或 Europe PMC 开放获取）
  - unsupported    当前没有全文获取通道
  - invalid        DOI 格式不对
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

API = os.environ.get("SELFCORPUS_API", "http://127.0.0.1:8084")
TOKEN = os.environ.get("SELFCORPUS_SERVICE_TOKEN", "")
DATA = Path(os.environ.get("SELFCORPUS_DATA_DIR", ROOT / "var" / "selfcorpus"))
PLOS_PREFIX = "10.1371/journal.pone."


def load(path: Path) -> list[dict]:
    suffix = path.suffix.lower()
    if suffix == ".txt":
        return [{"doi": line.strip()} for line in path.read_text(encoding="utf-8").splitlines()
                if line.strip() and not line.strip().startswith("#")]
    if suffix == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as fh:
            return [{"doi": (r.get("doi") or "").strip(), "title": (r.get("title") or "").strip()}
                    for r in csv.DictReader(fh)]
    if suffix == ".jsonl":
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    raise SystemExit(f"不支持的格式: {suffix}")


def normalize(doi: str) -> str:
    value = doi.strip()
    for prefix in ("https://doi.org/", "http://doi.org/", "doi:", "https://dx.doi.org/"):
        if value.lower().startswith(prefix):
            value = value[len(prefix):]
    return value.strip().rstrip(".").lower()


def epmc_probe(client: httpx.Client, doi: str) -> dict:
    """Europe PMC 预检：是否有 PMC 全文、许可是什么。"""
    try:
        response = client.get(
            "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
            params={"query": f'DOI:"{doi}"', "format": "json", "resultType": "core", "pageSize": 1},
        )
        response.raise_for_status()
        rows = (response.json().get("resultList") or {}).get("result") or []
    except Exception as exc:  # 网络/格式问题都当预检失败
        return {"state": "probe_failed", "reason": type(exc).__name__}
    if not rows:
        return {"state": "no_record"}
    row = rows[0]
    license_value = ((row.get("license") or row.get("licence") or "") or "").strip()
    return {
        "state": "ok",
        "pmcid": row.get("pmcid") or "",
        "is_open_access": row.get("isOpenAccess") == "Y",
        "in_epmc": row.get("inEPMC") == "Y",
        "license": license_value,
        "title": (row.get("title") or "")[:120],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("path", type=Path)
    parser.add_argument("--apply", action="store_true", help="真正提交（默认只出报告）")
    parser.add_argument("--probe", action="store_true", help="预检 Europe PMC（较慢）")
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 条")
    parser.add_argument("--report", type=Path, default=None, help="把结果写成 CSV")
    args = parser.parse_args()

    rows = load(args.path)
    if args.limit:
        rows = rows[: args.limit]

    db_path = DATA / "selfcorpus.sqlite"
    if not db_path.is_file():
        raise SystemExit(f"找不到数据库: {db_path}")
    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    core = {row[0].lower() for row in db.execute("select doi from core_registry")}
    known = {row[0].lower() for row in db.execute("select value from identifiers where kind='doi'")}

    results = []
    client = httpx.Client(timeout=25, trust_env=False) if args.probe else None
    try:
        for item in rows:
            doi = normalize(item.get("doi", ""))
            entry = {"doi": doi, "title": item.get("title", ""), "state": "", "detail": ""}
            if not doi.startswith("10.") or "/" not in doi or len(doi) > 300:
                entry["state"] = "invalid"
            elif doi in core:
                entry["state"] = "duplicate_core"
            elif doi in known:
                entry["state"] = "duplicate_candidate"
            elif doi.startswith(PLOS_PREFIX):
                entry["state"] = "ready"
                entry["detail"] = "PLOS ONE"
            elif client is not None:
                probe = epmc_probe(client, doi)
                if probe.get("state") == "ok" and probe.get("in_epmc") and probe.get("is_open_access"):
                    entry["state"] = "ready"
                    entry["detail"] = f"EPMC {probe.get('pmcid')} {probe.get('license')}"
                else:
                    entry["state"] = "unsupported"
                    entry["detail"] = json.dumps(probe, ensure_ascii=False)[:120]
            else:
                entry["state"] = "unsupported"
                entry["detail"] = "非 PLOS，未预检（加 --probe 确认）"
            results.append(entry)
    finally:
        if client is not None:
            client.close()

    counts: dict[str, int] = {}
    for entry in results:
        counts[entry["state"]] = counts.get(entry["state"], 0) + 1

    print(f"共 {len(results)} 条：")
    for state, count in sorted(counts.items(), key=lambda kv: -kv[1]):
        print(f"  {state:<20} {count}")
    for entry in results[:20]:
        print(f"    {entry['state']:<20} {entry['doi']:<40} {entry['detail']}")

    if args.report:
        with args.report.open("w", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=["doi", "title", "state", "detail"])
            writer.writeheader()
            writer.writerows(results)
        print(f"报告已写: {args.report}")

    if not args.apply:
        print("\n（空转模式，未提交。确认无误后加 --apply）")
        return 0

    ready = [entry for entry in results if entry["state"] == "ready"]
    if not ready:
        print("没有可提交的条目")
        return 1
    if not TOKEN:
        raise SystemExit("缺少 SELFCORPUS_SERVICE_TOKEN")

    ok = failed = 0
    for entry in ready:
        event_id = "bulk_" + hashlib.sha1(entry["doi"].encode()).hexdigest()[:24]
        body = {
            "event_id": event_id,
            "event_type": "source_read",
            "identity": {"doi": entry["doi"], "title": entry["title"] or None, "authors": []},
            "locations": [],
            "priority": "high",
            "usage": {"read": True, "read_scope": "fulltext", "user_requested": True},
        }
        try:
            response = httpx.post(
                f"{API}/corpus/v1/candidates",
                json=body,
                headers={"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": event_id},
                timeout=20,
                trust_env=False,
            )
            if response.status_code < 300:
                ok += 1
            else:
                failed += 1
                print(f"  × {entry['doi']} HTTP {response.status_code}")
        except Exception as exc:
            failed += 1
            print(f"  × {entry['doi']} {type(exc).__name__}")
    print(f"\n提交完成：成功 {ok}，失败 {failed}")
    print("下一步：python -m corpus cycle --limit 20   （每轮最多 20 条）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
