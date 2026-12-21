import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { siteDir } from '../../src/state/store.ts';
import type { EventRecord, RunSummary, State } from '../../src/state/types.ts';
import { monitorFor, Site, type Monitor, type PageSpec } from '../helpers/site.ts';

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

async function runWith(path: string, spec: PageSpec | ((hit: number) => PageSpec)) {
  site.set(path, spec);
  return monitor.run();
}

describe('first run is an audit', () => {
  it('reports nothing on a healthy site and saves the baseline', async () => {
    const result = await monitor.run();
    expect(result.firstRun).toBe(true);
    expect(result.events).toEqual([]);
    expect(Object.keys(result.state.pages)).toHaveLength(5);
    expect(result.state.baselineComplete).toBe(true);
  });

  it('lists problems that already exist as "Already present at first check", never as changes', async () => {
    site.set(A, { robots: 'noindex, nofollow' });
    site.set('/routes/b', { status: 404 });
    site.set('/about', { canonical: [], h1: ['One', 'Two'], title: null });
    site.set('/guides/g', { robots: 'index, nofollow', jsonLd: ['{broken'], xRobots: ['bingbot: noindex', 'max-snippet: 20'] });
    const result = await monitor.run();
    expect(result.alerts.every((alert) => alert.type === 'audit' && alert.note === 'Already present at first check' && alert.old === null)).toBe(true);
    expect(brief(result.alerts).sort()).toEqual([
      'audit/critical: /routes/a is noindex, nofollow (meta tag)',
      'audit/critical: /routes/b returns 404',
      'audit/warning: /about has 2 H1 elements',
      'audit/warning: /about has no canonical URL',
      'audit/warning: /about has no title',
      'audit/warning: /guides/g has invalid JSON-LD',
      'audit/warning: /guides/g is nofollow (meta tag)',
      'audit/warning: /guides/g is noindex for bingbot; max-snippet (20) added (X-Robots-Tag header)',
    ]);
    // The same problems are not reported again.
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it('reports whatever robots state each page has, with no page treated specially', async () => {
    for (const [noindexPage, nofollowPage] of [[A, '/about'], ['/guides/g', '/routes/b']] as const) {
      const local = await new Site().start();
      try {
        local.set(noindexPage, { robots: 'noindex' });
        local.set(nofollowPage, { robots: 'nofollow' });
        const result = await (await monitorFor(local)).run();
        expect(brief(result.alerts).sort()).toEqual([
          `audit/critical: ${noindexPage} is noindex (meta tag)`,
          `audit/warning: ${nofollowPage} is nofollow (meta tag)`,
        ]);
      } finally {
        await local.stop();
      }
    }
  });

  it('looks twice before putting a failing page into the audit', async () => {
    site.set(A, (hit) => (hit <= 3 ? { status: 500 } : {}));
    const result = await monitor.run();
    expect(result.alerts).toEqual([]);
    expect(result.state.pages[site.url(A)]?.signals.status?.display).toBe('200');
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it('audits a URL the same way when it is first added to the sitemap', async () => {
    await monitor.run();
    site.set('/routes/new', { robots: 'noindex', h1: [] });
    site.sitemaps['/sitemap-routes.xml']?.push('/routes/new');
    const result = await monitor.run();
    expect(brief(result.alerts)).toEqual([
      'change/info: /routes/new was added to the sitemap',
      'audit/critical: /routes/new is noindex (meta tag)',
      'audit/warning: /routes/new has no H1',
    ]);
    expect(result.alerts[1]?.note).toBe('Already present at first check');
    expect((await monitor.run()).alerts).toEqual([]);
    // Later changes on that page are normal changes.
    expect(brief((await runWith('/routes/new', { h1: [] })).alerts)).toEqual([
      'change/info: /routes/new is no longer noindex (meta tag)',
    ]);
  });

  it('does not report URLs as "added" when the first check could not read the whole sitemap', async () => {
    site.sitemapOverride['/sitemap-routes.xml'] = { status: 503 };
    const first = await monitor.run();
    expect(brief(first.alerts)).toEqual(['audit/critical: Sitemap file failed: /sitemap-routes.xml']);
    expect(Object.keys(first.state.pages)).toHaveLength(3);
    delete site.sitemapOverride['/sitemap-routes.xml'];
    const second = await monitor.run();
    expect(brief(second.alerts)).toEqual(['change/info: All sitemap files can be read again']);
    expect(Object.keys(second.state.pages)).toHaveLength(5);
  });
});

describe('confirm every change', () => {
  it('waits CONFIRM_DELAY_MS and fetches only the affected page again', async () => {
    await monitor.run();
    const before = site.server.requests.length;
    const result = await runWith(A, { title: 'New title' });
    expect(result.alerts).toHaveLength(1);
    expect(monitor.lastClock.sleeps.filter((ms) => ms === 60_000)).toHaveLength(1);
    const paths = site.server.requests.slice(before).map((request) => request.path);
    expect(paths.filter((path) => path === A)).toHaveLength(2);
    expect(paths).toHaveLength(9 + 1);
  });

  it('logs a change that is back to the old value at the second look as transient', async () => {
    await monitor.run();
    for (const flicker of [{ status: 404 }, { robots: 'noindex' }, { title: 'Flicker' }, { canonical: [] }] as PageSpec[]) {
      // The first request of the run sees the change, the confirmation request does not.
      const result = await runWith(A, (hit) => (hit === 1 ? flicker : {}));
      expect(result.alerts).toEqual([]);
      expect(result.events.map((event) => event.type)).toEqual(['transient']);
      // Two quiet runs in between, so the flickers never add up to "unstable".
      site.set(A, {});
      expect((await monitor.run()).alerts).toEqual([]);
    }
  });

  it('keeps a third value as pending, then confirms it when it holds', async () => {
    await monitor.run();
    const first = await runWith(A, (hit) => ({ title: hit === 1 ? 'Second title' : 'Third title' }));
    expect(first.alerts).toEqual([]);
    expect(first.events.map((event) => event.type)).toEqual(['pending']);
    expect(first.state.pages[site.url(A)]?.signals.title?.display).toBe('"Page /routes/a | Fixture"');
    expect(first.state.pages[site.url(A)]?.pending.title).toEqual({ runs: 1, alerted: false });

    const second = await runWith(A, { title: 'Third title' });
    expect(brief(second.alerts)).toEqual(['change/warning: /routes/a title changed']);
    expect(second.alerts[0]).toMatchObject({ old: '"Page /routes/a | Fixture"', new: '"Third title"' });
    expect(second.state.pages[site.url(A)]?.pending).toEqual({});
  });

  it('sends one "unstable" warning when a field has no steady value for 3 runs', async () => {
    await monitor.run();
    let n = 0;
    site.set(A, () => ({ title: `Title number ${++n}` }));
    expect((await monitor.run()).alerts).toEqual([]);
    expect((await monitor.run()).alerts).toEqual([]);
    const third = await monitor.run();
    expect(brief(third.alerts)).toEqual(['unstable/warning: /routes/a Title is unstable: no steady value for 3 runs']);
    expect(third.alerts[0]).toMatchObject({ field: 'Title', url: site.url(A), old: '"Page /routes/a | Fixture"' });
    // Only once, however long it lasts.
    expect((await monitor.run()).alerts).toEqual([]);
    expect((await monitor.run()).alerts).toEqual([]);
    // When it settles, the confirmed change is reported.
    const settled = await runWith(A, { title: 'Settled title' });
    expect(brief(settled.alerts)).toEqual(['change/warning: /routes/a title changed']);
  });

  it('shares one CONFIRM_DELAY_MS wait between all changes of a run', async () => {
    await monitor.run();
    const before = site.server.requests.length;
    site.set(A, { title: 'New title', robots: 'noindex' });
    site.set('/about', { status: 404 });
    site.set('/guides/g', { canonical: [] });
    site.set('/routes/b', { h1: [] });
    site.sitemaps['/sitemap-pages.xml'] = ['/', '/about'];
    const result = await monitor.run();
    expect(brief(result.alerts).sort()).toEqual([
      'change/critical: /about returns 404',
      'change/critical: /routes/a is now noindex (meta tag)',
      'change/warning: /guides/g has no canonical URL',
      'change/warning: /guides/g was removed from the sitemap',
      'change/warning: /routes/a title changed',
      'change/warning: /routes/b has no H1',
    ]);
    // One wait for the whole run, not one per change or per page.
    expect(monitor.lastClock.sleeps.filter((ms) => ms === 60_000)).toHaveLength(1);
    // First look: robots.txt, 3 sitemap files, 5 pages. Second look: 3 sitemap files and each changed page once.
    const paths = site.server.requests.slice(before).map((request) => request.path);
    // (/guides/g left the sitemap, so it is fetched last, as a URL seen there before.)
    expect(paths.slice(0, 9)).toEqual(['/robots.txt', '/sitemap.xml', '/sitemap-pages.xml', '/sitemap-routes.xml', '/', '/about', A, '/routes/b', '/guides/g']);
    expect(paths.slice(9)).toEqual(['/sitemap.xml', '/sitemap-pages.xml', '/sitemap-routes.xml', '/about', A, '/routes/b', '/guides/g']);
    expect(result.summary.requests).toBe(16);
  });

  it('uses the configured CONFIRM_DELAY_MS', async () => {
    monitor.env['CONFIRM_DELAY_MS'] = '5000';
    await monitor.run();
    await runWith(A, { title: 'New title' });
    expect(monitor.lastClock.sleeps.filter((ms) => ms === 5000)).toHaveLength(1);
    expect(monitor.lastClock.sleeps).not.toContain(60_000);
  });

  it('does not let a change seen only at the second look into the state', async () => {
    await monitor.run();
    // The title differs at both looks; the H1 differs only at the second look.
    const result = await runWith(A, (hit) => (hit === 1 ? { title: 'T2' } : { title: 'T2', h1: [] }));
    expect(brief(result.alerts)).toEqual(['change/warning: /routes/a title changed']);
    // The H1 problem is found and confirmed by the next run.
    expect(brief((await runWith(A, { title: 'T2', h1: [] })).alerts)).toEqual(['change/warning: /routes/a has no H1']);
  });
});

describe('one cause, one alert', () => {
  it('a 404 does not cause title, H1, robots, canonical or JSON-LD alerts', async () => {
    await monitor.run();
    // The error page has another title, two H1s, noindex, no canonical and no JSON-LD.
    const result = await runWith(A, { status: 404 });
    expect(brief(result.alerts)).toEqual(['change/critical: /routes/a returns 404']);
    const state = result.state.pages[site.url(A)];
    expect(state?.signals.title?.display).toBe('"Page /routes/a | Fixture"');
    expect(state?.signals.robotsMeta?.display).toBe('index, follow');
    expect(result.events.filter((event) => event.signal !== 'status')).toEqual([]);
  });

  it('a 500 and a redirect do not cause SEO field alerts either', async () => {
    await monitor.run();
    expect(brief((await runWith(A, { status: 500 })).alerts)).toEqual(['change/critical: /routes/a returns 500']);
    expect(brief((await runWith(A, { status: 302, location: '/about' })).alerts)).toEqual([
      'change/warning: /routes/a redirects to /about',
    ]);
  });

  it('keeps the last good SEO fields and compares against them after recovery', async () => {
    await monitor.run();
    await runWith(A, { status: 404 });
    const same = await runWith(A, {});
    expect(brief(same.alerts)).toEqual(['change/info: /routes/a is available again (200)']);

    await runWith(A, { status: 404 });
    const changed = await runWith(A, { title: 'Changed while it was down', robots: 'noindex' });
    expect(brief(changed.alerts)).toEqual([
      'change/info: /routes/a is available again (200)',
      'change/critical: /routes/a is now noindex (meta tag)',
      'change/warning: /routes/a title changed',
    ]);
    expect(changed.alerts[2]?.old).toBe('"Page /routes/a | Fixture"');
  });

  it('a page that is 404 at the very first check and later returns 200', async () => {
    site.set(A, { status: 404 });
    const first = await monitor.run();
    expect(brief(first.alerts)).toEqual(['audit/critical: /routes/a returns 404']);
    expect(first.alerts[0]?.note).toBe('Already present at first check');
    // Nothing from the error page (its title, two H1s, noindex, no canonical) became a baseline.
    expect(Object.keys(first.state.pages[site.url(A)]?.signals ?? {}).sort()).toEqual(['sitemap', 'status']);
    expect((await monitor.run()).alerts).toEqual([]);

    // It comes back with problems of its own.
    const back = await runWith(A, { robots: 'noindex', canonical: ['/routes/b'], h1: ['One', 'Two'], title: 'Real title' });
    expect(brief(back.alerts)).toEqual([
      'change/info: /routes/a is available again (200)',
      'audit/critical: /routes/a is noindex (meta tag)',
      `audit/critical: /routes/a canonical points to another URL: ${site.url('/routes/b')}`,
      'audit/warning: /routes/a has 2 H1 elements',
    ]);
    expect(back.alerts[0]).toMatchObject({ old: '404', new: '200' });
    for (const audit of back.alerts.slice(1)) {
      expect(audit).toMatchObject({ type: 'audit', old: null, note: 'Already present at first successful read' });
    }
    // No "changed" alerts for fields that had no baseline.
    expect(back.events.filter((event) => event.type === 'change' && event.signal !== 'status')).toEqual([]);
    // The only other events are log lines: the four other pages gained a linking page.
    const logged = back.events.filter((event) => !event.email);
    expect(logged.map((event) => `${event.type} ${event.field}: ${event.old} -> ${event.new}`)).toEqual(
      Array.from({ length: 4 }, () => 'log Internal links: 3 linking pages -> 4 linking pages'),
    );
    expect(logged.map((event) => event.url)).not.toContain(site.url(A));

    // Its fields are now the baseline.
    const saved = back.state.pages[site.url(A)];
    expect(saved?.signals.title?.display).toBe('"Real title"');
    expect(saved?.signals.h1?.display).toBe('"One" | "Two"');
    expect(saved?.signals.canonical?.display).toBe(site.url('/routes/b'));
    expect(saved?.signals.robotsMeta?.display).toBe('noindex');
    expect(saved?.contentBaseline).toBeGreaterThan(100);
    expect(saved?.jsonLdKnown).toEqual(['BreadcrumbList', 'FAQPage', 'Question']);
    expect((await monitor.run()).events).toEqual([]);

    // From here on, changes are compared with that baseline.
    const later = await runWith(A, { robots: 'noindex', canonical: ['/routes/b'], h1: ['One', 'Two'], title: 'Another title' });
    expect(brief(later.alerts)).toEqual(['change/warning: /routes/a title changed']);
    expect(later.alerts[0]).toMatchObject({ old: '"Real title"', new: '"Another title"' });
  });

  it('a page that is 404 at the first check and comes back healthy sends only the recovery', async () => {
    site.set(A, { status: 404 });
    await monitor.run();
    const back = await runWith(A, {});
    expect(brief(back.alerts)).toEqual(['change/info: /routes/a is available again (200)']);
    expect(back.events.filter((event) => event.url === site.url(A))).toHaveLength(1);
    expect((await monitor.run()).events).toEqual([]);
  });
});

describe('sitemap failure is not page removal', () => {
  it('keeps checking the pages of a failed sitemap file and reports no removals', async () => {
    await monitor.run();
    site.sitemapOverride['/sitemap-routes.xml'] = { status: 404 };
    const result = await monitor.run();
    expect(brief(result.alerts)).toEqual(['change/critical: Sitemap file failed: /sitemap-routes.xml']);
    expect(result.snapshot.pages).toHaveLength(5);
    expect(result.state.pages[site.url(A)]?.signals.sitemap?.key).toBe('listed');
  });

  it('reports a failing sitemap index once', async () => {
    await monitor.run();
    site.override('/sitemap.xml', { status: 500 });
    const result = await monitor.run();
    expect(brief(result.alerts)).toEqual(['change/critical: Sitemap file failed: /sitemap.xml']);
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it('still reports a real removal after the sitemap works again', async () => {
    await monitor.run();
    site.sitemapOverride['/sitemap-routes.xml'] = { status: 404 };
    await monitor.run();
    delete site.sitemapOverride['/sitemap-routes.xml'];
    site.sitemaps['/sitemap-routes.xml'] = ['/routes/b'];
    expect(brief((await monitor.run()).alerts).sort()).toEqual([
      'change/info: All sitemap files can be read again',
      'change/warning: /routes/a was removed from the sitemap',
    ]);
  });

  it('logs a transient sitemap failure without an alert', async () => {
    await monitor.run();
    let hits = 0;
    site.override('/sitemap-routes.xml', () =>
      ++hits === 1
        ? { body: 'not xml' }
        : { headers: { 'content-type': 'application/xml' }, body: `<urlset><url><loc>${site.url(A)}</loc></url><url><loc>${site.url('/routes/b')}</loc></url></urlset>` },
    );
    const result = await monitor.run();
    expect(result.alerts).toEqual([]);
    expect(result.events.map((event) => `${event.type}:${event.signal}`)).toEqual(['transient:sitemapHealth']);
  });
});

describe('site-wide failure is one alert', () => {
  it('groups pages that fail in the same way and lists the URLs', async () => {
    await monitor.run();
    for (const path of ALL) site.set(path, { status: 503 });
    const result = await monitor.run();
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0]).toMatchObject({
      type: 'change',
      severity: 'critical',
      field: 'HTTP status',
      url: site.url('/'),
      old: '200',
      new: '503',
      summary: '5 of 5 pages have the same problem: 503',
      urls: ALL.map((path) => site.url(path)).sort(),
    });
    expect((await monitor.run()).alerts).toEqual([]);

    for (const path of ALL) site.set(path, {});
    const recovered = await monitor.run();
    expect(recovered.alerts).toHaveLength(1);
    expect(recovered.alerts[0]).toMatchObject({ severity: 'info', summary: '5 of 5 pages are available again (200)' });
    expect(recovered.alerts[0]?.urls).toHaveLength(5);
  });

  it('folds the sitemap failure of an outage into the same alert', async () => {
    await monitor.run();
    const down = { destroy: true };
    for (const path of ALL) site.set(path, { raw: down });
    for (const file of ['/sitemap.xml', '/robots.txt']) site.override(file, down);
    const result = await monitor.run();
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0]).toMatchObject({ severity: 'critical', summary: '5 of 5 pages have the same problem: unreachable' });
    expect(result.alerts[0]?.new).toContain('/sitemap.xml failed');
    expect(result.state.site.signals.sitemapHealth?.key).toBe('["/sitemap.xml"]');
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it('groups a majority and keeps a different failure separate', async () => {
    await monitor.run();
    for (const path of ['/', '/about', '/guides/g']) site.set(path, { status: 500 });
    site.set(A, { status: 404 });
    const result = await monitor.run();
    expect(brief(result.alerts).sort()).toEqual([
      'change/critical: /routes/a returns 404',
      'change/critical: 3 of 5 pages have the same problem: 500',
    ]);
  });

  it('does not group when fewer than most pages fail', async () => {
    await monitor.run();
    site.set(A, { status: 500 });
    site.set('/about', { status: 500 });
    expect((await monitor.run()).alerts).toHaveLength(2);
  });

  it('groups a site-wide redirect to the same target', async () => {
    site.set('/maintenance', {});
    await monitor.run();
    for (const path of ALL) site.set(path, { status: 302, location: '/maintenance' });
    const result = await monitor.run();
    expect(result.alerts).toHaveLength(1);
    expect(result.alerts[0]).toMatchObject({ severity: 'warning', summary: '5 of 5 pages have the same problem: 302 → /maintenance (200)' });
  });
});

describe('content size baseline', () => {
  it('keeps the healthy baseline while a drop is active', async () => {
    await monitor.run();
    const page = () => monitor.run().then((result) => ({ result, state: result.state.pages[site.url(A)] }));
    const healthy = (await page()).state?.contentBaseline ?? 0;
    expect(healthy).toBeGreaterThan(120);

    site.set(A, { words: 40 });
    expect(brief((await page()).result.alerts)).toEqual([expect.stringContaining('content collapsed')]);
    // Falls further and wobbles while still collapsed: no new alert, baseline unchanged.
    for (const words of [20, 45, 5]) {
      site.set(A, { words });
      const next = await page();
      expect(next.result.alerts).toEqual([]);
      expect(next.state?.contentBaseline).toBe(healthy);
    }
    // Recovery is measured against the healthy baseline, not against the collapsed size.
    site.set(A, { words: 50 });
    expect((await page()).result.alerts).toEqual([]);
    site.set(A, { words: 110 });
    const recovered = await page();
    expect(brief(recovered.result.alerts)).toEqual(['change/info: /routes/a content size recovered']);
    expect(recovered.state?.contentBaseline).toBe(healthy);
  });

  it('catches a slow drop, because shrinking never lowers the baseline', async () => {
    await monitor.run();
    for (const words of [100, 85, 70, 60]) {
      expect((await runWith(A, { words })).alerts).toEqual([]);
    }
    expect(brief((await runWith(A, { words: 45 })).alerts)).toEqual([expect.stringContaining('content collapsed')]);
  });

  it('raises the baseline only after growth was seen in two runs', async () => {
    await monitor.run();
    const baselineOf = (result: Awaited<ReturnType<Monitor['run']>>) => result.state.pages[site.url(A)]?.contentBaseline ?? 0;
    const start = baselineOf(await monitor.run());
    expect(baselineOf(await runWith(A, { words: 600 }))).toBe(start);
    const grown = baselineOf(await monitor.run());
    expect(grown).toBeGreaterThan(600);
    // A drop is now measured against the larger page.
    expect(brief((await runWith(A, { words: 200 })).alerts)).toEqual([expect.stringContaining('content collapsed')]);
  });

  it('uses CONTENT_DROP_RATIO', async () => {
    monitor.env['CONTENT_DROP_RATIO'] = '0.9';
    await monitor.run();
    expect(brief((await runWith(A, { words: 100 })).alerts)).toEqual([expect.stringContaining('below 90% of the baseline')]);
  });

  it('counts with IGNORE_SELECTORS only for content size', async () => {
    // With nothing ignored, the random numbers are counted, but their count stays the same.
    monitor.env['IGNORE_SELECTORS'] = '.nothing';
    await monitor.run();
    expect((await monitor.run()).alerts).toEqual([]);
  });
});

describe('skip unreliable link counts', () => {
  it('does not evaluate a drop to zero while a linking page cannot be read', async () => {
    // Only /about links to /routes/a.
    for (const path of ['/', '/guides/g', '/routes/b', A]) site.set(path, { links: ['/', '/about', '/guides/g', '/routes/b'] });
    await monitor.run();
    expect((await monitor.run()).state.pages[site.url(A)]?.signals.inlinks?.value).toBe('1');

    const down = await runWith('/about', { status: 500 });
    expect(brief(down.alerts)).toEqual(['change/critical: /about returns 500']);
    expect(down.state.pages[site.url(A)]?.signals.inlinks?.value).toBe('1');
    expect((await monitor.run()).alerts).toEqual([]);

    // A page that never linked to /routes/a going down does not block the check either way.
    expect(down.events.filter((event) => event.signal === 'inlinks' && event.email)).toEqual([]);

    // /about is back without the link: now the drop is real and is reported.
    const back = await runWith('/about', { links: ['/', '/guides/g', '/routes/b'] });
    expect(brief(back.alerts).sort()).toEqual([
      'change/info: /about is available again (200)',
      'change/warning: /routes/a has no internal links from other monitored pages',
    ]);
  });
});

describe('link counts while another page is down', () => {
  it('still reports a drop to zero when the unreadable page did not link to the target', async () => {
    // /guides/g never links to /routes/a.
    site.set('/guides/g', { links: ['/', '/about', '/routes/b'] });
    await monitor.run();
    expect(brief((await runWith('/guides/g', { status: 404 })).alerts)).toEqual(['change/critical: /guides/g returns 404']);

    const others = ['/', '/about', '/routes/b', A];
    for (const path of others) site.set(path, { links: ['/', '/about', '/routes/b'] });
    const result = await monitor.run();
    expect(brief(result.alerts)).toEqual(['change/warning: /routes/a has no internal links from other monitored pages']);
  });

  it('keeps counting links at the first check when one page is already down', async () => {
    site.set('/guides/g', { status: 404 });
    const first = await monitor.run();
    expect(brief(first.alerts)).toEqual(['audit/critical: /guides/g returns 404']);
    expect(first.state.pages[site.url(A)]?.signals.inlinks?.value).toBe('3');
    // A page with no links from readable pages is not judged while the unread page might link to it.
    expect(first.state.pages[site.url('/guides/g')]?.signals.inlinks).toBeUndefined();
  });

  it('does not log lower counts that only reflect the unreadable page', async () => {
    await monitor.run();
    const result = await runWith('/about', { status: 500 });
    expect(brief(result.alerts)).toEqual(['change/critical: /about returns 500']);
    expect(result.events.filter((event) => event.signal === 'inlinks')).toEqual([]);
    expect(result.state.pages[site.url(A)]?.signals.inlinks?.value).toBe('4');
  });
});

describe('robots: other directives', () => {
  it.each([
    ['nosnippet appears', 'index, follow', 'nosnippet', 'nosnippet added'],
    ['nosnippet disappears', 'nosnippet', 'index, follow', 'nosnippet removed'],
    ['max-snippet appears', 'index, follow', 'max-snippet:50', 'max-snippet (50) added'],
    ['max-snippet changes', 'max-snippet:50', 'max-snippet: 20', 'max-snippet changed from 50 to 20'],
    ['max-snippet disappears', 'max-snippet:50', 'index, follow', 'max-snippet removed'],
    ['unavailable_after appears', 'index, follow', 'unavailable_after: 2027-01-31', 'unavailable_after (2027-01-31) added'],
    ['unavailable_after changes', 'unavailable_after: 2027-01-31', 'unavailable_after: 2027-06-30', 'unavailable_after changed from 2027-01-31 to 2027-06-30'],
    ['noimageindex appears', 'index, follow', 'noimageindex', 'noimageindex added'],
    ['noimageindex disappears', 'noimageindex', 'all', 'noimageindex removed'],
  ])('sends a Warning when %s (meta tag and header)', async (_, before, after, text) => {
    site.set(A, { robots: before });
    site.set('/about', { xRobots: [before] });
    await monitor.run();
    site.set(A, { robots: after });
    site.set('/about', { xRobots: [after] });
    const result = await monitor.run();
    expect(brief(result.alerts)).toEqual([
      `change/warning: /about ${text} (X-Robots-Tag header)`,
      `change/warning: /routes/a ${text} (meta tag)`,
    ]);
    expect(result.alerts.map((alert) => alert.field)).toEqual(['Robots (X-Robots-Tag header)', 'Robots (meta tag)']);
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it.each([
    ['noarchive', 'noarchive'],
    ['notranslate', 'notranslate'],
    ['max-image-preview', 'max-image-preview:large'],
    ['max-video-preview', 'max-video-preview:-1'],
    ['an unknown directive', 'somethingnew'],
    ['an unknown directive with a value', 'future-rule: 7'],
  ])('only logs %s appearing, changing place and disappearing', async (_, directive) => {
    await monitor.run();
    const appeared = await runWith(A, { robots: `index, follow, ${directive}`, xRobots: [directive] });
    expect(appeared.alerts).toEqual([]);
    expect(appeared.events.map((event) => `${event.type}:${event.field}`)).toEqual([
      'log:Robots (meta tag)',
      'log:Robots (X-Robots-Tag header)',
    ]);
    expect(monitor.lastClock.sleeps).not.toContain(60_000);
    const gone = await runWith(A, {});
    expect(gone.alerts).toEqual([]);
    expect(gone.events).toHaveLength(2);
  });

  it('max-image-preview value change is only logged', async () => {
    site.set(A, { robots: 'max-image-preview:large' });
    await monitor.run();
    const result = await runWith(A, { robots: 'max-image-preview:none' });
    expect(result.alerts).toEqual([]);
    expect(result.events.map((event) => event.type)).toEqual(['log']);
  });

  it('"none" equals "noindex, nofollow" in both sources', async () => {
    site.set(A, { robots: 'none', xRobots: ['noindex, nofollow'] });
    await monitor.run();
    const swapped = await runWith(A, { robots: 'NOFOLLOW, noindex', xRobots: ['None'] });
    expect(swapped.events).toEqual([]);
    // And "none" appearing is reported as noindex plus nofollow.
    const local = await runWith('/about', { robots: 'none' });
    expect(brief(local.alerts)).toEqual(['change/critical: /about is now noindex, nofollow (meta tag)']);
  });

  it('a log-only directive next to a real change does not hide or change the alert', async () => {
    await monitor.run();
    const result = await runWith(A, { robots: 'noindex, noarchive' });
    expect(brief(result.alerts)).toEqual(['change/critical: /routes/a is now noindex (meta tag)']);
    expect(result.alerts[0]?.new).toBe('noindex, noarchive');
  });
});

describe('robots: rules for one crawler', () => {
  it.each([
    ['noindex', 'bingbot'],
    ['nofollow', 'bingbot'],
    ['noindex', 'yandexbot'],
    ['nofollow', 'googlebot-news'],
  ])('sends a Warning naming the crawler when %s for %s appears and when it disappears', async (directive, crawler) => {
    await monitor.run();
    const appeared = await runWith(A, { xRobots: [`${crawler}: ${directive}`] });
    expect(brief(appeared.alerts)).toEqual([
      `change/warning: /routes/a is now ${directive} for ${crawler} (X-Robots-Tag header)`,
    ]);
    expect(appeared.alerts[0]).toMatchObject({ old: 'index, follow', new: `${crawler}: ${directive}` });
    // The combined result is worked out for Google and does not change.
    expect(appeared.snapshot.pages.find((page) => page.url === site.url(A))?.fields?.robots.combined).toEqual({ noindex: false, nofollow: false });
    expect((await monitor.run()).alerts).toEqual([]);

    const gone = await runWith(A, {});
    expect(brief(gone.alerts)).toEqual([
      `change/warning: /routes/a is no longer ${directive} for ${crawler} (X-Robots-Tag header)`,
    ]);
  });

  it.each(['noindex', 'nofollow'])('reads <meta name="bingbot"> like a bingbot header rule: %s', async (directive) => {
    await monitor.run();
    const appeared = await runWith(A, { head: `<meta name="BingBot" content="${directive}">` });
    expect(brief(appeared.alerts)).toEqual([`change/warning: /routes/a is now ${directive} for bingbot (meta tag)`]);
    expect(appeared.alerts[0]).toMatchObject({ field: 'Robots (meta tag)', old: 'index, follow', new: `bingbot: ${directive}` });
    const fields = appeared.snapshot.pages.find((page) => page.url === site.url(A))?.fields;
    expect(fields?.robots.meta['bingbot']?.[directive as 'noindex' | 'nofollow']).toBe(true);
    // The combined result is worked out for Google and does not change.
    expect(fields?.robots.combined).toEqual({ noindex: false, nofollow: false });
    expect((await monitor.run()).alerts).toEqual([]);

    const gone = await runWith(A, {});
    expect(brief(gone.alerts)).toEqual([`change/warning: /routes/a is no longer ${directive} for bingbot (meta tag)`]);
  });

  it('a bingbot meta tag that only allows is not a change', async () => {
    await monitor.run();
    const result = await runWith(A, { head: '<meta name="bingbot" content="index, follow">' });
    expect(result.events).toEqual([]);
  });

  it('a bingbot meta tag already present at the first check is audited as a Warning', async () => {
    site.set(A, { head: '<meta name="bingbot" content="noindex">' });
    const result = await monitor.run();
    expect(brief(result.alerts)).toEqual(['audit/warning: /routes/a is noindex for bingbot (meta tag)']);
  });

  it('a googlebot meta tag is a Google rule', async () => {
    await monitor.run();
    const google = await runWith(A, { head: '<meta name="googlebot" content="noindex">' });
    expect(brief(google.alerts)).toEqual(['change/critical: /routes/a is now noindex for googlebot (meta tag)']);
  });

  it('a Google rule and another crawler rule in one header are one alert with the highest severity', async () => {
    await monitor.run();
    const result = await runWith(A, { xRobots: ['bingbot: noindex', 'nofollow'] });
    expect(brief(result.alerts)).toEqual([
      'change/warning: /routes/a is now noindex for bingbot, nofollow (X-Robots-Tag header)',
    ]);
    const worse = await runWith(A, { xRobots: ['bingbot: noindex', 'nofollow', 'googlebot: noindex'] });
    expect(brief(worse.alerts)).toEqual([
      'change/critical: /routes/a is now noindex for googlebot (X-Robots-Tag header)',
    ]);
  });

  it('says which source changed when the meta tag and the header change together', async () => {
    await monitor.run();
    const result = await runWith(A, { robots: 'noindex', xRobots: ['nofollow'] });
    expect(brief(result.alerts)).toEqual([
      'change/critical: /routes/a is now noindex (meta tag)',
      'change/warning: /routes/a is now nofollow (X-Robots-Tag header)',
    ]);
  });
});

describe('H1_TEXT_CHANGE', () => {
  it('sends an email for a wording change when set to "email"', async () => {
    monitor.env['H1_TEXT_CHANGE'] = 'email';
    await monitor.run();
    const result = await runWith(A, { h1: ['A reworded heading'] });
    expect(brief(result.alerts)).toEqual(['change/warning: /routes/a H1 wording changed']);
    expect(result.alerts[0]).toMatchObject({ field: 'H1', old: '"Heading of /routes/a"', new: '"A reworded heading"' });
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it('still sends one alert, not two, when the H1 is removed in "email" mode', async () => {
    monitor.env['H1_TEXT_CHANGE'] = 'email';
    await monitor.run();
    expect(brief((await runWith(A, { h1: [] })).alerts)).toEqual(['change/warning: /routes/a has no H1']);
  });

  it('switching the setting is not a change of the page', async () => {
    await monitor.run();
    monitor.env['H1_TEXT_CHANGE'] = 'email';
    expect((await monitor.run()).events).toEqual([]);
    monitor.env['H1_TEXT_CHANGE'] = 'log';
    expect((await monitor.run()).events).toEqual([]);
  });
});

describe('state files', () => {
  it('a changed SITE_URL gets its own baseline in the same STATE_DIR', async () => {
    site.set(A, { robots: 'noindex' });
    const first = await monitor.run();
    expect(first.alerts).toHaveLength(1);

    const copy = await new Site().start();
    try {
      copy.set('/about', { title: null });
      const other = await monitorFor(copy, { STATE_DIR: monitor.stateDir });
      const result = await other.run();
      expect(result.firstRun).toBe(true);
      expect(brief(result.alerts)).toEqual(['audit/warning: /about has no title']);
      expect(result.dir).not.toBe(first.dir);
      expect((await readdir(monitor.stateDir)).sort()).toEqual(
        [siteDir('', site.url('/')), siteDir('', copy.url('/'))].sort(),
      );
      // The first site's baseline is untouched.
      const again = await monitor.run();
      expect(again.firstRun).toBe(false);
      expect(again.alerts).toEqual([]);
    } finally {
      await copy.stop();
    }
  });

  it('writes readable state, every event and one line per run, without addresses', async () => {
    monitor.env['ALERT_TO'] = 'secret-recipient@example.com';
    monitor.env['SMTP_USER'] = 'secret-sender@example.com';
    await monitor.run();
    const changed = await runWith(A, { title: 'New title', description: 'New description' });
    await monitor.run();

    const files = (await readdir(changed.dir)).sort();
    expect(files).toEqual(['events.jsonl', 'outbox', 'runs-2026-12.jsonl', 'state.json']);
    files.splice(files.indexOf('outbox'), 1);
    const read = (name: string) => readFile(join(changed.dir, name), 'utf8');

    const stateText = await read('state.json');
    const state = JSON.parse(stateText) as State;
    expect(stateText).toContain('\n  "pages": {\n');
    expect(Object.keys(state.pages)).toEqual(ALL.map((path) => site.url(path)).sort());
    expect(state.pages[site.url(A)]?.signals.title).toEqual({ key: 'New title', value: 'New title', display: '"New title"' });
    expect(state.pages[site.url(A)]?.facts['description']).toBe('New description');

    const events = (await read('events.jsonl')).trim().split('\n').map((line) => JSON.parse(line) as EventRecord);
    expect(events.map((event) => [event.type, event.email, event.field])).toEqual([
      ['change', true, 'Title'],
      ['log', false, 'description'],
    ]);
    expect(events[0]).toMatchObject({ url: site.url(A), old: '"Page /routes/a | Fixture"', new: '"New title"', severity: 'warning', time: '2026-12-21T12:20:00.000Z' });

    const runs = (await read('runs-2026-12.jsonl')).trim().split('\n').map((line) => JSON.parse(line) as RunSummary);
    expect(runs).toHaveLength(3);
    expect(runs[0]).toMatchObject({ ok: true, firstRun: true, pages: 5, requests: 9, sitemapComplete: true, alerts: { critical: 0, warning: 0, info: 0 } });
    expect(runs[1]).toMatchObject({ firstRun: false, requests: 10, confirmed: 1, logged: 1, alerts: { critical: 0, warning: 1, info: 0 } });

    for (const name of files) expect(await read(name)).not.toContain('secret-');
  });

  it('does not rewrite the state differently when nothing changed', async () => {
    const first = await monitor.run();
    const before = JSON.parse(await readFile(join(first.dir, 'state.json'), 'utf8')) as State;
    await monitor.run();
    const after = JSON.parse(await readFile(join(first.dir, 'state.json'), 'utf8')) as State;
    expect({ ...after, updatedAt: '' }).toEqual({ ...before, updatedAt: '' });
  });

  it('refuses a damaged state file instead of starting a new baseline', async () => {
    const first = await monitor.run();
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(first.dir, 'state.json'), '{"version":1,"pages":');
    await expect(monitor.run()).rejects.toThrow();
  });

  it('writes month files by run date', async () => {
    const first = await monitor.run();
    expect(first.summary.startedAt.slice(0, 7)).toBe('2026-12');
    expect(await readdir(first.dir)).toContain('runs-2026-12.jsonl');
  });
});
