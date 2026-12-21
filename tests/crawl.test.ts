import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { crawl, createContext, type CrawlContext } from '../src/crawl.ts';
import type { PageSnapshot } from '../src/types.ts';
import { FakeClock, FixtureServer, smallestGap } from './helpers/fixture-server.ts';

const PATHS = ['/', '/about', '/routes/a', '/routes/b'];
const xml = { headers: { 'content-type': 'application/xml' } };

/** A page like the live site: stable SEO tags around content that changes on every request. */
function dynamicPage(server: FixtureServer, path: string, extraHead = ''): () => { body: string } {
  return () => {
    const random = () => Math.floor(Math.random() * 1_000_000);
    const cards = ['/routes/a', '/routes/b', '/about']
      .map((href) => `<a class="card" href="${href}">Card <span class="price">฿${random()}</span></a>`)
      .sort(() => Math.random() - 0.5)
      .join('');
    return {
      body: `<!DOCTYPE html><html><head>
        <title>Page ${path} | Fixture</title>
        <meta name="description" content="Description of ${path}">
        <meta name="robots" content="index, follow">
        <link rel="canonical" href="${server.url(path)}">
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"BreadcrumbList"}</script>
        <script>window.__x = {"nonce":"${random()}","rid":"${random()}"};</script>
        ${extraHead}
        </head><body>
        <nav><a href="/">Home</a></nav>
        <main><h1>Heading for ${path}</h1>
          <div class="deal-box">Deal of the hour ${random()} ${random()}</div>
          <p>Some stable words about this page.</p>
          <p class="live-note">${random()} people looked at this</p>
          <span class="seats">${random()} seats left</span>
          ${cards}
        </main>
        <footer><span class="stamp">Page generated ${new Date().toISOString()} request ${random()}</span></footer>
        </body></html>`,
    };
  };
}

function stable(pages: PageSnapshot[]) {
  return pages.map((page) => ({ url: page.url, fetch: page.fetch, fields: page.fields, inlinks: page.inlinks }));
}

describe('crawl', () => {
  let server: FixtureServer;
  let context: CrawlContext;
  let logs: string[];

  beforeEach(async () => {
    server = await new FixtureServer().start();
    server.set('/robots.txt', { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /\n' });
    server.set('/sitemap.xml', {
      ...xml,
      body: `<sitemapindex><sitemap><loc>${server.url('/s1.xml')}</loc></sitemap><sitemap><loc>${server.url('/s2.xml')}</loc></sitemap></sitemapindex>`,
    });
    server.set('/s1.xml', {
      ...xml,
      body: `<urlset><url><loc>${server.url('/')}</loc><lastmod>2026-12-21</lastmod></url><url><loc>${server.url('/about')}</loc></url></urlset>`,
    });
    server.set('/s2.xml', {
      ...xml,
      body: `<urlset><url><loc>${server.url('/routes/a')}</loc></url><url><loc>${server.url('/routes/b')}</loc></url></urlset>`,
    });
    for (const path of PATHS) server.set(path, dynamicPage(server, path));
    logs = [];
    context = createContext(loadConfig({ SITE_URL: server.url('/') }), (message) => logs.push(message), new FakeClock());
  });

  afterEach(() => server.stop());

  it('reads robots.txt, every sitemap file and every page, one request each', async () => {
    const snapshot = await crawl(context);
    expect(snapshot.requestCount).toBe(1 + 3 + 4);
    expect(server.requests.map((request) => request.path)).toEqual([
      '/robots.txt', '/sitemap.xml', '/s1.xml', '/s2.xml', ...PATHS,
    ]);
    expect(snapshot.robotsTxt).toMatchObject({ status: 200, body: 'User-agent: *\nDisallow: /\n' });
    expect(snapshot.sitemap.complete).toBe(true);
    expect(snapshot.unreadPages).toEqual([]);
    expect(snapshot.pages.map((page) => [page.url, page.inSitemap, page.sitemapFiles, page.lastmod])).toEqual([
      [server.url('/'), true, [server.url('/s1.xml')], '2026-12-21'],
      [server.url('/about'), true, [server.url('/s1.xml')], null],
      [server.url('/routes/a'), true, [server.url('/s2.xml')], null],
      [server.url('/routes/b'), true, [server.url('/s2.xml')], null],
    ]);
    expect(smallestGap(context.http.queue.starts)).toBeGreaterThanOrEqual(1100);
  });

  it('extracts the same fields from pages whose prices, seats, card order and nonces change', async () => {
    const first = await crawl(context);
    const second = await crawl(context);
    expect(first.pages[2]?.fields).toMatchObject({
      title: 'Page /routes/a | Fixture',
      h1: ['Heading for /routes/a'],
      metaDescription: 'Description of /routes/a',
      wordCount: 12,
    });
    expect(stable(second.pages)).toEqual(stable(first.pages));
  });

  it('counts links from other monitored pages and ignores self-links', async () => {
    const snapshot = await crawl(context);
    const inlinks = Object.fromEntries(snapshot.pages.map((page) => [new URL(page.url).pathname, page.inlinks]));
    // Every page links to /, /about, /routes/a and /routes/b; a page's link to itself does not count.
    expect(inlinks).toEqual({ '/': 3, '/about': 3, '/routes/a': 3, '/routes/b': 3 });
  });

  it('sees a page lose all its internal links', async () => {
    const withoutB = (path: string) => () => ({
      body: dynamicPage(server, path)().body.replaceAll('href="/routes/b"', 'href="/routes/a"'),
    });
    for (const path of PATHS) server.set(path, withoutB(path));
    const snapshot = await crawl(context);
    expect(snapshot.pages.find((page) => page.url === server.url('/routes/b'))?.inlinks).toBe(0);
    expect(snapshot.pages.find((page) => page.url === server.url('/routes/a'))?.inlinks).toBe(3);
  });

  it('still checks a URL seen before that is no longer in the sitemap', async () => {
    server.set('/old', dynamicPage(server, '/old'));
    const snapshot = await crawl(context, [server.url('/old'), server.url('/about')]);
    expect(snapshot.pages).toHaveLength(5);
    expect(snapshot.pages[4]).toMatchObject({ url: server.url('/old'), inSitemap: false, sitemapFiles: [] });
    expect(snapshot.pages[4]?.fields?.title).toBe('Page /old | Fixture');
    expect(server.hits('/about')).toBe(1);
  });

  it('keeps status details and reads no SEO fields from a 404, a 500 or a redirect', async () => {
    server.remove('/about');
    server.set('/routes/a', { status: 500, body: '<title>Error</title><h1>Error</h1>' });
    server.set('/routes/b', { status: 301, headers: { Location: '/' } });
    const snapshot = await crawl(context);
    const [home, about, a, b] = snapshot.pages;
    expect(home?.fields).not.toBeNull();
    expect(about).toMatchObject({ fetch: { finalStatus: 404, outcome: 'response', hops: [] }, fields: null });
    expect(a).toMatchObject({ fetch: { finalStatus: 500, attempts: 3 }, fields: null });
    expect(b).toMatchObject({
      fetch: { finalStatus: 200, finalUrl: server.url('/'), hops: [{ status: 301, location: server.url('/') }] },
      fields: null,
    });
    expect(snapshot.unreadPages).toEqual([server.url('/about'), server.url('/routes/a'), server.url('/routes/b')]);
  });

  it('logs a request that only worked on retry', async () => {
    server.sequence('/about', [{ status: 503 }, dynamicPage(server, '/about')()]);
    const snapshot = await crawl(context);
    expect(snapshot.pages[1]).toMatchObject({ fetch: { finalStatus: 200, attempts: 2, retryReasons: ['status 503'] } });
    expect(snapshot.pages[1]?.fields).not.toBeNull();
    expect(logs).toContainEqual(expect.stringContaining('retried'));
  });

  it('reports a broken child sitemap and still checks the pages it could read', async () => {
    server.set('/s2.xml', { ...xml, body: '<urlset><url><loc>' });
    const snapshot = await crawl(context, PATHS.map((path) => server.url(path)));
    expect(snapshot.sitemap.complete).toBe(false);
    expect(snapshot.sitemap.files.map((file) => file.ok)).toEqual([true, true, false]);
    expect(snapshot.pages).toHaveLength(4);
    expect(logs).toContainEqual(expect.stringContaining('sitemap file failed'));
  });

  it('reads a header-only noindex and a Link canonical', async () => {
    server.set('/about', () => ({
      ...dynamicPage(server, '/about')(),
      headers: { 'X-Robots-Tag': ['googlebot: noindex', 'noarchive'], Link: '</>; rel="canonical"' },
    }));
    const snapshot = await crawl(context);
    const fields = snapshot.pages[1]?.fields;
    expect(fields?.robots.meta).toEqual({});
    expect(fields?.robots.header['googlebot']?.noindex).toBe(true);
    expect(fields?.robots.combined).toEqual({ noindex: true, nofollow: false });
    expect(fields?.canonical.header).toEqual([{ raw: '/', resolved: server.url('/') }]);
  });
});
