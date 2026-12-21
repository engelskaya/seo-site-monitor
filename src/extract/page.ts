import { load } from 'cheerio';
import { absoluteUrl } from '../normalize/url.ts';
import type { Headers, PageFields } from '../types.ts';
import { buildCanonicalInfo } from './canonical.ts';
import { countWords } from './content.ts';
import { extractJsonLd } from './jsonld.ts';
import { extractInternalLinks } from './links.ts';
import { buildRobotsInfo } from './robots.ts';

/** `robots` applies to every crawler; the others are rules for that one crawler. */
const ROBOTS_META_NAMES = new Set(['robots', 'googlebot', 'bingbot']);

/** Collapses every run of whitespace to one space. In JavaScript, `\s` includes non-breaking spaces. */
export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Reads every tracked field from the server HTML of one page. The parser decodes HTML
 * entities, so `&amp;` and `&#38;` give the same text.
 */
export function extractPage(
  html: string,
  headers: Headers,
  pageUrl: string,
  ignoreSelectors: string[],
): PageFields {
  const $ = load(html);
  const baseUrl = absoluteUrl($('head base[href]').first().attr('href') ?? '', pageUrl) ?? pageUrl;

  const title = collapseWhitespace($('head title').first().text());

  const robotsMetas: { name: string; content: string }[] = [];
  let description: string | null = null;
  $('meta[name]').each((_, element) => {
    const meta = $(element);
    const name = (meta.attr('name') ?? '').trim().toLowerCase();
    const content = meta.attr('content') ?? '';
    if (ROBOTS_META_NAMES.has(name)) robotsMetas.push({ name, content });
    else if (name === 'description' && description === null) {
      description = collapseWhitespace(content);
    }
  });

  return {
    title: title === '' ? null : title,
    h1: $('h1')
      .toArray()
      .map((element) => collapseWhitespace($(element).text())),
    metaDescription: description === '' ? null : description,
    robots: buildRobotsInfo(robotsMetas, headers['x-robots-tag'] ?? []),
    canonical: buildCanonicalInfo($, headers['link'] ?? [], baseUrl, pageUrl),
    jsonLd: extractJsonLd($),
    wordCount: countWords($, ignoreSelectors),
    internalLinks: extractInternalLinks($, baseUrl, pageUrl),
  };
}
