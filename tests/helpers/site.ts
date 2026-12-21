import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/config.ts';
import { createContext } from '../../src/crawl.ts';
import { runCheck, type RunResult } from '../../src/detect/run.ts';
import { FakeClock, FixtureServer, type Reply, type Responder } from './fixture-server.ts';

export interface PageSpec {
  status?: number;
  /** Redirect target (with a 3xx status). */
  location?: string;
  title?: string | null;
  /** Content of the robots meta tag; null for no tag. */
  robots?: string | null;
  /** Extra tags for the head, raw. */
  head?: string;
  xRobots?: string[];
  linkHeader?: string;
  /** Canonical hrefs; default is the page's own absolute URL. */
  canonical?: string[];
  h1?: string[];
  description?: string;
  /** Number of stable words in the main text. */
  words?: number;
  /** Raw JSON-LD blocks. */
  jsonLd?: string[];
  /** Paths this page links to; default is every page of the site. */
  links?: string[];
  /** Full reply override, for odd cases. */
  raw?: Reply;
}

type SpecSource = PageSpec | ((hit: number) => PageSpec);

export const DEFAULT_JSON_LD = [
  '{"@context":"https://schema.org","@type":"FAQPage","mainEntity":[{"@type":"Question","name":"How long?"}]}',
  '{"@context":"https://schema.org","@type":"BreadcrumbList"}',
];

const random = () => Math.floor(Math.random() * 1_000_000);

/**
 * A small site like the live one: stable SEO tags around prices, seats, visitor counts,
 * card order, nonces and timestamps that change on every request.
 */
export class Site {
  readonly server = new FixtureServer();
  readonly pages = new Map<string, SpecSource>();
  sitemaps: Record<string, string[]> = {
    '/sitemap-pages.xml': ['/', '/about', '/guides/g'],
    '/sitemap-routes.xml': ['/routes/a', '/routes/b'],
  };
  lastmod: Record<string, string> = { '/': '2026-12-01' };
  /** Sitemap files that answer with something else. */
  sitemapOverride: Record<string, Reply> = {};
  private hitsAtMark = new Map<string, number>();
  private readonly overrides = new Map<string, Responder>();

  /** Replaces the answer for any path (sitemap index, robots.txt, ...) until `restore`. */
  override(path: string, responder: Responder): this {
    this.overrides.set(path, responder);
    this.install();
    return this;
  }

  restore(path: string): this {
    this.overrides.delete(path);
    this.install();
    return this;
  }

  async start(): Promise<this> {
    await this.server.start();
    for (const path of ['/', '/about', '/guides/g', '/routes/a', '/routes/b']) this.pages.set(path, {});
    this.server.set('/robots.txt', { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /\n' });
    this.install();
    return this;
  }

  stop(): Promise<void> {
    return this.server.stop();
  }

  url(path: string): string {
    return this.server.url(path);
  }

  /** Changes a page. A function gets 1 for the first request of a run, 2 for the second, ... */
  set(path: string, spec: SpecSource): this {
    this.pages.set(path, spec);
    this.install();
    return this;
  }

  /** Call at the start of a run, so per-run request counts start again at 1. */
  mark(): void {
    this.hitsAtMark = new Map([...this.pages.keys()].map((path) => [path, this.server.hits(path)]));
    this.install();
  }

  private install(): void {
    const xml = { 'content-type': 'application/xml' };
    const files = Object.keys(this.sitemaps);
    this.server.set('/sitemap.xml', () => ({
      headers: xml,
      body: `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.keys(this.sitemaps)
        .map((file) => `<sitemap><loc>${this.url(file)}</loc></sitemap>`)
        .join('')}</sitemapindex>`,
    }));
    for (const file of files) {
      this.server.set(file, () =>
        this.sitemapOverride[file] ?? {
          headers: xml,
          body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${(this.sitemaps[file] ?? [])
            .map((path) => `<url><loc>${this.url(path)}</loc>${this.lastmod[path] ? `<lastmod>${this.lastmod[path]}</lastmod>` : ''}</url>`)
            .join('')}</urlset>`,
        },
      );
    }
    for (const [path, source] of this.pages) {
      this.server.set(path, (hit) => {
        const spec = typeof source === 'function' ? source(hit - (this.hitsAtMark.get(path) ?? 0)) : source;
        return this.render(path, spec);
      });
    }
    for (const [path, responder] of this.overrides) this.server.set(path, responder);
  }

  private render(path: string, spec: PageSpec): Reply {
    if (spec.raw !== undefined) return spec.raw;
    const status = spec.status ?? 200;
    if (spec.location !== undefined) return { status, headers: { Location: spec.location } };
    if (status !== 200) {
      return {
        status,
        body: '<html><head><title>Error page</title><meta name="robots" content="noindex"></head><body><main><h1>Something went wrong</h1><h1>Sorry</h1></main></body></html>',
      };
    }
    const headers: Record<string, string | string[]> = {};
    if (spec.xRobots !== undefined) headers['X-Robots-Tag'] = spec.xRobots;
    if (spec.linkHeader !== undefined) headers['Link'] = spec.linkHeader;
    const title = spec.title === undefined ? `Page ${path} | Fixture` : spec.title;
    const robots = spec.robots === undefined ? 'index, follow' : spec.robots;
    const links = (spec.links ?? [...this.pages.keys()])
      .map((href) => `<a class="card" href="${href}">Card to ${href} <span class="price">฿${random()}</span></a>`)
      .sort(() => Math.random() - 0.5)
      .join('\n');
    const text = Array.from({ length: spec.words ?? 120 }, (_, i) => `word${i}`).join(' ');
    return {
      headers,
      body: `<!DOCTYPE html><html lang="en"><head>
${title === null ? '' : `<title>${title}</title>`}
<meta name="description" content="${spec.description ?? `About ${path}`}">
${robots === null ? '' : `<meta name="robots" content="${robots}">`}
${(spec.canonical ?? [this.url(path)]).map((href) => `<link rel="canonical" href="${href}">`).join('\n')}
${(spec.jsonLd ?? DEFAULT_JSON_LD).map((block) => `<script type="application/ld+json">${block}</script>`).join('\n')}
<script>window.__site = {"nonce":"${random()}","build":"2026.12.${random()}","rid":"${random()}"};</script>
${spec.head ?? ''}
</head><body>
<main>
${(spec.h1 ?? [`Heading of ${path}`]).map((h1) => `<h1>${h1}</h1>`).join('\n')}
<div class="deal-box">Deal of the hour: ${random()} ${random()} ${random()}</div>
<p>${text}</p>
<p class="live-note">${random()} people looked at this in the last hour</p>
<table><tr><td class="price">฿${random()}</td><td><span class="seats">${random()} seats left</span></td></tr></table>
<nav>${links}</nav>
</main>
<footer><span class="stamp">Page generated ${new Date().toISOString()} · request ${random()}</span></footer>
</body></html>`,
    };
  }
}

export interface Monitor {
  run(): Promise<RunResult>;
  env: Record<string, string>;
  stateDir: string;
  /** Sleeps of the last run, to see whether a confirmation wait happened. */
  lastClock: FakeClock;
}

/** A monitor for the site with its own empty state folder. Every run uses virtual time. */
export async function monitorFor(site: Site, env: Record<string, string> = {}): Promise<Monitor> {
  const stateDir = await mkdtemp(join(tmpdir(), 'seo-monitor-test-'));
  let tick = Date.parse('2026-12-21T12:00:00Z');
  const monitor: Monitor = {
    env: { SITE_URL: site.url('/'), STATE_DIR: stateDir, ...env },
    stateDir,
    lastClock: new FakeClock(),
    run: () => {
      site.mark();
      monitor.lastClock = new FakeClock();
      const context = createContext(loadConfig(monitor.env), () => undefined, monitor.lastClock);
      context.http.backoffMs = 1;
      // Each run is 10 minutes after the one before.
      const start = (tick += 600_000);
      return runCheck(context, () => new Date(start));
    },
  };
  return monitor;
}
