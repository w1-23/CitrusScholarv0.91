"""Only let the hourly batch run when the machine is genuinely idle.

Used as `ExecCondition` of selfcorpus-cycle-v2.service: exit 0 proceeds, any
non-zero exit skips this occurrence (systemd records it as a skipped condition,
not a failure), so an hourly schedule never piles work onto a busy box.

Checks:
  1. 1-minute load average below --max-load
  2. no other corpus cycle/v2 process is running
  3. RAGFlow has no document still parsing in the target dataset
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys

import httpx


def fail(reason: str) -> None:
    print(f"skip: {reason}")
    sys.exit(1)


def main() -> None:
    parser = argparse.ArgumentParser(prog="idle-guard")
    parser.add_argument("--max-load", type=float, default=32.0)
    parser.add_argument("--dataset", default="citrus-evolved")
    args = parser.parse_args()

    load1 = os.getloadavg()[0]
    if load1 > args.max_load:
        fail(f"load {load1:.1f} > {args.max_load}")

    try:
        out = subprocess.run(["pgrep", "-af", "corpus --data-dir"], capture_output=True, text=True).stdout
    except FileNotFoundError:
        out = ""
    ours = os.getpid()
    others = [line for line in out.splitlines() if line.strip() and str(ours) not in line.split()[0]]
    if others:
        fail(f"another cycle is running ({others[0][:80]})")

    base = os.environ.get("SELFCORPUS_RAGFLOW_BASE", "").rstrip("/")
    key = os.environ.get("SELFCORPUS_RAGFLOW_KEY", "")
    if not base or not key:
        print("skip: RAGFlow is not configured")
        sys.exit(1)

    try:
        with httpx.Client(timeout=20, trust_env=False) as client:
            headers = {"Authorization": f"Bearer {key}"}
            datasets = client.get(f"{base}/api/v1/datasets", headers=headers, params={"page": 1, "page_size": 100})
            datasets.raise_for_status()
            target = next((d for d in datasets.json()["data"] if d["name"] == args.dataset), None)
            if target is None:
                fail(f"dataset {args.dataset} not found")
            page = 1
            while True:
                docs = client.get(
                    f"{base}/api/v1/datasets/{target['id']}/documents",
                    headers=headers,
                    params={"page": page, "page_size": 100},
                )
                docs.raise_for_status()
                batch = docs.json()["data"]["docs"]
                running = [d for d in batch if str(d.get("run", "")).upper() == "RUNNING"]
                if running:
                    fail(f"{len(running)} document(s) still parsing")
                if len(batch) < 100:
                    break
                page += 1
    except Exception as exc:  # noqa: BLE001 - never start a batch we cannot inspect
        fail(f"RAGFlow unreachable ({type(exc).__name__})")

    print(f"idle: load {load1:.1f}, no active parse, starting")


if __name__ == "__main__":
    main()
