"""PDF inspection: keep the file, let RAGFlow parse it, but verify it is a paper."""

from __future__ import annotations

import io

from .quality import Quality, QualityFailed

MIN_FIRST_PAGE = 300


def inspect_pdf(content: bytes, *, title: str = "", doi: str = "") -> Quality:
    if not content.startswith(b"%PDF-"):
        raise QualityFailed("not_a_pdf")
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(content))
        pages = len(reader.pages)
        first = (reader.pages[0].extract_text() or "") if pages else ""
    except Exception as exc:  # noqa: BLE001
        raise QualityFailed(f"pdf_unreadable:{type(exc).__name__}") from exc

    first = " ".join(first.split())
    if pages < 2 and len(first) < MIN_FIRST_PAGE:
        raise QualityFailed("pdf_too_short")
    if len(first) < MIN_FIRST_PAGE:
        raise QualityFailed("pdf_first_page_empty")

    lowered = first.lower()
    if any(hint in lowered for hint in ("access denied", "subscribe to view", "captcha", "sign in to continue")):
        raise QualityFailed("pdf_is_a_gate_page")

    metrics = {
        "pages": pages,
        "first_page_chars": len(first),
        "title_seen": bool(title and title.split()[0].lower() in lowered),
        "doi_seen": bool(doi and doi.lower() in lowered),
    }
    score = 40 + min(pages, 20) + (20 if metrics["title_seen"] or metrics["doi_seen"] else 0)
    warnings = ["pdf_native_parse"]
    if not (metrics["title_seen"] or metrics["doi_seen"]):
        warnings.append("title_not_on_first_page")
    return Quality(score=min(score, 90), structure="weak", metrics=metrics, warnings=warnings)
