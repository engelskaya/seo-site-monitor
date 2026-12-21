import type { CheerioAPI } from 'cheerio';
import { absoluteUrl } from '../normalize/url.ts';
import type { CanonicalEntry, CanonicalInfo } from '../types.ts';

function hasRel(rel: string, wanted: string): boolean {
  return rel.toLowerCase().split(/\s+/).includes(wanted);
}

/** Every `<link rel="canonical">` inside the head. Search engines ignore ones in the body. */
export function canonicalFromHtml($: CheerioAPI, baseUrl: string): CanonicalEntry[] {
  const entries: CanonicalEntry[] = [];
  $('head link[rel]').each((_, element) => {
    const link = $(element);
    if (!hasRel(link.attr('rel') ?? '', 'canonical')) return;
    const raw = link.attr('href') ?? '';
    entries.push({ raw, resolved: absoluteUrl(raw, baseUrl) });
  });
  return entries;
}

/** `Link: <url>; rel="canonical"` entries, from one or more header values. */
export function canonicalFromLinkHeader(values: string[], baseUrl: string): CanonicalEntry[] {
  const entries: CanonicalEntry[] = [];
  for (const value of values) {
    // Each entry is "<target>" followed by its parameters, up to the next "<".
    for (const match of value.matchAll(/<([^>]*)>([^<]*)/g)) {
      const raw = match[1] ?? '';
      const params = match[2] ?? '';
      const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,"]+))/i.exec(params);
      if (rel === null || !hasRel(rel[1] ?? rel[2] ?? '', 'canonical')) continue;
      entries.push({ raw, resolved: absoluteUrl(raw, baseUrl) });
    }
  }
  return entries;
}

export function buildCanonicalInfo(
  $: CheerioAPI,
  linkHeaderValues: string[],
  baseUrl: string,
  requestUrl: string,
): CanonicalInfo {
  return {
    html: canonicalFromHtml($, baseUrl),
    // A relative target in a header is relative to the requested URL, not to <base>.
    header: canonicalFromLinkHeader(linkHeaderValues, requestUrl),
  };
}

/** Distinct usable canonical targets, over both sources. */
export function canonicalTargets(info: CanonicalInfo): string[] {
  const targets = new Set<string>();
  for (const entry of [...info.html, ...info.header]) {
    if (entry.resolved !== null) targets.add(entry.resolved);
  }
  return [...targets].sort();
}
