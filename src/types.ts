/** Header names are lower-case; repeated headers keep every value. */
export type Headers = Record<string, string[]>;

export type TransportError = 'timeout' | 'network' | 'too_large';

/** Result of one URL after retries, without following redirects. */
export type HttpResult =
  | {
      ok: true;
      url: string;
      status: number;
      headers: Headers;
      body: string;
      /** Requests made for this URL, including retries. */
      attempts: number;
      /** Why earlier attempts were retried, e.g. "status 503" or "timeout". */
      retryReasons: string[];
    }
  | {
      ok: false;
      url: string;
      error: TransportError;
      message: string;
      attempts: number;
      retryReasons: string[];
    };

export interface Hop {
  url: string;
  status: number;
  /** Absolute redirect target. */
  location: string;
}

/**
 * - `response`: a final, non-redirect response was received (any status).
 * - `external_redirect`: the chain left the host; the target was recorded, not fetched.
 * - `redirect_loop` / `too_many_redirects` / `bad_redirect`: the chain could not be completed.
 * - `timeout` / `network` / `too_large`: no usable response.
 */
export type FetchOutcome =
  | 'response'
  | 'external_redirect'
  | 'redirect_loop'
  | 'too_many_redirects'
  | 'bad_redirect'
  | TransportError;

export interface FetchResult {
  requestedUrl: string;
  hops: Hop[];
  /** Last URL in the chain (for `external_redirect`, the target that was not fetched). */
  finalUrl: string;
  /** Status of the final response; null when there is none. */
  finalStatus: number | null;
  outcome: FetchOutcome;
  message: string | null;
  headers: Headers;
  body: string;
  /** Total requests made, over all hops and retries. */
  attempts: number;
  /** Non-empty when any hop needed a retry. */
  retryReasons: string[];
}

export interface RobotsFlags {
  noindex: boolean;
  nofollow: boolean;
}

export interface RobotsDirectives extends RobotsFlags {
  /** Other directives (noarchive, max-snippet:20, ...), lower-case, sorted, unique. */
  other: string[];
}

/** Directives per crawler. `*` holds rules that apply to every crawler. */
export type RobotsRules = Record<string, RobotsDirectives>;

export interface RobotsInfo {
  /** From `<meta name="robots">` (as `*`), `<meta name="googlebot">` and `<meta name="bingbot">`. */
  meta: RobotsRules;
  /** From `X-Robots-Tag` response headers. */
  header: RobotsRules;
  /** Most restrictive result for Google: `*` and `googlebot` rules from both sources. */
  combined: RobotsFlags;
  raw: { meta: string[]; header: string[] };
}

export interface CanonicalEntry {
  raw: string;
  /** Absolute URL, or null when the value is empty or not a valid URL. */
  resolved: string | null;
}

export interface CanonicalInfo {
  /** Every `<link rel="canonical">` in the HTML head, in document order. */
  html: CanonicalEntry[];
  /** Every `rel="canonical"` entry in HTTP `Link` headers. */
  header: CanonicalEntry[];
}

export interface JsonLdBlock {
  valid: boolean;
  types: string[];
}

export interface JsonLdInfo {
  blocks: JsonLdBlock[];
  invalidCount: number;
  /** Sorted, unique `@type` values over all valid blocks. */
  types: string[];
}

export interface PageFields {
  title: string | null;
  h1: string[];
  metaDescription: string | null;
  robots: RobotsInfo;
  canonical: CanonicalInfo;
  jsonLd: JsonLdInfo;
  wordCount: number;
  /** Same-host link targets found on the page, absolute, without fragments, excluding itself. */
  internalLinks: string[];
}

export interface SitemapEntry {
  url: string;
  /** Sitemap file that lists the URL. */
  file: string;
  lastmod: string | null;
}

export interface SitemapFile {
  url: string;
  ok: boolean;
  kind: 'index' | 'urlset' | null;
  status: number | null;
  error: string | null;
  lastmod: string | null;
  urlCount: number;
}

export interface SitemapResult {
  files: SitemapFile[];
  entries: SitemapEntry[];
  /** True only when every sitemap file was fetched and parsed. */
  complete: boolean;
  /** Page or sitemap URLs on another host: logged, never fetched. */
  offHost: string[];
}

export interface PageSnapshot {
  url: string;
  fetch: {
    hops: Hop[];
    finalUrl: string;
    finalStatus: number | null;
    outcome: FetchOutcome;
    message: string | null;
    attempts: number;
    retryReasons: string[];
  };
  inSitemap: boolean;
  sitemapFiles: string[];
  lastmod: string | null;
  /** Present only for a direct 200 HTML response. */
  fields: PageFields | null;
  /** How many other monitored pages link here (self-links ignored). */
  inlinks: number;
}

export interface Snapshot {
  siteUrl: string;
  startedAt: string;
  finishedAt: string;
  requestCount: number;
  robotsTxt: { status: number | null; outcome: FetchOutcome; body: string | null };
  sitemap: SitemapResult;
  pages: PageSnapshot[];
  /** Monitored pages that could not be read, so link counts may be too low. */
  unreadPages: string[];
}
