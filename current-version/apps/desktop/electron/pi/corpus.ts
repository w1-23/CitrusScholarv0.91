/**
 * Candidate events for the self-evolving corpus.
 *
 * Only paper identity and how it was used leave the machine. Conversation
 * content, attachments and local paths are never included. Sending is
 * best-effort: a corpus outage must never break a research turn.
 */
import { createHash, randomUUID } from "node:crypto";

import type { GatewayClient } from "../auth.js";

const PUBLISHER_HOSTS = [
  "doi.org", "dx.doi.org", "plos.org", "nature.com", "science.org", "sciencedirect.com",
  "springer.com", "link.springer.com", "mdpi.com", "wiley.com", "onlinelibrary.wiley.com",
  "ncbi.nlm.nih.gov", "pubmed.ncbi.nlm.nih.gov", "europepmc.org", "arxiv.org", "biorxiv.org",
  "medrxiv.org", "frontiersin.org", "academic.oup.com", "cambridge.org", "tandfonline.com",
  "ieee.org", "acm.org", "jstor.org", "cell.com", "pnas.org", "asm.org", "apsnet.org",
];

const DOI_PATTERN = /\b10\.\d{4,9}\/[-._;()/:a-z0-9]+/i;

export interface CandidateIdentity {
  doi?: string;
  title?: string;
  authors?: string[];
  publication_year?: number;
}

export interface CandidateEvent {
  event_id: string;
  event_type: "source_discovered" | "source_read" | "source_cited";
  priority: "normal" | "high";
  identity: CandidateIdentity;
  locations: { url: string; provider: string; location_type: string }[];
  usage: { read?: boolean; read_scope?: "abstract" | "fulltext"; cited?: boolean; user_requested?: boolean };
}

export function normalizeDoi(value: string): string | null {
  const text = value.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "");
  const match = text.match(DOI_PATTERN);
  return match ? match[0].replace(/[.,;)\]]+$/, "").toLowerCase() : null;
}

export function doiFromUrl(url: string): string | null {
  if (!/^https?:\/\//i.test(url)) return null;
  return normalizeDoi(decodeURIComponent(url));
}

export function isPublisherUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return PUBLISHER_HOSTS.some((known) => host === known || host.endsWith("." + known));
  } catch {
    return false;
  }
}

/** A page counts as a paper when the URL is a known publisher/DOI, or its own text carries a DOI. */
export function looksScholarly(url: string, markdown: string): boolean {
  return isPublisherUrl(url) || normalizeDoi(markdown.slice(0, 4000)) !== null;
}

function stableId(prefix: string, ...parts: string[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
  return `${prefix}_${digest}`;
}

export function readEvent(url: string, title: string, markdown: string, doiHint?: string | null): CandidateEvent | null {
  if (!isPublisherUrl(url) && !looksScholarly(url, markdown)) return null;
  const doi = normalizeDoi(doiHint ?? "") ?? doiFromUrl(url) ?? normalizeDoi(markdown.slice(0, 4000));
  const cleanTitle = (title || "").trim().slice(0, 240);
  if (!doi && !cleanTitle) return null;
  return {
    event_id: stableId("evt_read", doi ?? cleanTitle, url),
    event_type: "source_read",
    priority: "normal",
    identity: { ...(doi ? { doi } : {}), ...(cleanTitle ? { title: cleanTitle } : {}) },
    locations: [{ url, provider: "deepseek_fetch", location_type: "publisher_landing_page" }],
    usage: { read: true, read_scope: "fulltext" },
  };
}

export function discoveredEvents(papers: { doi?: string; title?: string; year?: number | null }[], limit = 5): CandidateEvent[] {
  const events: CandidateEvent[] = [];
  for (const paper of papers.slice(0, limit)) {
    const doi = normalizeDoi(paper.doi ?? "");
    const title = (paper.title ?? "").trim().slice(0, 240);
    if (!doi && !title) continue;
    events.push({
      event_id: stableId("evt_disc", doi ?? title),
      event_type: "source_discovered",
      priority: "normal",
      identity: { ...(doi ? { doi } : {}), ...(title ? { title } : {}), ...(paper.year ? { publication_year: paper.year } : {}) },
      locations: [],
      usage: {},
    });
  }
  return events;
}

/** Fire-and-forget: never throws, never blocks the tool result. */
export function sendCandidate(client: GatewayClient, event: CandidateEvent): void {
  void client
    .request("POST", "/corpus/v1/candidates", event)
    .catch(() => undefined);
}

export function newEventId(kind: "read" | "cited" | "manual"): string {
  return `evt_${kind}_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
}
