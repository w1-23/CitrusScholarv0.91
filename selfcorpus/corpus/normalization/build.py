"""Format dispatch: bytes in, a RAGFlow-ready document out."""

from __future__ import annotations

from dataclasses import dataclass, field

from ..jats import to_markdown as jats_to_markdown
from ..sources.base import UnsupportedFormat, detect_format
from .html import html_to_markdown
from .pdf import inspect_pdf
from .quality import Quality, assess
from .tei import to_markdown as tei_to_markdown

PARSER_VERSION = "2"


@dataclass(slots=True)
class Prepared:
    kind: str  # markdown | raw
    format: str  # jats | tei | pdf | html
    parser: str
    parser_version: str
    quality: Quality
    markdown: str = ""
    raw: bytes = b""
    extension: str = "md"
    mime: str = "text/markdown"
    warnings: list[str] = field(default_factory=list)


def prepare(content: bytes, *, title: str = "", doi: str = "", url: str = "") -> Prepared:
    detected = detect_format(content)
    if detected == "tei":
        markdown = tei_to_markdown(_parse(content))
        quality = assess(markdown, format="tei", title=title, doi=doi)
        return Prepared("markdown", "tei", "tei", PARSER_VERSION, quality, markdown=markdown,
                        warnings=list(quality.warnings))
    if detected == "xml":
        markdown = jats_to_markdown(_parse(content))
        quality = assess(markdown, format="jats", title=title, doi=doi)
        return Prepared("markdown", "jats", "jats", PARSER_VERSION, quality, markdown=markdown,
                        warnings=list(quality.warnings))
    if detected == "pdf":
        quality = inspect_pdf(content, title=title, doi=doi)
        return Prepared("raw", "pdf", "ragflow-native", PARSER_VERSION, quality, raw=content,
                        extension="pdf", mime="application/pdf", warnings=list(quality.warnings))
    if detected == "html":
        markdown, quality = html_to_markdown(content, url=url)
        if title and title.split()[0].lower() not in markdown.lower()[:4000]:
            quality.warnings.append("title_not_in_body")
        return Prepared("markdown", "html", "trafilatura", PARSER_VERSION, quality, markdown=markdown,
                        warnings=list(quality.warnings))
    raise UnsupportedFormat(f"no_normalizer_for:{detected}")


def _parse(content: bytes):
    from defusedxml.ElementTree import fromstring

    try:
        return fromstring(content)
    except Exception as exc:  # noqa: BLE001
        raise UnsupportedFormat("invalid_xml") from exc
