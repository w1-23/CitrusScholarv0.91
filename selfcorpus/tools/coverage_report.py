"""Turn a shadow-resolve JSON export into the coverage funnel.

Read-only: reads the resolver output and the production database snapshot.
"""

from __future__ import annotations

import argparse
import collections
import csv
import json
import sqlite3
from pathlib import Path

LICENSE_SCORE = {
    "cc-by-4.0": 40, "cc0-1.0": 40, "cc by 4.0": 40, "cc0 1.0": 40,
    "cc by": 12, "cc0": 12, "cc-by": 12,
}
VERSION_SCORE = {"published": 30, "accepted": 20, "preprint": 8, "unknown": 0}
FORMAT_SCORE = {"tei": 18, "xml": 18, "pdf": 12, "html": 4, "txt": 2}
PROVIDER_SCORE = {"pmc_oa": 24, "europe_pmc": 22, "openalex": 18, "biorxiv": 6, "zenodo": 6, "hal": 6, "unpaywall": 4}


def score(location: dict) -> int:
    return (
        LICENSE_SCORE.get((location.get("license_hint") or "").lower(), 0)
        + VERSION_SCORE.get(location.get("version") or "unknown", 0)
        + FORMAT_SCORE.get(location.get("format") or "", 0)
        + PROVIDER_SCORE.get(location.get("provider") or "", 0)
    )


def build(rows: list[dict], db_path: Path) -> list[dict]:
    connection = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    core = {row[0].lower() for row in connection.execute("SELECT doi FROM core_registry")}
    evolved = {
        row[0].lower()
        for row in connection.execute("SELECT doi FROM ingest_operations WHERE phase='verified'")
    }
    connection.close()

    output = []
    for row in rows:
        locations = sorted(row.get("locations") or [], key=lambda item: (-score(item), item.get("provider", "")))
        best = locations[0] if locations else None
        doi = (row.get("doi") or "").lower()
        if doi in core:
            state = "core_duplicate"
        elif doi in evolved:
            state = "already_evolved"
        elif best:
            state = "ready"
        else:
            state = "no_location"
        output.append(
            {
                "doi": row.get("doi", ""),
                "state": state,
                "locations": len(locations),
                "best_provider": best.get("provider", "") if best else "",
                "best_format": best.get("format", "") if best else "",
                "best_version": best.get("version", "") if best else "",
                "best_license": (best.get("license_hint") or "") if best else "",
                "best_score": score(best) if best else 0,
                "errors": "; ".join((row.get("errors") or {}).keys()),
            }
        )
    return output


def main() -> None:
    parser = argparse.ArgumentParser(prog="coverage-report")
    parser.add_argument("resolve_json", type=Path)
    parser.add_argument("--db", type=Path, default=Path("var/selfcorpus/selfcorpus.sqlite"))
    parser.add_argument("--csv", type=Path)
    args = parser.parse_args()

    rows = build(json.loads(args.resolve_json.read_text(encoding="utf-8")), args.db)
    counts = collections.Counter(row["state"] for row in rows)
    providers = collections.Counter(row["best_provider"] for row in rows if row["best_provider"])
    licenses = collections.Counter(row["best_license"] or "(unknown)" for row in rows if row["best_provider"])

    print(f"总数 {len(rows)}")
    for name in ("ready", "core_duplicate", "already_evolved", "no_location"):
        print(f"  {name:<16}{counts[name]}")
    print("\n最佳来源:")
    for name, count in providers.most_common():
        print(f"  {name:<12}{count}")
    print("\n最佳位置许可（线索，非证据）:")
    for name, count in licenses.most_common():
        print(f"  {name:<14}{count}")

    if args.csv:
        args.csv.parent.mkdir(parents=True, exist_ok=True)
        with args.csv.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
        print(f"\n已写入 {args.csv}")


if __name__ == "__main__":
    main()
