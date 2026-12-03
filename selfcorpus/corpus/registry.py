"""Import a minimal Core metadata snapshot without reading PiScholar's database."""

import csv
import re
from pathlib import Path

from .db import Database

DOI = re.compile(r"10\.[0-9]{4,9}/[^\s]+")


def replace_core_registry(db: Database, snapshot: Path):
    with snapshot.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames != ["doi", "title", "year"]:
            raise ValueError("expected exactly doi,title,year columns")
        rows = {}
        for row in reader:
            if None in row or None in row.values():
                raise ValueError("malformed Core metadata row")
            doi = row["doi"].strip().lower().removeprefix("https://doi.org/")
            if not doi:
                continue
            if len(doi) > 300 or not DOI.fullmatch(doi):
                raise ValueError("invalid DOI in Core snapshot")
            rows.setdefault(doi, (doi, row["title"][:500], int(row["year"]) if row["year"] else None))
    if not rows:
        raise ValueError("refusing to import an empty Core registry")
    with db.write() as conn:
        conn.execute("DELETE FROM core_registry")
        conn.executemany("INSERT INTO core_registry VALUES (?,?,?)", rows.values())
    return len(rows)
