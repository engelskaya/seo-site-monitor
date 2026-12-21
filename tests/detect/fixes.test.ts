import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listOutbox } from '../../src/alert/outbox.ts';
import { siteDir } from '../../src/state/store.ts';
import type { EventRecord } from '../../src/state/types.ts';
import { DEFAULT_JSON_LD, monitorFor, Site, type Monitor } from '../helpers/site.ts';

let site: Site;
let monitor: Monitor;
const A = '/routes/a';
const ALL = ['/', '/about', '/guides/g', '/routes/a', '/routes/b'];

beforeEach(async () => {
  site = await new Site().start();
  monitor = await monitorFor(site);
});

afterEach(() => site.stop());

const brief = (events: EventRecord[]) => events.map((event) => `${event.type}/${event.severity}: ${event.summary}`);
const statusKey = (result: { state: { pages: Record<string, { signals: { status?: { key: string } } }> } }, path: string) =>
  result.state.pages[site.url(path)]?.signals.status?.key;
/** 500 on every attempt of the first look (3 with retries), another answer at the second look. */
const firstLook500 = (second: { status?: number; raw?: { destroy: true } }) => (hit: number) => (hit <= 3 ? { status: 500 } : second);

describe('a page that is unavailable with a different error at each look', () => {
  it('is confirmed in the first run as one Critical alert, with the value of the second look', async () => {
    await monitor.run();
    site.set(A, firstLook500({ status: 503 }));
    const down = await monitor.run();
    expect(brief(down.alerts)).toEqual(['change/critical: /routes/a returns 503']);
    expect(statusKey(down, A)).toBe('error:503');

    for (let run = 0; run < 4; run++) {
      const still = await monitor.run();
      expect(still.alerts).toEqual([]);
      expect(still.events.filter((event) => event.type !== 'log')).toEqual([]);
    }

    site.set(A, {});
    expect(brief((await monitor.run()).alerts)).toEqual(['change/info: /routes/a is available again (200)']);
  });

  it('confirms a 5xx followed by a dropped connection', async () => {
    await monitor.run();
    site.set(A, firstLook500({ raw: { destroy: true } }));
    const down = await monitor.run();
    expect(brief(down.alerts)).toEqual(['change/critical: /routes/a is unreachable']);
    expect(statusKey(down, A)).toBe('error:unreachable');
  });

  it('only logs a move between 5xx codes and unreachable while the page stays down', async () => {
    await monitor.run();
    site.set(A, { status: 503 });
    expect(brief((await monitor.run()).alerts)).toEqual(['change/critical: /routes/a returns 503']);

    for (const next of [{ status: 500 }, { raw: { destroy: true as const } }, { status: 502 }]) {
      site.set(A, next);
      const moved = await monitor.run();
      expect(moved.alerts).toEqual([]);
      expect(moved.events.map((event) => `${event.type}:${event.signal}`)).toEqual(['log:status']);
    }
    expect(statusKey(await monitor.run(), A)).toBe('error:502');
  });

  it('emails a move between 4xx and 5xx only when both looks agree', async () => {
    await monitor.run();
    site.set(A, { status: 404 });
    expect(brief((await monitor.run()).alerts)).toEqual(['change/critical: /routes/a returns 404']);

    // 500 at the first look, 404 again at the second: nothing is confirmed, in any number of runs.
    site.set(A, firstLook500({ status: 404 }));
    for (let run = 0; run < 4; run++) {
      const mixed = await monitor.run();
      expect(mixed.alerts).toEqual([]);
      expect(mixed.events.filter((event) => event.type === 'unstable' || event.type === 'pending')).toEqual([]);
    }
    expect(statusKey(await monitor.run(), A)).toBe('error:404');

    // Server errors at both looks, with different codes: the looks agree that it moved.
    site.set(A, firstLook500({ status: 503 }));
    const moved = await monitor.run();
    expect(brief(moved.alerts)).toEqual(['change/critical: /routes/a returns 503']);
    expect((await monitor.run()).alerts).toEqual([]);

    site.set(A, { status: 410 });
    expect(brief((await monitor.run()).alerts)).toEqual(['change/critical: /routes/a returns 410']);
  });

  it('groups a site-wide outage with mixed 5xx and unreachable errors into one alert', async () => {
    await monitor.run();
    site.set('/', firstLook500({ status: 502 }));
    site.set('/about', firstLook500({ raw: { destroy: true } }));
    site.set('/guides/g', { status: 503 });
    site.set(A, { raw: { destroy: true } });
    site.set('/routes/b', firstLook500({ status: 504 }));
    const down = await monitor.run();
    expect(down.alerts).toHaveLength(1);
    expect(down.alerts[0]).toMatchObject({ type: 'change', severity: 'critical', url: site.url('/'), old: '200' });
    expect(down.alerts[0]?.summary).toMatch(/^5 of 5 pages are unavailable/);
    expect(down.alerts[0]?.urls).toEqual(ALL.map((path) => site.url(path)).sort());
    expect((await monitor.run()).alerts).toEqual([]);

    for (const path of ALL) site.set(path, {});
    const back = await monitor.run();
    expect(back.alerts).toHaveLength(1);
    expect(back.alerts[0]).toMatchObject({ severity: 'info', summary: '5 of 5 pages are available again (200)' });
  });

  it('still sends the "unstable" warning for a page that flips between working and failing', async () => {
    await monitor.run();
    site.set(A, (hit) => (hit <= 3 ? { status: 500 } : {}));
    const types: string[] = [];
    for (let run = 0; run < 3; run++) types.push(...(await monitor.run()).alerts.map((event) => event.type));
    expect(types).toEqual(['unstable']);
  });
});

describe('several crawler rules in one X-Robots-Tag value', () => {
  it('reports a Googlebot noindex that shares a header value with a Bingbot rule as Critical', async () => {
    await monitor.run();
    site.set(A, { xRobots: ['bingbot: noindex, googlebot: noindex'] });
    const result = await monitor.run();
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0]).toMatchObject({ severity: 'critical', signal: 'robotsHeader' });
    expect(result.alerts[0]?.summary).toContain('noindex for googlebot');
    expect(result.alerts[0]?.summary).toContain('noindex for bingbot');
    expect(result.snapshot.pages.find((page) => page.url === site.url(A))?.fields?.robots.combined).toEqual({ noindex: true, nofollow: false });
  });
});

describe('max-snippet:-1 means no limit', () => {
  it('is not reported at the first check', async () => {
    site.set(A, { robots: 'index, follow, max-snippet:-1' });
    site.set('/about', { xRobots: ['max-snippet: -1'] });
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it('is the same as no max-snippet at all', async () => {
    await monitor.run();
    site.set(A, { robots: 'max-snippet:-1' });
    expect((await monitor.run()).alerts).toEqual([]);
    site.set(A, { robots: 'max-snippet:20' });
    expect(brief((await monitor.run()).alerts)).toEqual(['change/warning: /routes/a max-snippet (20) added (meta tag)']);
  });
});

describe('one of several failed sitemap files recovers', () => {
  it('reports the recovered file as Info, not as a new Critical', async () => {
    await monitor.run();
    site.sitemapOverride['/sitemap-pages.xml'] = { status: 503 };
    site.sitemapOverride['/sitemap-routes.xml'] = { status: 503 };
    expect(brief((await monitor.run()).alerts)).toEqual(['change/critical: Sitemap file failed: /sitemap-pages.xml, /sitemap-routes.xml']);

    delete site.sitemapOverride['/sitemap-pages.xml'];
    expect(brief((await monitor.run()).alerts)).toEqual([
      'change/info: Sitemap file can be read again: /sitemap-pages.xml (still failing: /sitemap-routes.xml)',
    ]);
    expect((await monitor.run()).alerts).toEqual([]);

    delete site.sitemapOverride['/sitemap-routes.xml'];
    expect(brief((await monitor.run()).alerts)).toEqual(['change/info: All sitemap files can be read again']);
  });

  it('still reports another file failing later as Critical', async () => {
    await monitor.run();
    site.sitemapOverride['/sitemap-pages.xml'] = { status: 503 };
    await monitor.run();
    site.sitemapOverride['/sitemap-routes.xml'] = { status: 503 };
    expect(brief((await monitor.run()).alerts)).toEqual([
      'change/critical: Sitemap file failed: /sitemap-routes.xml (still failing: /sitemap-pages.xml)',
    ]);
  });
});

describe('JSON-LD that is only partly fixed', () => {
  it('does not say "problem fixed" while a type is still missing', async () => {
    await monitor.run();
    site.set(A, { jsonLd: [] });
    expect(brief((await monitor.run()).alerts)).toEqual(['change/warning: /routes/a JSON-LD type disappeared: BreadcrumbList, FAQPage, Question']);

    site.set(A, { jsonLd: [DEFAULT_JSON_LD[0] ?? ''] });
    expect(brief((await monitor.run()).alerts)).toEqual([
      'change/info: /routes/a JSON-LD type is back: FAQPage, Question; still missing: BreadcrumbList',
    ]);

    site.set(A, {});
    expect(brief((await monitor.run()).alerts)).toEqual(['change/info: /routes/a JSON-LD problem fixed']);
  });
});

describe('link check: a page that was never read', () => {
  it('does not evaluate a drop to zero while a new page that was never read is down', async () => {
    // Only /about links to /routes/a.
    for (const path of ['/', '/guides/g', '/routes/b', A]) site.set(path, { links: ['/', '/about', '/guides/g', '/routes/b'] });
    await monitor.run();

    // A new page is down from its first check, and /about drops its link in the same run.
    site.set('/new', { status: 500 });
    site.sitemaps['/sitemap-pages.xml'] = ['/', '/about', '/guides/g', '/new'];
    site.set('/about', { links: ['/', '/guides/g', '/routes/b'] });
    const unknown = await monitor.run();
    expect(unknown.events.filter((event) => event.signal === 'inlinks' && event.email)).toEqual([]);
    expect(unknown.state.pages[site.url(A)]?.signals.inlinks?.value).toBe('1');

    // The new page can be read and does not link to /routes/a: now the drop is real.
    site.set('/new', { links: ['/'] });
    const known = await monitor.run();
    expect(brief(known.alerts.filter((event) => event.url === site.url(A)))).toEqual([
      'change/warning: /routes/a has no internal links from other monitored pages',
    ]);
  });
});

describe('order of saving', () => {
  it('writes the alert to the outbox before the state, so a crash in between cannot lose it', async () => {
    await monitor.run();
    const dir = siteDir(monitor.stateDir, site.url('/'));
    // Saving the state fails: its temporary file name is taken by a folder.
    await mkdir(join(dir, 'state.json.tmp'));
    site.set(A, { status: 404 });
    await expect(monitor.run()).rejects.toThrow();
    const outbox = await listOutbox(dir);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.items.map((item) => item.summary)).toEqual(['/routes/a returns 404']);
  });
});
