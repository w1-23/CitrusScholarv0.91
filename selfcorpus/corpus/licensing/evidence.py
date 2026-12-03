"""Licence evidence: what the artifact itself says, and whether it is enough."""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

from defusedxml.ElementTree import fromstring

CC_BY_4 = "https://creativecommons.org/licenses/by/4.0"
CC0_1 = "https://creativecommons.org/publicdomain/zero/1.0"
XLink = "{http://www.w3.org/1999/xlink}href"

JATS_RULES = {"/licenses/by/4.0": "CC-BY-4.0", "/publicdomain/zero/1.0": "CC0-1.0"}
PMC_CODES = {
    "cc by": "CC-BY-4.0",
    "cc by 4.0": "CC-BY-4.0",
    "cc0": "CC0-1.0",
    "cc0 1.0": "CC0-1.0",
}
ALLOWED = {"CC-BY-4.0", "CC0-1.0"}


class LicenceDenied(ValueError):
    """The artifact does not carry a licence this system may index."""


class LicenceUnverified(ValueError):
    """Evidence exists but is not strong enough for automatic indexing."""


@dataclass(frozen=True, slots=True)
class Verdict:
    rights: str
    license_url: str
    evidence_kind: str
    verdict: str  # verified | license_denied | license_unverified
    detail: str = ""

    @property
    def allowed(self) -> bool:
        return self.verdict == "verified"


def _license_links(root) -> list[str]:
    links: list[str] = []
    for element in root.iter():
        if element.tag.rsplit("}", 1)[-1] != "license":
            continue
        for item in element.iter():
            href = item.get(XLink) or item.get("href")
            if href:
                links.append(href)
    return links


def jats_licence(xml: bytes) -> Verdict:
    """Extract the exact CC URL from JATS `<permissions><license>`."""
    try:
        root = fromstring(xml)
    except Exception as exc:  # noqa: BLE001
        raise LicenceUnverified("invalid_jats") from exc
    links = _license_links(root)
    if len(links) != 1:
        raise LicenceUnverified("ambiguous_or_missing_licence")
    link = links[0]
    parsed = urlsplit(link)
    if parsed.scheme != "https" or parsed.netloc != "creativecommons.org":
        raise LicenceUnverified("licence_not_creativecommons")
    rights = JATS_RULES.get(parsed.path.rstrip("/"))
    if not rights:
        # A concrete CC URL we cannot index is a denial, not an unknown.
        raise LicenceDenied("licence_not_allowed:" + parsed.path.rstrip("/"))
    if parsed.query or parsed.fragment:
        raise LicenceUnverified("licence_url_has_query_or_fragment")
    return Verdict(rights, link, "jats_permissions", "verified")


def cross_check(jats: Verdict, pmc_code: str) -> Verdict:
    """PMC publishes the licence twice; both must agree before we trust it."""
    declared = PMC_CODES.get((pmc_code or "").strip().lower())
    if not declared:
        raise LicenceUnverified("pmc_license_code_unknown")
    if declared != jats.rights:
        raise LicenceUnverified(f"pmc_jats_mismatch:{declared}!={jats.rights}")
    return Verdict(jats.rights, jats.license_url, "pmc_json+jats", "verified", declared)


def require_allowed(verdict: Verdict) -> Verdict:
    if verdict.rights not in ALLOWED:
        raise LicenceDenied(f"licence_not_allowed:{verdict.rights}")
    return verdict
