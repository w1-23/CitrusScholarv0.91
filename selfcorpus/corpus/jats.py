"""JATS XML → Markdown.

RAGFlow's parser ingests plain text formats, not JATS XML. Europe PMC only
offers JATS, so the adapter converts the verified article into Markdown before
the artifact is stored. Identity and licence checks still run on the XML.
"""

from __future__ import annotations


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _text(element) -> str:
    if element is None:
        return ""
    return " ".join(" ".join(element.itertext()).split())


def _child(element, name: str):
    if element is None:
        return None
    for item in element:
        if _local(item.tag) == name:
            return item
    return None


def _children(element, name: str) -> list:
    if element is None:
        return []
    return [item for item in element if _local(item.tag) == name]


def _authors(meta) -> list[str]:
    names: list[str] = []
    group = _child(meta, "contrib-group")
    for contrib in _children(group, "contrib"):
        if (contrib.get("contrib-type") or "author") != "author":
            continue
        name = _child(contrib, "name")
        if name is None:
            continue
        surname, given = _text(_child(name, "surname")), _text(_child(name, "given-names"))
        label = " ".join(part for part in (given, surname) if part)
        if label:
            names.append(label)
    return names


def _paragraphs(element) -> list[str]:
    return [text for text in (_text(p) for p in _children(element, "p")) if text]


def _section(sec, depth: int, out: list[str]) -> None:
    heading = _text(_child(sec, "title"))
    if heading:
        out.append("#" * min(depth, 6) + " " + heading)
    for paragraph in _paragraphs(sec):
        out.append(paragraph)
    for fig in _children(sec, "fig"):
        label, caption = _text(_child(fig, "label")), _text(_child(fig, "caption"))
        if caption:
            out.append(f"**{label or 'Figure'}** {caption}")
    for table in _children(sec, "table-wrap"):
        label, caption = _text(_child(table, "label")), _text(_child(table, "caption"))
        if caption:
            out.append(f"**{label or 'Table'}** {caption}")
    for listing in _children(sec, "list"):
        for item in _children(listing, "list-item"):
            text = _text(item)
            if text:
                out.append("- " + text)
    for child in _children(sec, "sec"):
        _section(child, depth + 1, out)


def to_markdown(root) -> str:
    """Convert a JATS <article> element into a Markdown document."""
    out: list[str] = []
    front = _child(root, "front")
    meta = _child(front, "article-meta")

    title_group = _child(meta, "title-group")
    title = _text(_child(title_group, "article-title"))
    out.append("# " + (title or "Untitled"))

    authors = _authors(meta)
    if authors:
        out.append("**Authors:** " + ", ".join(authors[:40]))

    journal = _child(front, "journal-meta")
    journal_title = _text(_child(_child(journal, "journal-title-group"), "journal-title")) or _text(
        _child(journal, "journal-title")
    )
    year = ""
    for pub in _children(meta, "pub-date"):
        year = _text(_child(pub, "year")) or year
    doi = ""
    for item in _children(meta, "article-id"):
        if (item.get("pub-id-type") or "").lower() == "doi":
            doi = _text(item)
    line = " · ".join(part for part in (journal_title, year, ("doi:" + doi) if doi else "") if part)
    if line:
        out.append(line)

    abstract = _child(meta, "abstract")
    paragraphs = _paragraphs(abstract) if abstract is not None else []
    if paragraphs:
        out.append("## Abstract")
        out.extend(paragraphs)

    body = _child(root, "body")
    for sec in _children(body, "sec"):
        _section(sec, 2, out)
    for paragraph in _paragraphs(body):
        out.append(paragraph)

    back = _child(root, "back")
    refs = _child(back, "ref-list")
    if refs is not None:
        entries = []
        for ref in _children(refs, "ref"):
            text = _text(ref)
            if text:
                entries.append(text)
        if entries:
            out.append("## References")
            for index, entry in enumerate(entries, 1):
                out.append(f"{index}. {entry}")

    return "\n\n".join(out).strip() + "\n"
