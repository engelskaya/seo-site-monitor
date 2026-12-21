import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpOptions } from '../../src/fetch/http.ts';
import { RequestQueue } from '../../src/fetch/queue.ts';
import { parseSitemap, SitemapParseError } from '../../src/sitemap/parse.ts';
import { readSitemap } from '../../src/sitemap/read.ts';
import { FakeClock, FixtureServer } from '../helpers/fixture-server.ts';

const xml = { headers: { 'content-type': 'application/xml' } };

function urlset(urls: (string | [string, string])[]): string {
  const items = urls
    .map((entry) => (typeof entry === 'string' ? [entry, ''] : entry))
    .map(([loc, lastmod]) => `<url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items}\n</urlset>`;
}

function index(locs: string[]): string {
  const items = locs.map((loc) => `<sitemap><loc>${loc}</loc><lastmod>2026-12-21</lastmod></sitemap>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}</sitemapindex>`;
}

describe('parseSitemap', () => {
  it('reads a plain sitemap with lastmod', () => {
    expect(parseSitemap(urlset([['https://a.test/', '2026-12-21'], 'https://a.test/x']))).toEqual({
      kind: 'urlset',
      urls: [
        { loc: 'https://a.test/', lastmod: '2026-12-21' },
        { loc: 'https://a.test/x', lastmod: null },
      ],
    });
  });

  it('reads a sitemap index', () => {
    expect(parseSitemap(index(['https://a.test/s1.xml']))).toEqual({
      kind: 'index',
      sitemaps: [{ loc: 'https://a.test/s1.xml', lastmod: '2026-12-21' }],
    });
  });

  it('reads a sitemap with a single URL, a namespace prefix and an escaped ampersand', () => {
    const parsed = parseSitemap(
      '<s:urlset xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9"><s:url><s:loc> https://a.test/x?a=1&amp;b=2 </s:loc></s:url></s:urlset>',
    );
    expect(parsed).toEqual({ kind: 'urlset', urls: [{ loc: 'https://a.test/x?a=1&b=2', lastmod: null }] });
  });

  it('accepts an empty sitemap', () => {
    expect(parseSitemap('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>')).toEqual({
      kind: 'urlset',
      urls: [],
    });
  });

  it.each([
    ['cut-off XML', '<urlset><url><loc>https://a.test/</loc></url>'],
    ['an HTML error page', '<!DOCTYPE html><html><head><title>Oops</title></head><body><p>Error</body></html>'],
    ['another root element', '<feed><entry/></feed>'],
    ['a URL without loc', '<urlset><url><lastmod>2026-01-01</lastmod></url></urlset>'],
    ['an empty body', ''],
  ])('rejects %s', (_, body) => {
    expect(() => parseSitemap(body)).toThrow(SitemapParseError);
  });
});

describe('readSitemap', () => {
  let server: FixtureServer;
  let options: HttpOptions;

  beforeEach(async () => {
    server = await new FixtureServer().start();
    const clock = new FakeClock();
    options = {
      queue: new RequestQueue(1100, clock),
      userAgent: 'test',
      timeoutMs: 2000,
      maxBodyBytes: 100_000,
      backoffMs: 1,
      clock,
    };
  });

  afterEach(() => server.stop());

  it('follows an index to its child sitemaps and records the file of each URL', async () => {
    server.set('/sitemap.xml', { ...xml, body: index([server.url('/s-pages.xml'), server.url('/s-routes.xml')]) });
    server.set('/s-pages.xml', { ...xml, body: urlset([[server.url('/'), '2026-12-01'], server.url('/about')]) });
    server.set('/s-routes.xml', { ...xml, body: urlset([server.url('/routes/a')]) });
    const result = await readSitemap(server.url('/sitemap.xml'), options);
    expect(result.complete).toBe(true);
    expect(result.files.map((file) => [file.url, file.ok, file.kind, file.urlCount])).toEqual([
      [server.url('/sitemap.xml'), true, 'index', 0],
      [server.url('/s-pages.xml'), true, 'urlset', 2],
      [server.url('/s-routes.xml'), true, 'urlset', 1],
    ]);
    expect(result.entries).toEqual([
      { url: server.url('/'), file: server.url('/s-pages.xml'), lastmod: '2026-12-01' },
      { url: server.url('/about'), file: server.url('/s-pages.xml'), lastmod: null },
      { url: server.url('/routes/a'), file: server.url('/s-routes.xml'), lastmod: null },
    ]);
    expect(server.requests).toHaveLength(3);
  });

  it('reads a plain sitemap at the root', async () => {
    server.set('/sitemap.xml', { ...xml, body: urlset([server.url('/'), server.url('/x')]) });
    const result = await readSitemap(server.url('/sitemap.xml'), options);
    expect(result.complete).toBe(true);
    expect(result.entries.map((entry) => entry.url)).toEqual([server.url('/'), server.url('/x')]);
  });

  it.each([
    ['is not valid XML', { ...xml, body: '<urlset><url><loc>broken' }],
    ['returns 500', { status: 500 }],
    ['returns 404', { status: 404 }],
    ['returns an HTML page with status 200', { body: '<html><body><p>Maintenance</body></html>' }],
  ])('marks the result incomplete when a child sitemap %s, and keeps the other file', async (_, reply) => {
    server.set('/sitemap.xml', { ...xml, body: index([server.url('/good.xml'), server.url('/bad.xml')]) });
    server.set('/good.xml', { ...xml, body: urlset([server.url('/')]) });
    server.set('/bad.xml', reply);
    const result = await readSitemap(server.url('/sitemap.xml'), options);
    expect(result.complete).toBe(false);
    expect(result.files.find((file) => file.url === server.url('/bad.xml'))).toMatchObject({ ok: false });
    expect(result.files.find((file) => file.url === server.url('/bad.xml'))?.error).toBeTruthy();
    expect(result.entries.map((entry) => entry.url)).toEqual([server.url('/')]);
  });

  it('marks the result incomplete when the root sitemap fails', async () => {
    server.set('/sitemap.xml', { status: 503 });
    const result = await readSitemap(server.url('/sitemap.xml'), options);
    expect(result.complete).toBe(false);
    expect(result.entries).toEqual([]);
    expect(result.files[0]).toMatchObject({ ok: false, status: 503, error: 'status 503' });
  });

  it('logs URLs and child sitemaps on another host without fetching them', async () => {
    const other = await new FixtureServer().start();
    try {
      server.set('/sitemap.xml', { ...xml, body: index([server.url('/s.xml'), other.url('/s.xml')]) });
      server.set('/s.xml', { ...xml, body: urlset([server.url('/'), other.url('/page')]) });
      const result = await readSitemap(server.url('/sitemap.xml'), options);
      expect(result.complete).toBe(true);
      expect(result.entries.map((entry) => entry.url)).toEqual([server.url('/')]);
      expect(result.offHost).toEqual([other.url('/s.xml'), other.url('/page')]);
      expect(other.requests).toHaveLength(0);
    } finally {
      await other.stop();
    }
  });

  it('does not fetch the same sitemap file twice', async () => {
    server.set('/sitemap.xml', { ...xml, body: index([server.url('/s.xml'), server.url('/s.xml'), server.url('/sitemap.xml')]) });
    server.set('/s.xml', { ...xml, body: urlset([server.url('/')]) });
    const result = await readSitemap(server.url('/sitemap.xml'), options);
    expect(server.requests).toHaveLength(2);
    expect(result.complete).toBe(true);
  });
});
