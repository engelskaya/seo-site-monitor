import type { Config } from './config.ts';
import { extractPage } from './extract/page.ts';
import type { HttpOptions } from './fetch/http.ts';
import { RequestQueue, type Clock } from './fetch/queue.ts';
import { fetchUrl } from './fetch/redirects.ts';
import { readSitemap } from './sitemap/read.ts';
import type { FetchResult, PageFields, PageSnapshot, SitemapResult, Snapshot } from './types.ts';

export type Log = (message: string) => void;

export interface CrawlContext {
  config: Config;
  http: HttpOptions;
  log: Log;
  /** Pages in a row that gave no response. After 3, retries are skipped to keep a run short. */
  failStreak: number;
}

/** Builds the single request queue and the options every fetch in a run shares. */
export function createContext(config: Config, log: Log, clock?: Clock): CrawlContext {
  const queue = new RequestQueue(config.requestDelayMs, clock);
  return {
    config,
    log,
    failStreak: 0,
    http: {
      queue,
      userAgent: config.userAgent,
      timeoutMs: config.requestTimeoutMs,
      maxBodyBytes: config.maxBodyBytes,
      clock,
    },
  };
}

function isHtml(result: FetchResult): boolean {
  const type = result.headers['content-type']?.[0];
  return type === undefined || /html/i.test(type);
}

/** SEO fields are read only from a direct 200 HTML response. */
export function fieldsFrom(result: FetchResult, config: Config): PageFields | null {
  if (result.outcome !== 'response' || result.finalStatus !== 200) return null;
  if (result.hops.length > 0 || !isHtml(result)) return null;
  return extractPage(result.body, result.headers, result.requestedUrl, config.ignoreSelectors);
}

/** Fetches one page and reads its fields. Link counts are filled in by `crawl`. */
export async function fetchPage(url: string, context: CrawlContext): Promise<PageSnapshot> {
  const result = await fetchUrl(
    url,
    context.failStreak >= 3 ? { ...context.http, maxRetries: 0 } : context.http,
  );
  context.failStreak = result.finalStatus === null && result.hops.length === 0 ? context.failStreak + 1 : 0;
  if (result.retryReasons.length > 0) {
    context.log(`retried ${url}: ${result.retryReasons.join(', ')}`);
  }
  return {
    url,
    fetch: {
      hops: result.hops,
      finalUrl: result.finalUrl,
      finalStatus: result.finalStatus,
      outcome: result.outcome,
      message: result.message,
      attempts: result.attempts,
      retryReasons: result.retryReasons,
    },
    inSitemap: false,
    sitemapFiles: [],
    lastmod: null,
    fields: fieldsFrom(result, context.config),
    inlinks: 0,
  };
}

/** For each page, how many other monitored pages link to it. */
export function countInlinks(pages: PageSnapshot[]): void {
  for (const page of pages) {
    page.inlinks = pages.filter(
      (other) => other.url !== page.url && other.fields?.internalLinks.includes(page.url) === true,
    ).length;
  }
}

/** Fills in, for each page, whether and where the sitemap lists it. */
export function attachSitemap(pages: PageSnapshot[], sitemap: SitemapResult): void {
  for (const page of pages) {
    const listed = sitemap.entries.filter((entry) => entry.url === page.url);
    page.inSitemap = listed.length > 0;
    page.sitemapFiles = listed.map((entry) => entry.file);
    page.lastmod = listed[0]?.lastmod ?? null;
  }
}

function unread(pages: PageSnapshot[]): string[] {
  return pages.filter((page) => page.fields === null).map((page) => page.url);
}

/**
 * Second look at part of the site, to confirm a change: fetches the sitemap and the
 * given pages again and returns a new snapshot. Everything else is copied from `first`.
 */
export async function recheck(
  context: CrawlContext,
  first: Snapshot,
  what: { sitemap: boolean; urls: string[] },
): Promise<Snapshot> {
  const requestsBefore = context.http.queue.starts.length;
  const sitemap = what.sitemap
    ? await readSitemap(new URL('/sitemap.xml', context.config.siteOrigin).href, context.http)
    : first.sitemap;
  const pages: PageSnapshot[] = [];
  for (const page of first.pages) {
    pages.push(what.urls.includes(page.url) ? await fetchPage(page.url, context) : structuredClone(page));
  }
  attachSitemap(pages, sitemap);
  countInlinks(pages);
  return {
    ...first,
    finishedAt: new Date().toISOString(),
    requestCount: context.http.queue.starts.length - requestsBefore,
    sitemap,
    pages,
    unreadPages: unread(pages),
  };
}

/**
 * One complete pass: robots.txt, the sitemap files, then every URL in the sitemap
 * and every URL in `knownUrls` (seen in the sitemap before). One request at a time.
 */
export async function crawl(context: CrawlContext, knownUrls: string[] = []): Promise<Snapshot> {
  const { config, http, log } = context;
  const startedAt = new Date().toISOString();
  const requestsBefore = http.queue.starts.length;

  const robots = await fetchUrl(new URL('/robots.txt', config.siteOrigin).href, http);
  const sitemap = await readSitemap(new URL('/sitemap.xml', config.siteOrigin).href, http);
  for (const file of sitemap.files) {
    if (!file.ok) log(`sitemap file failed: ${file.url} (${file.error ?? 'unknown error'})`);
  }
  for (const url of sitemap.offHost) log(`sitemap lists a URL on another host, not fetched: ${url}`);

  const urls = [...new Set([...sitemap.entries.map((entry) => entry.url), ...knownUrls])];
  const pages: PageSnapshot[] = [];
  for (const url of urls) pages.push(await fetchPage(url, context));
  attachSitemap(pages, sitemap);
  countInlinks(pages);

  return {
    siteUrl: config.siteUrl,
    startedAt,
    finishedAt: new Date().toISOString(),
    requestCount: http.queue.starts.length - requestsBefore,
    robotsTxt: {
      status: robots.finalStatus,
      outcome: robots.outcome,
      body: robots.outcome === 'response' && robots.finalStatus === 200 ? robots.body : null,
    },
    sitemap,
    pages,
    unreadPages: unread(pages),
  };
}
