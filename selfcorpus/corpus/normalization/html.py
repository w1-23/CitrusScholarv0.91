"""HTML extraction with Trafilatura (free, Apache-2.0)."""

from __future__ import annotations

from .quality import Quality, QualityFailed

MIN_BODY = 600


def html_to_markdown(content: bytes, *, url: str = "") -> tuple[str, Quality]:
    try:
        import trafilatura

        raw = content.decode("utf-8", errors="replace")
        text = trafilatura.extract(
            raw,
            url=url or None,
            output_format="markdown",
            include_links=False,
            include_images=False,
            include_tables=True,
            favor_recall=True,
        )
    except Exception as exc:  # noqa: BLE001
        raise QualityFailed(f"html_extract_failed:{type(exc).__name__}") from exc

    text = (text or "").strip()
    if len(text) < MIN_BODY:
        raise QualityFailed("html_body_too_short")

    lowered = text.lower()
    if any(hint in lowered for hint in ("verify you are human", "enable javascript", "cookie policy")):
        if len(text) < 3000:
            raise QualityFailed("html_is_a_gate_page")

    paragraphs = [p for p in text.split("\n\n") if len(p.strip()) > 80]
    metrics = {
        "characters": len(text),
        "paragraphs": len(paragraphs),
        "headings": sum(1 for line in text.splitlines() if line.startswith("#")),
    }
    score = 30 + min(len(text) // 500, 30) + (20 if metrics["headings"] else 0)
    warnings = ["html_extracted"]
    if not metrics["headings"]:
        warnings.append("no_headings")
    return text, Quality(score=min(score, 80), structure="weak", metrics=metrics, warnings=warnings)
