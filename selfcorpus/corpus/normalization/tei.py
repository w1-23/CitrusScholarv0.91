"""GROBID TEI -> Markdown (OpenAlex fulltext)."""

from __future__ import annotations

TEI_NS = "http://www.tei-c.org/ns/1.0"


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _text(element) -> str:
    if element is None:
        return ""
    return " ".join(" ".join(element.itertext()).split())


def _find(element, name: str, *, deep: bool = False):
    if element is None:
        return None
    iterator = element.iter() if deep else element
    for item in iterator:
        if _local(item.tag) == name:
            return item
    return None


def _all(element, name: str) -> list:
    if element is None:
        return []
    return [item for item in element.iter() if _local(item.tag) == name]


def _children(element, name: str) -> list:
    if element is None:
        return []
    return [item for item in element if _local(item.tag) == name]


def _person(name_element) -> str:
    if name_element is None:
        return ""
    forename = " ".join(_text(item) for item in _all(name_element, "forename"))
    surname = _text(_find(name_element, "surname", deep=True))
    return " ".join(part for part in (forename, surname) if part).strip()


def _authors(root) -> list[str]:
    analytic = _find(root, "analytic", deep=True)
    names = []
    for author in _children(analytic, "author") or []:
        person = _find(author, "persName", deep=True)
        label = _person(person)
        if label:
            names.append(label)
    if names:
        return names
    for author in _all(root, "author"):
        person = _find(author, "persName", deep=True)
        label = _person(person)
        if label:
            names.append(label)
    return names


def to_markdown(root) -> str:
    """Convert a TEI document element into Markdown."""
    out: list[str] = []
    title = _text(_find(root, "title", deep=True)) or "Untitled"
    out.append("# " + title)

    authors = _authors(root)
    if authors:
        out.append("**Authors:** " + ", ".join(authors[:40]))

    header = _find(root, "teiHeader", deep=True)
    source = _find(header, "biblStruct", deep=True)
    journal = _text(_find(source, "title", deep=True))
    year = ""
    for date in _all(root, "date"):
        when = date.get("when") or ""
        if when[:4].isdigit():
            year = when[:4]
            break
    doi = ""
    for idno in _all(root, "idno"):
        if (idno.get("type") or "").lower() == "doi":
            doi = _text(idno)
            break
    line = " · ".join(part for part in (journal, year, ("doi:" + doi) if doi else "") if part)
    if line:
        out.append(line)

    abstract = _find(root, "abstract", deep=True)
    if abstract is not None:
        paragraphs = [_text(item) for item in _all(abstract, "p") if _text(item)]
        if paragraphs:
            out.append("## Abstract")
            out.extend(paragraphs)

    body = _find(root, "body", deep=True)
    for div in _children(body, "div"):
        _emit_div(div, 2, out)

    references = _find(root, "listBibl", deep=True)
    if references is not None:
        entries = [_text(item) for item in _children(references, "biblStruct") if _text(item)]
        if entries:
            out.append("## References")
            for index, entry in enumerate(entries, 1):
                out.append(f"{index}. {entry}")

    return "\n\n".join(out).strip() + "\n"


def _emit_div(div, depth: int, out: list[str]) -> None:
    heading = _text(_children(div, "head")[0]) if _children(div, "head") else ""
    if heading:
        out.append("#" * min(depth, 6) + " " + heading)
    for paragraph in _children(div, "p"):
        text = _text(paragraph)
        if text:
            out.append(text)
    for figure in _children(div, "figure"):
        caption = _text(_find(figure, "figDesc", deep=True))
        label = _text(_find(figure, "label", deep=True))
        if caption:
            out.append(f"**{label or 'Figure'}** {caption}")
    for sub in _children(div, "div"):
        _emit_div(sub, depth + 1, out)
