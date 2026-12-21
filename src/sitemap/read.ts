import { fetchUrl } from '../fetch/redirects.ts';
import type { HttpOptions } from '../fetch/http.ts';
import { absoluteUrl, sameHost } from '../normalize/url.ts';
import type { SitemapEntry, SitemapFile, SitemapResult } from '../types.ts';
import { parseSitemap, type ParsedSitemap } from './parse.ts';

/** Stops a broken or hostile index from causing unlimited requests. */
const MAX_SITEMAP_FILES = 50;

/**
 * Reads the sitemap at `rootUrl`, following sitemap indexes. A file that cannot be
 * fetched or parsed is reported as failed; the result is then marked incomplete, so
 * callers never treat its missing URLs as removed.
 */
export async function readSitemap(rootUrl: string, options: HttpOptions): Promise<SitemapResult> {
  const files: SitemapFile[] = [];
  const entries: SitemapEntry[] = [];
  const offHost: string[] = [];
  const queued = new Set<string>([rootUrl]);
  const pending: { url: string; lastmod: string | null }[] = [{ url: rootUrl, lastmod: null }];
  const listed = new Set<string>();

  for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
    const file: SitemapFile = {
      url: next.url,
      ok: false,
      kind: null,
      status: null,
      error: null,
      lastmod: next.lastmod,
      urlCount: 0,
    };
    files.push(file);

    const response = await fetchUrl(next.url, options);
    file.status = response.finalStatus;
    if (response.outcome !== 'response' || response.finalStatus !== 200) {
      file.error =
        response.outcome === 'response'
          ? `status ${response.finalStatus}`
          : `${response.outcome}${response.message === null ? '' : `: ${response.message}`}`;
      continue;
    }

    let parsed: ParsedSitemap;
    try {
      parsed = parseSitemap(response.body);
    } catch (error) {
      file.error = error instanceof Error ? error.message : String(error);
      continue;
    }
    file.kind = parsed.kind;

    const items = parsed.kind === 'index' ? parsed.sitemaps : parsed.urls;
    let badLoc: string | null = null;
    for (const item of items) {
      const url = absoluteUrl(item.loc);
      if (url === null) {
        badLoc = item.loc;
        break;
      }
      if (!sameHost(url, rootUrl)) {
        offHost.push(url);
        continue;
      }
      if (parsed.kind === 'index') {
        if (queued.has(url)) continue;
        if (queued.size >= MAX_SITEMAP_FILES) {
          badLoc = `${url} (more than ${MAX_SITEMAP_FILES} sitemap files)`;
          break;
        }
        queued.add(url);
        pending.push({ url, lastmod: item.lastmod });
      } else if (!listed.has(`${next.url}\n${url}`)) {
        listed.add(`${next.url}\n${url}`);
        entries.push({ url, file: next.url, lastmod: item.lastmod });
        file.urlCount++;
      }
    }
    if (badLoc !== null) {
      file.error = `unusable <loc>: ${badLoc.slice(0, 200)}`;
      continue;
    }
    file.ok = true;
  }

  return { files, entries, complete: files.every((file) => file.ok), offHost };
}
