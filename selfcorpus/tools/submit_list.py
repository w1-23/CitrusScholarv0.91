#!/usr/bin/env python3
"""Submit a literature list through the batch intake endpoint.

Usage:
  python tools/submit_list.py list.txt            # 每行一个 DOI
  python tools/submit_list.py list.csv            # 含 doi 列（可选 title）
  python tools/submit_list.py list.jsonl          # 每行 {"doi": "...", "title": "..."}
  python tools/submit_list.py list.txt --dry-run  # 只解析，不提交

Unlike import_candidates.py this does not pre-judge the source: every DOI becomes
a candidate and the nightly cycle decides what can actually be fetched.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import sys
from pathlib import Path

import httpx

API = os.environ.get("SELFCORPUS_API", "http://127.0.0.1:8084")
TOKEN = os.environ.get("SELFCORPUS_SERVICE_TOKEN", "")


def _read(path: Path) -> str:
    # utf-8-sig drops the BOM that Windows editors like to add.
    return path.read_text(encoding="utf-8-sig")


def load(path: Path) -> list[dict]:
    suffix = path.suffix.lower()
    if suffix in (".txt", ".list"):
        return [
            {"doi": line.strip()}
            for line in _read(path).splitlines()
            if line.strip() and not line.strip().startswith("#")
        ]
    if suffix == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as handle:
            return [
                {"doi": (row.get("doi") or "").strip(), "title": (row.get("title") or "").strip()}
                for row in csv.DictReader(handle)
            ]
    if suffix == ".jsonl":
        return [json.loads(line) for line in _read(path).splitlines() if line.strip()]
    raise SystemExit(f"unsupported list format: {suffix} (use .txt / .csv / .jsonl)")


def normalize(doi: str) -> str:
    value = doi.strip().lstrip("\ufeff")
    for prefix in ("https://doi.org/", "http://doi.org/", "https://dx.doi.org/", "doi:"):
        if value.lower().startswith(prefix):
            value = value[len(prefix):]
    return value.strip().rstrip(".,;)").lower()


def main() -> None:
    parser = argparse.ArgumentParser(prog="submit-list")
    parser.add_argument("list_path", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    items = load(args.list_path)
    cleaned = []
    invalid = []
    seen: set[str] = set()
    for item in items:
        doi = normalize(item.get("doi") or "")
        title = (item.get("title") or "").strip()[:240]
        if doi.startswith("10.") and "/" in doi:
            if doi in seen:
                continue
            seen.add(doi)
            cleaned.append({"doi": doi, **({"title": title} if title else {})})
        elif title:
            cleaned.append({"title": title})
        else:
            invalid.append(item.get("doi") or title)

    print(f"读取 {len(items)} 条：有效 {len(cleaned)}，重复 {len(items) - len(cleaned) - len(invalid)}，无效 {len(invalid)}")
    for bad in invalid[:5]:
        print(f"  跳过: {bad}")
    if args.dry_run or not cleaned:
        return
    if not TOKEN:
        raise SystemExit("SELFCORPUS_SERVICE_TOKEN is missing (source .env first)")

    response = httpx.post(
        f"{API}/corpus/v1/candidates/batch",
        headers={"Authorization": f"Bearer {TOKEN}"},
        json={"items": cleaned},
        timeout=60.0,
    )
    if response.status_code >= 400:
        raise SystemExit(f"提交失败 HTTP {response.status_code}: {response.text[:200]}")
    result = response.json()
    counts: dict[str, int] = {}
    for item in result.get("results") or []:
        key = item.get("status") or item.get("error") or "unknown"
        counts[key] = counts.get(key, 0) + 1
    print(f"已提交 {result.get('submitted')} 条")
    for status, count in sorted(counts.items(), key=lambda pair: -pair[1]):
        print(f"  {status:<16}{count}")
    print("\n夜间 04:10 的 cycle-v2 会自动消化；想立刻跑：")
    print("  .venv/bin/python -m corpus --data-dir var/selfcorpus cycle-v2 --limit 20")


if __name__ == "__main__":
    main()
