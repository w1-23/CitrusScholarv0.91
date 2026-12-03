"""Local operator entry points; intended for an independent service account."""

import json
from argparse import ArgumentParser
from os import environ
from pathlib import Path

import httpx

from .acquisition import Acquisition
from .config import load_settings
from .batch import Cycle
from .cleanup import Cleanup
from .db import Database
from .europe_pmc import EuropePMC
from .ingestion import Ingestion
from .maintenance import backup, status
from .plos import PlosOne
from .providers import (
    Crossref,
    EuropePMCMetadata,
    OpenAlex,
    ProviderUnavailable,
    PubMed,
    Resolver,
    SemanticScholar,
    Unsupported,
)
from .publication import Publication
from .ragflow import Ragflow
from .registry import replace_core_registry


def resolver(client):
    plos, epmc = PlosOne(client), EuropePMC(client)

    class Resolver:
        def acquire(self, identity):
            return plos.acquire(identity) if plos.supports(identity) else epmc.acquire(identity)

    return Resolver()


def metadata_resolver(client):
    contact = environ.get("SELFCORPUS_CONTACT_EMAIL", "")
    return Resolver(
        [
            Crossref(client, contact),
            OpenAlex(client, contact),
            SemanticScholar(client, contact),
            PubMed(client, contact),
            EuropePMCMetadata(client, contact),
        ]
    )



def fulltext_providers(client, settings, budget):
    """Free sources only. A missing key simply disables that source."""
    from .sources.biorxiv import Biorxiv
    from .sources.europe_pmc import EuropePmc
    from .sources.zenodo import Zenodo
    from .sources.openalex import OpenAlex
    from .sources.pmc_oa import PmcOa
    from .sources.unpaywall import Unpaywall

    items = {
        "pmc_oa": PmcOa(client, budget, max_xml=settings.xml_max_bytes, max_pdf=settings.pdf_max_bytes),
        "europe_pmc": EuropePmc(client, budget),
        "biorxiv": Biorxiv(client, budget),
        "zenodo": Zenodo(client, budget),
    }
    if settings.openalex_key:
        items["openalex"] = OpenAlex(
            client, budget, api_key=settings.openalex_key, allow_prepaid=settings.allow_prepaid
        )
    if settings.unpaywall_email:
        items["unpaywall"] = Unpaywall(client, budget, settings.unpaywall_email)
    return {name: item for name, item in items.items() if settings.provider_enabled(name)}


def main():
    parser = ArgumentParser(prog="selfcorpus")
    parser.add_argument("--data-dir", type=Path, default=environ.get("SELFCORPUS_DATA_DIR"))
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("acquire-one")
    commands.add_parser("import-core").add_argument("snapshot", type=Path)
    commands.add_parser("status")
    commands.add_parser("providers")
    requeue = commands.add_parser("requeue")
    requeue.add_argument("job_id")
    requeue.add_argument("reason")
    commands.add_parser("ensure-evolved")
    commands.add_parser("cleanup").add_argument("--apply", action="store_true")
    commands.add_parser("backup").add_argument("destination", type=Path)
    commands.add_parser("stage").add_argument("job_id")
    step = commands.add_parser("ingest-step")
    step.add_argument("operation_id")
    step.add_argument("--confirmed-xml-parser", action="store_true")
    ingest_restart = commands.add_parser("ingest-restart")
    ingest_restart.add_argument("operation_id")
    cycle = commands.add_parser("cycle")
    cycle.add_argument("--limit", type=int, default=20)
    cycle.add_argument("--no-publish", action="store_true")
    cycle.add_argument("--poll", type=float, default=5.0)
    commands.add_parser("publish").add_argument("operation_ids", nargs="+")
    commands.add_parser("manifest")
    resolve = commands.add_parser("resolve")
    resolve.add_argument("--doi", action="append", default=[])
    resolve.add_argument("--file", type=Path)
    resolve.add_argument("--limit", type=int, default=50)
    resolve.add_argument("--json-out", type=Path)
    commands.add_parser("budget")
    v2 = commands.add_parser("v2")
    v2.add_argument("--doi", action="append", default=[])
    v2.add_argument("--file", type=Path)
    v2.add_argument("--limit", type=int, default=5)
    v2.add_argument("--dataset")
    v2.add_argument("--json-out", type=Path)
    v2.add_argument("--wait", type=float, default=240.0)
    v2.add_argument("--promote", action="store_true")
    oai = commands.add_parser("oai")
    oai.add_argument("--base", required=True)
    oai.add_argument("--identify", action="store_true")
    oai.add_argument("--set")
    oai.add_argument("--from-date")
    oai.add_argument("--until-date")
    oai.add_argument("--prefix", default="oai_dc")
    oai.add_argument("--limit", type=int, default=10)
    meta = commands.add_parser("metadata")
    meta.add_argument("--doi", action="append", default=[])
    meta.add_argument("--file", type=Path)
    meta.add_argument("--dataset", default="citrus-metadata")
    meta.add_argument("--limit", type=int, default=50)
    cycle_v2 = commands.add_parser("cycle-v2")
    cycle_v2.add_argument("--limit", type=int, default=10)
    cycle_v2.add_argument("--no-publish", action="store_true")
    cycle_v2.add_argument("--wait", type=float, default=300.0)
    cycle_v2.add_argument("--concurrency", type=int, default=2)
    rollback = commands.add_parser("rollback")
    rollback.add_argument("release_id")
    rollback.add_argument("reason")
    revoke = commands.add_parser("revoke")
    revoke.add_argument("doi")
    revoke.add_argument("reason")
    args = parser.parse_args()
    if not args.data_dir:
        parser.error("configure SELFCORPUS_DATA_DIR or pass --data-dir")
    db = Database(Path(args.data_dir) / "selfcorpus.sqlite")
    db.initialize()
    if args.command == "import-core":
        print(f"imported {replace_core_registry(db, args.snapshot)} DOI records")
    elif args.command == "acquire-one":
        with httpx.Client(timeout=httpx.Timeout(25, connect=8), trust_env=False) as client:
            print(
                Acquisition(db, resolver(client), metadata_resolver(client)).run_once()
                or "no runnable candidates"
            )
    elif args.command == "requeue":
        with db.write() as conn:
            changed = conn.execute(
                "UPDATE acquisition_jobs SET status='pending',attempts=0,next_at=unixepoch(),lease=NULL,"
                "lease_until=NULL,detail=? WHERE id=? AND status IN ('quarantined','failed','core_duplicate')",
                (json.dumps({"requeued_by_operator": args.reason[:200]}), args.job_id),
            ).rowcount
        print("requeued" if changed else "job is not requeueable")
        raise SystemExit(0 if changed else 1)
    elif args.command == "resolve":
        settings = load_settings(Path(args.data_dir))
        from .free.budget import Budget
        from .resolvers.fulltext import FulltextResolver

        dois = list(args.doi)
        if args.file:
            dois += [line.strip() for line in args.file.read_text(encoding="utf-8").splitlines() if line.strip()]
        dois = list(dict.fromkeys(item for item in dois if item))[: args.limit]
        budget = Budget(
            db,
            max_daily_openalex_files=settings.max_daily_openalex_files,
            max_daily_free_usd=settings.max_daily_free_usd,
        )
        rows = []
        with httpx.Client(
            timeout=httpx.Timeout(settings.http_read_timeout, connect=settings.http_connect_timeout),
            trust_env=False,
            follow_redirects=False,
        ) as client:
            providers = fulltext_providers(client, settings, budget)
            resolver = FulltextResolver(db, providers, concurrency=settings.download_concurrency)
            for doi in dois:
                result = resolver.resolve(doi=doi)
                summary = result.summary()
                summary["errors_text"] = "; ".join(f"{k}={v}" for k, v in summary["errors"].items())
                rows.append(summary)
                best = summary["locations"][0] if summary["locations"] else None
                print(f"{doi:<34} {len(summary['locations']):>2} 处  "
                      + (f"{best['provider']:<11} {best['format']:<4} {best['score']:>3}" if best else "—")
                      + (f"  {summary['errors_text'][:70]}" if summary["errors_text"] else ""))
        if args.json_out:
            args.json_out.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
            print(f"已写入 {args.json_out}")
    elif args.command == "budget":
        from .free.budget import Budget
        from .free.registry import REGISTRY

        settings = load_settings(Path(args.data_dir))
        budget = Budget(
            db,
            max_daily_openalex_files=settings.max_daily_openalex_files,
            max_daily_free_usd=settings.max_daily_free_usd,
        )
        for name in REGISTRY:
            print(json.dumps(budget.snapshot(name), ensure_ascii=False))
    elif args.command == "v2":
        settings = load_settings(Path(args.data_dir))
        from .free.budget import Budget
        from .resolvers.fulltext import FulltextResolver
        from .v2 import Pipeline

        dois = list(args.doi)
        if args.file:
            dois += [line.strip() for line in args.file.read_text(encoding="utf-8").splitlines() if line.strip()]
        dois = list(dict.fromkeys(item for item in dois if item))[: args.limit]
        budget = Budget(
            db,
            max_daily_openalex_files=settings.max_daily_openalex_files,
            max_daily_free_usd=settings.max_daily_free_usd,
        )
        ragflow_client = None
        if args.dataset or args.promote:
            from .ragflow import Ragflow

            ragflow_client = Ragflow(
                httpx.Client(timeout=httpx.Timeout(180.0, connect=10.0), trust_env=False),
                environ.get("SELFCORPUS_RAGFLOW_BASE", ""),
                environ.get("SELFCORPUS_RAGFLOW_KEY", ""),
            )
        rows = []
        with httpx.Client(
            timeout=httpx.Timeout(settings.http_read_timeout, connect=settings.http_connect_timeout),
            trust_env=False,
            follow_redirects=False,
        ) as client:
            providers = fulltext_providers(client, settings, budget)
            resolver = FulltextResolver(db, providers, concurrency=settings.download_concurrency)
            pipeline = Pipeline(
                db, settings, providers, resolver, ragflow_client,
                embedding=environ.get("SELFCORPUS_RAGFLOW_EMBEDDING", "bge-m3@OpenAI-API-Compatible"),
                budget=budget, http=client,
            )
            for doi in dois:
                result = pipeline.acquire(doi)
                if result.get("state") == "acquired":
                    result = pipeline.normalize(result)
                if args.dataset and result.get("state") == "normalized":
                    result = pipeline.publish(result, args.dataset, wait=args.wait)
                if args.promote and result.get("state") == "normalized":
                    from .v2_publish import Promoter

                    promoter = Promoter(
                        db,
                        ragflow_client,
                        environ["SELFCORPUS_RAGFLOW_DATASET"],
                        environ["SELFCORPUS_RAGFLOW_CORE_DATASET"],
                    )
                    promoter.allow_core_overlap = settings.allow_tier_b
                    promotion = promoter.promote(result, wait=args.wait)
                    result["promotion"] = promotion
                    result["state"] = promotion.get("state", result["state"])
                summary = {
                    "doi": doi,
                    "state": result.get("state"),
                    "provider": (result.get("attempts") or [{}])[-1].provider if result.get("attempts") else "",
                    "verdict": (result.get("verdict").rights if result.get("verdict") else ""),
                    "quality": ({"score": result["document"].quality.score,
                                 "structure": result["document"].quality.structure}
                                if result.get("document") else None),
                    "publish": result.get("publish"),
                    "promotion": result.get("promotion"),
                    "attempts": [f"{a.provider}:{a.outcome}" for a in (result.get("attempts") or [])],
                }
                rows.append(summary)
                print(json.dumps(summary, ensure_ascii=False))
        if args.json_out:
            args.json_out.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
            print(f"已写入 {args.json_out}")
    elif args.command == "cycle-v2":
        settings = load_settings(Path(args.data_dir))
        from .free.budget import Budget
        from .publication import Publication
        from .ragflow import Ragflow
        from .resolvers.fulltext import FulltextResolver
        from .v2 import Pipeline
        from .v2_publish import Promoter

        with db.connection() as conn:
            rows = conn.execute(
                """SELECT w.identity_json FROM candidates c JOIN works w ON w.id=c.work_id
                   WHERE c.status='accepted'
                   AND NOT EXISTS (SELECT 1 FROM ingest_operations o WHERE o.phase='verified'
                                   AND o.doi=json_extract(w.identity_json,'$.doi'))
                   AND NOT EXISTS (SELECT 1 FROM acquisition_jobs j WHERE j.candidate_id=c.id
                                   AND (j.status='quarantined'
                                        OR (j.status='retry_wait' AND j.next_at>unixepoch())))
                   ORDER BY c.priority DESC, c.rowid LIMIT ?""",
                (args.limit,),
            ).fetchall()
        dois = []
        for row in rows:
            ident = json.loads(row["identity_json"])
            if ident.get("doi"):
                dois.append(ident["doi"])
        if not dois:
            print("no candidates to process")
            raise SystemExit(0)

        dataset = environ.get("SELFCORPUS_RAGFLOW_DATASET", "")
        core_dataset = environ.get("SELFCORPUS_RAGFLOW_CORE_DATASET", "")
        budget = Budget(
            db,
            max_daily_openalex_files=settings.max_daily_openalex_files,
            max_daily_free_usd=settings.max_daily_free_usd,
        )
        ragflow_client = Ragflow(
            httpx.Client(timeout=httpx.Timeout(180.0, connect=10.0), trust_env=False),
            environ.get("SELFCORPUS_RAGFLOW_BASE", ""),
            environ.get("SELFCORPUS_RAGFLOW_KEY", ""),
        )
        publisher = Publication(db, dataset)
        published_ops: list[str] = []
        with httpx.Client(
            timeout=httpx.Timeout(settings.http_read_timeout, connect=settings.http_connect_timeout),
            trust_env=False,
            follow_redirects=False,
        ) as client:
            providers = fulltext_providers(client, settings, budget)
            resolver = FulltextResolver(db, providers, concurrency=settings.download_concurrency)
            pipeline = Pipeline(
                db, settings, providers, resolver, ragflow_client,
                embedding=environ.get("SELFCORPUS_RAGFLOW_EMBEDDING", "bge-m3@OpenAI-API-Compatible"),
                budget=budget, http=client,
            )
            promoter = Promoter(db, ragflow_client, dataset, core_dataset)
            promoter.allow_core_overlap = settings.allow_tier_b
            from concurrent.futures import ThreadPoolExecutor

            def settle(doi: str, outcome: dict, attempts: list[str]) -> None:
                """Transient trouble waits; only real licence refusals are quarantined."""
                state = outcome.get("state")
                denied = any("licence_not_allowed" in item or "license_denied" in item for item in attempts)
                with db.write() as conn:
                    row = conn.execute(
                        """SELECT j.id, j.attempts FROM acquisition_jobs j
                           JOIN candidates c ON c.id=j.candidate_id JOIN works w ON w.id=c.work_id
                           WHERE json_extract(w.identity_json,'$.doi')=? ORDER BY j.rowid DESC LIMIT 1""",
                        (doi,),
                    ).fetchone()
                    if row is None:
                        return
                    detail = json.dumps({**outcome, "attempts": attempts[:8]}, ensure_ascii=False)[:2000]
                    if state == "verified":
                        conn.execute("UPDATE acquisition_jobs SET status='fulltext_acquired', detail=? WHERE id=?",
                                     (detail, row["id"]))
                    elif denied or state in ("already_evolved", "revoked"):
                        conn.execute("UPDATE acquisition_jobs SET status='quarantined', detail=? WHERE id=?",
                                     (detail, row["id"]))
                    else:
                        count = int(row["attempts"] or 0) + 1
                        delay = min(1800 * (2 ** min(count, 5)), 86400)
                        conn.execute(
                            """UPDATE acquisition_jobs SET status='retry_wait', attempts=?,
                               next_at=unixepoch()+?, detail=? WHERE id=?""",
                            (count, delay, detail, row["id"]),
                        )

            def process(doi: str):
                try:
                    return _process(doi)
                except Exception as exc:  # noqa: BLE001 - one bad paper must not stop the batch
                    return {"doi": doi, "state": "pipeline_error", "error": f"{type(exc).__name__}: {exc}"}

            def _process(doi: str):
                result = pipeline.acquire(doi)
                attempts = [f"{a.provider}:{a.outcome}" for a in result.get("attempts") or []]
                if result.get("state") == "acquired":
                    result = pipeline.normalize(result)
                if result.get("state") != "normalized":
                    return {"doi": doi, "state": result.get("state"), "_attempts": attempts}
                promotion = promoter.promote(result, wait=args.wait, publish=False)
                promotion["_attempts"] = attempts
                return promotion

            with ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as pool:
                for promotion in pool.map(process, dois):
                    attempts = promotion.pop("_attempts", [])
                    settle(promotion.get("doi", ""), promotion, attempts)
                    print(json.dumps(promotion, ensure_ascii=False), flush=True)
                    if promotion.get("state") == "verified":
                        published_ops.append(promotion["op_id"])
        if published_ops and not args.no_publish:
            release = publisher.publish(published_ops)
            print(f"published {len(published_ops)} documents as {release}")
    elif args.command == "oai":
        settings = load_settings(Path(args.data_dir))
        from .free.budget import Budget
        from .sources.oai_pmh import OaiPmh

        budget = Budget(
            db,
            max_daily_openalex_files=settings.max_daily_openalex_files,
            max_daily_free_usd=settings.max_daily_free_usd,
        )
        with httpx.Client(timeout=httpx.Timeout(60.0, connect=10.0), trust_env=False) as client:
            source = OaiPmh(client, budget)
            if args.identify:
                print(json.dumps(source.identify(args.base), ensure_ascii=False))
            else:
                records, token = source.list_records(
                    args.base,
                    metadata_prefix=args.prefix,
                    set_spec=args.set,
                    from_date=args.from_date,
                    until_date=args.until_date,
                    limit=args.limit,
                )
                for record in records:
                    print(json.dumps(
                        {"identifier": record.identifier, "datestamp": record.datestamp,
                         "title": record.title[:90], "doi": record.doi, "urls": record.urls[:2]},
                        ensure_ascii=False))
                print(f"records={len(records)} token={'yes' if token else 'no'}")
    elif args.command == "metadata":
        settings = load_settings(Path(args.data_dir))
        from .metadata_only import MetadataOnly
        from .ragflow import Ragflow

        dois = list(args.doi)
        if args.file:
            dois += [line.strip() for line in args.file.read_text(encoding="utf-8").splitlines() if line.strip()]
        dois = list(dict.fromkeys(item for item in dois if item))[: args.limit]
        client = Ragflow(
            httpx.Client(timeout=httpx.Timeout(120.0, connect=10.0), trust_env=False),
            environ.get("SELFCORPUS_RAGFLOW_BASE", ""),
            environ.get("SELFCORPUS_RAGFLOW_KEY", ""),
        )
        recorder = MetadataOnly(db, settings, ragflow=client, dataset=args.dataset)
        for doi in dois:
            print(json.dumps(recorder.record(doi), ensure_ascii=False))
    elif args.command == "providers":
        from time import monotonic

        from .contracts import Identity as ProbeIdentity

        probe = ProbeIdentity(doi="10.1371/journal.pone.0349882")
        with httpx.Client(timeout=httpx.Timeout(12, connect=5), trust_env=False) as client:
            rows = []
            for name, instance in (
                ("crossref", Crossref(client)),
                ("openalex", OpenAlex(client)),
                ("semantic_scholar", SemanticScholar(client)),
                ("pubmed", PubMed(client)),
                ("europe_pmc", EuropePMCMetadata(client)),
            ):
                started = monotonic()
                try:
                    record = instance.lookup(probe)
                    state = "ok" if record and record.doi == probe.doi else "mismatch"
                    detail = {"doi": record.doi if record else None}
                except Unsupported:
                    state, detail = "unsupported", {}
                except ProviderUnavailable as exc:
                    state, detail = "unavailable", {"reason": str(exc)[:80]}
                rows.append(
                    {"provider": name, "state": state, "ms": int((monotonic() - started) * 1000), **detail}
                )
            print(json.dumps(rows, ensure_ascii=False, indent=1))
    elif args.command == "cycle":
        target = environ.get("SELFCORPUS_RAGFLOW_DATASET", "")
        if not target:
            raise SystemExit("SELFCORPUS_RAGFLOW_DATASET is required to publish")
        with httpx.Client(timeout=httpx.Timeout(90, connect=8), trust_env=False) as client:
            ingestion = None
            key, base = environ.get("SELFCORPUS_RAGFLOW_KEY", ""), environ.get("SELFCORPUS_RAGFLOW_BASE", "")
            core = environ.get("SELFCORPUS_RAGFLOW_CORE_DATASET", "")
            if key and base and core:
                ingestion = Ingestion(db, Ragflow(client, base, key), target, core_dataset=core)
            result = Cycle(
                db,
                Acquisition(db, resolver(client), metadata_resolver(client)),
                ingestion,
                Publication(db, target),
                poll_seconds=args.poll,
            ).run(limit=args.limit, publish=not args.no_publish)
        print(json.dumps(result, ensure_ascii=False))
        if result["status"] in ("empty", "noop", "partial", "published"):
            return
        raise SystemExit(1)
    elif args.command == "status":
        print(json.dumps(status(db)))
    elif args.command == "cleanup":
        print(json.dumps(Cleanup(db).run(dry_run=not args.apply)))
    elif args.command == "backup":
        backup(db, args.destination)
    elif args.command == "ensure-evolved":
        core = environ.get("SELFCORPUS_RAGFLOW_CORE_DATASET", "")
        with httpx.Client(timeout=httpx.Timeout(60, connect=8), trust_env=False) as client:
            rag = Ragflow(
                client, environ.get("SELFCORPUS_RAGFLOW_BASE", ""), environ.get("SELFCORPUS_RAGFLOW_KEY", "")
            )
            found = rag.find_dataset("citrus-evolved")
            if found:
                print(json.dumps({"id": found["id"], "created": False}))
            else:
                template = next((d for d in rag.datasets() if d.get("id") == core), None)
                if not template:
                    raise SystemExit("Core dataset not found; refusing to guess embedding configuration")
                created = rag.create_dataset(
                    "citrus-evolved",
                    embedding_model=template["embedding_model"],
                    chunk_method=template.get("chunk_method") or "naive",
                    parser_config=template.get("parser_config"),
                )
                print(json.dumps({"id": created["id"], "created": True}))
    elif args.command in ("stage", "ingest-step", "ingest-restart"):
        target = environ.get("SELFCORPUS_RAGFLOW_DATASET", "")
        core = environ.get("SELFCORPUS_RAGFLOW_CORE_DATASET", "")
        with httpx.Client(timeout=httpx.Timeout(90, connect=8), trust_env=False) as client:
            rag = Ragflow(
                client, environ.get("SELFCORPUS_RAGFLOW_BASE", ""), environ.get("SELFCORPUS_RAGFLOW_KEY", "")
            )
            ingest = Ingestion(db, rag, target, core_dataset=core)
            if args.command == "stage":
                result = ingest.stage(args.job_id)
            elif args.command == "ingest-restart":
                result = ingest.restart(args.operation_id)
            else:
                result = ingest.step(args.operation_id, xml_supported=args.confirmed_xml_parser)
            print(result)
    else:
        publication = Publication(db, environ.get("SELFCORPUS_RAGFLOW_DATASET", ""))
        if args.command == "publish":
            print(publication.publish(args.operation_ids))
        elif args.command == "manifest":
            print(json.dumps(publication.manifest(), ensure_ascii=False))
        elif args.command == "rollback":
            print(publication.rollback(args.release_id, args.reason))
        elif args.command == "revoke":
            publication.revoke(args.doi, args.reason)


if __name__ == "__main__":
    main()
