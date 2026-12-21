import { XMLParser, XMLValidator } from 'fast-xml-parser';

export interface ParsedLoc {
  loc: string;
  lastmod: string | null;
}

export type ParsedSitemap =
  | { kind: 'index'; sitemaps: ParsedLoc[] }
  | { kind: 'urlset'; urls: ParsedLoc[] };

export class SitemapParseError extends Error {}

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => name === 'sitemap' || name === 'url',
});

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

function readLocs(items: unknown, label: string): ParsedLoc[] {
  if (items === undefined) return [];
  if (!Array.isArray(items)) throw new SitemapParseError(`unexpected <${label}> content`);
  return items.map((item: unknown, index) => {
    const record = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const loc = text(record['loc']);
    if (loc === null) throw new SitemapParseError(`<${label}> number ${index + 1} has no <loc>`);
    return { loc, lastmod: text(record['lastmod']) };
  });
}

/** Parses a sitemap index or a plain sitemap. Throws SitemapParseError on anything else. */
export function parseSitemap(xml: string): ParsedSitemap {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) {
    throw new SitemapParseError(`invalid XML: ${valid.err.msg} (line ${valid.err.line})`);
  }
  const root = parser.parse(xml) as Record<string, unknown>;
  const index = root['sitemapindex'];
  const urlset = root['urlset'];
  if (index !== undefined) {
    const body = (typeof index === 'object' && index !== null ? index : {}) as Record<string, unknown>;
    return { kind: 'index', sitemaps: readLocs(body['sitemap'], 'sitemap') };
  }
  if (urlset !== undefined) {
    const body = (typeof urlset === 'object' && urlset !== null ? urlset : {}) as Record<string, unknown>;
    return { kind: 'urlset', urls: readLocs(body['url'], 'url') };
  }
  throw new SitemapParseError('no <sitemapindex> or <urlset> root element');
}
