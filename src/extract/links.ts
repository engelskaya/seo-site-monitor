import type { CheerioAPI } from 'cheerio';
import { absoluteUrl, sameHost } from '../normalize/url.ts';

/** Same-host link targets on the page: absolute, no fragment, unique, without the page itself. */
export function extractInternalLinks($: CheerioAPI, baseUrl: string, pageUrl: string): string[] {
  const links = new Set<string>();
  $('a[href]').each((_, element) => {
    const target = absoluteUrl($(element).attr('href') ?? '', baseUrl);
    if (target === null || target === pageUrl || !sameHost(target, pageUrl)) return;
    links.add(target);
  });
  return [...links].sort();
}
