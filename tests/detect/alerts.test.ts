import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EventRecord, Severity } from '../../src/state/types.ts';
import { DEFAULT_JSON_LD, monitorFor, Site, type Monitor, type PageSpec } from '../helpers/site.ts';

let site: Site;
let monitor: Monitor;
const A = '/routes/a';

beforeEach(async () => {
  site = await new Site().start();
  monitor = await monitorFor(site);
});

afterEach(() => site.stop());

/** First run on a healthy site: a baseline and nothing to report. */
async function baseline(): Promise<void> {
  const result = await monitor.run();
  expect(result.alerts).toEqual([]);
}

async function alertsAfter(change: () => void): Promise<EventRecord[]> {
  change();
  return (await monitor.run()).alerts;
}

interface Expected {
  severity: Severity;
  field: string;
  /** Text the summary must contain. */
  summary: string;
  /** Text the old and new values must contain. */
  old?: string;
  new?: string;
}

function expectOne(alerts: EventRecord[], expected: Expected, url = site.url(A)): EventRecord {
  expect(alerts.map((alert) => `${alert.severity}: ${alert.summary}`)).toHaveLength(1);
  const alert = alerts[0] as EventRecord;
  expect(alert).toMatchObject({ type: 'change', severity: expected.severity, field: expected.field, url, email: true });
  expect(alert.summary).toContain(expected.summary);
  if (expected.old !== undefined) expect(alert.old).toContain(expected.old);
  if (expected.new !== undefined) expect(alert.new).toContain(expected.new);
  expect(alert.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  return alert;
}

/** A problem on /routes/a: exactly one alert, no repeat while it lasts, exactly one alert when fixed. */
function problemCase(
  name: string,
  broken: PageSpec,
  expected: Expected,
  fixed: Expected,
  setup: PageSpec = {},
): void {
  describe(name, () => {
    it('sends exactly one alert, does not repeat it, and sends one alert when it is fixed', async () => {
      site.set(A, setup);
      // A setup that is itself a problem is listed by the first-run audit; only changes are tested here.
      if (Object.keys(setup).length === 0) await baseline();
      else await monitor.run();

      expectOne(await alertsAfter(() => site.set(A, broken)), expected);
      expect(monitor.lastClock.sleeps).toContain(60_000);

      expect((await monitor.run()).alerts).toEqual([]);
      expect((await monitor.run()).alerts).toEqual([]);

      expectOne(await alertsAfter(() => site.set(A, setup)), fixed);
      expect((await monitor.run()).alerts).toEqual([]);
    });
  });
}

const recovered: Expected = { severity: 'info', field: 'HTTP status', summary: 'is available again (200)', new: '200' };

describe('must send exactly one correct alert', () => {
  problemCase('200 to 404', { status: 404 }, { severity: 'critical', field: 'HTTP status', summary: '/routes/a returns 404', old: '200', new: '404' }, recovered);

  problemCase('200 to 500', { status: 500 }, { severity: 'critical', field: 'HTTP status', summary: '/routes/a returns 500', old: '200', new: '500' }, recovered);

  problemCase('200 to redirect', { status: 301, location: '/routes/b' }, { severity: 'warning', field: 'HTTP status', summary: '/routes/a redirects to /routes/b', old: '200', new: '301 → /routes/b (200)' }, recovered);

  problemCase(
    'changed redirect target',
    { status: 301, location: '/about' },
    { severity: 'warning', field: 'HTTP status', summary: 'redirects to /about', old: '301 → /routes/b (200)', new: '301 → /about (200)' },
    { severity: 'warning', field: 'HTTP status', summary: 'redirects to /routes/b', old: '/about', new: '/routes/b' },
    { status: 301, location: '/routes/b' },
  );

  problemCase('redirect ending in 404', { status: 302, location: '/gone' }, { severity: 'critical', field: 'HTTP status', summary: 'redirects to /gone, which returns 404', new: '302 → /gone (404)' }, recovered);

  problemCase('redirect to a working page starts ending in 404', { status: 301, location: '/gone' }, { severity: 'critical', field: 'HTTP status', summary: 'which returns 404' }, { severity: 'warning', field: 'HTTP status', summary: 'redirects to /routes/b' }, { status: 301, location: '/routes/b' });

  problemCase('redirect status changes from 301 to 302', { status: 302, location: '/routes/b' }, { severity: 'warning', field: 'HTTP status', summary: 'redirects to /routes/b', old: '301', new: '302' }, { severity: 'warning', field: 'HTTP status', summary: 'redirects to /routes/b', new: '301' }, { status: 301, location: '/routes/b' });

  problemCase('page becomes unreachable', { raw: { destroy: true } }, { severity: 'critical', field: 'HTTP status', summary: '/routes/a is unreachable', new: 'unreachable' }, recovered);

  problemCase('noindex in the meta tag', { robots: 'noindex, follow' }, { severity: 'critical', field: 'Robots (meta tag)', summary: '/routes/a is now noindex (meta tag)', old: 'index, follow', new: 'noindex' }, { severity: 'info', field: 'Robots (meta tag)', summary: 'is no longer noindex', old: 'noindex', new: 'index, follow' });

  problemCase('noindex only in the header', { xRobots: ['noindex'] }, { severity: 'critical', field: 'Robots (X-Robots-Tag header)', summary: '/routes/a is now noindex (X-Robots-Tag header)', old: 'index, follow', new: 'noindex' }, { severity: 'info', field: 'Robots (X-Robots-Tag header)', summary: 'is no longer noindex' });

  problemCase('noindex for Googlebot only, in the header', { xRobots: ['googlebot: noindex'] }, { severity: 'critical', field: 'Robots (X-Robots-Tag header)', summary: 'is now noindex for googlebot', new: 'googlebot: noindex' }, { severity: 'info', field: 'Robots (X-Robots-Tag header)', summary: 'is no longer noindex for googlebot' });

  problemCase('nofollow', { robots: 'index, nofollow' }, { severity: 'warning', field: 'Robots (meta tag)', summary: '/routes/a is now nofollow (meta tag)', new: 'nofollow' }, { severity: 'info', field: 'Robots (meta tag)', summary: 'is no longer nofollow' });

  problemCase('noindex and nofollow together are one alert', { robots: 'noindex, nofollow' }, { severity: 'critical', field: 'Robots (meta tag)', summary: 'is now noindex, nofollow', new: 'noindex, nofollow' }, { severity: 'info', field: 'Robots (meta tag)', summary: 'is no longer noindex, nofollow' });

  problemCase('canonical changed', { canonical: ['/routes/b'] }, { severity: 'critical', field: 'Canonical URL', summary: 'canonical points to another URL', old: '/routes/a', new: '/routes/b' }, { severity: 'info', field: 'Canonical URL', summary: 'points to the page itself again' });

  problemCase('canonical gets a trailing slash', { canonical: ['/routes/a/'] }, { severity: 'critical', field: 'Canonical URL', summary: 'canonical points to another URL', new: '/routes/a/' }, { severity: 'info', field: 'Canonical URL', summary: 'itself again' });

  problemCase('canonical removed', { canonical: [] }, { severity: 'warning', field: 'Canonical URL', summary: '/routes/a has no canonical URL', new: '(no canonical)' }, { severity: 'info', field: 'Canonical URL', summary: 'itself again' });

  problemCase('canonical duplicated with another target', { canonical: ['/routes/a', '/routes/b'] }, { severity: 'warning', field: 'Canonical URL', summary: 'has conflicting canonical URLs', new: '(conflicting)' }, { severity: 'info', field: 'Canonical URL', summary: 'itself again' });

  problemCase('canonical in the Link header conflicts with the tag', { linkHeader: '</routes/b>; rel="canonical"' }, { severity: 'warning', field: 'Canonical URL', summary: 'has conflicting canonical URLs' }, { severity: 'info', field: 'Canonical URL', summary: 'itself again' });

  problemCase('title changed', { title: 'A different title | Fixture' }, { severity: 'warning', field: 'Title', summary: '/routes/a title changed', old: 'Page /routes/a | Fixture', new: 'A different title | Fixture' }, { severity: 'warning', field: 'Title', summary: 'title changed', new: 'Page /routes/a | Fixture' });

  problemCase('title removed', { title: null }, { severity: 'warning', field: 'Title', summary: '/routes/a has no title', new: '(no title)' }, { severity: 'info', field: 'Title', summary: 'has a title again' });

  problemCase('H1 removed', { h1: [] }, { severity: 'warning', field: 'H1', summary: '/routes/a has no H1', old: 'Heading of /routes/a', new: '(no H1)' }, { severity: 'info', field: 'H1', summary: 'H1 problem fixed' });

  problemCase('H1 emptied', { h1: ['  '] }, { severity: 'warning', field: 'H1', summary: 'has an empty H1' }, { severity: 'info', field: 'H1', summary: 'H1 problem fixed' });

  problemCase('second H1', { h1: ['Heading of /routes/a', 'Another heading'] }, { severity: 'warning', field: 'H1', summary: '/routes/a has 2 H1 elements', new: 'Another heading' }, { severity: 'info', field: 'H1', summary: 'H1 problem fixed' });

  problemCase('content collapse with status 200', { words: 30 }, { severity: 'critical', field: 'Content size', summary: '/routes/a content collapsed', new: 'healthy baseline: ' }, { severity: 'info', field: 'Content size', summary: 'content size recovered' });

  problemCase('broken JSON-LD', { jsonLd: ['{"@type":"FAQPage",', DEFAULT_JSON_LD[1] ?? ''] }, { severity: 'warning', field: 'JSON-LD', summary: '/routes/a has invalid JSON-LD', new: '1 block invalid' }, { severity: 'info', field: 'JSON-LD', summary: 'JSON-LD problem fixed' });

  problemCase('missing JSON-LD type', { jsonLd: [DEFAULT_JSON_LD[1] ?? ''] }, { severity: 'warning', field: 'JSON-LD', summary: 'JSON-LD type disappeared: FAQPage, Question', new: 'missing: FAQPage, Question' }, { severity: 'info', field: 'JSON-LD', summary: 'JSON-LD problem fixed' });

  problemCase('all JSON-LD removed', { jsonLd: [] }, { severity: 'warning', field: 'JSON-LD', summary: 'JSON-LD type disappeared: BreadcrumbList, FAQPage, Question' }, { severity: 'info', field: 'JSON-LD', summary: 'JSON-LD problem fixed' });

  it('URL added to the sitemap, then removed', async () => {
    await baseline();
    site.set('/routes/new', {});
    const added = await alertsAfter(() => site.sitemaps['/sitemap-routes.xml']?.push('/routes/new'));
    expectOne(added, { severity: 'info', field: 'Sitemap', summary: '/routes/new was added to the sitemap', old: 'not listed', new: 'listed in /sitemap-routes.xml' }, site.url('/routes/new'));
    expect((await monitor.run()).alerts).toEqual([]);

    const removed = await alertsAfter(() => site.sitemaps['/sitemap-routes.xml']?.pop());
    expectOne(removed, { severity: 'warning', field: 'Sitemap', summary: '/routes/new was removed from the sitemap', old: 'listed', new: 'not listed' }, site.url('/routes/new'));
    // Still checked after removal, and not reported again.
    const next = await monitor.run();
    expect(next.alerts).toEqual([]);
    expect(next.snapshot.pages.map((page) => page.url)).toContain(site.url('/routes/new'));
  });

  it('broken child sitemap: one sitemap alert, no "removed" alerts, one alert when fixed', async () => {
    await baseline();
    const broken = await alertsAfter(() => (site.sitemapOverride['/sitemap-routes.xml'] = { headers: { 'content-type': 'application/xml' }, body: '<urlset><url><loc>' }));
    expectOne(broken, { severity: 'critical', field: 'Sitemap file', summary: 'Sitemap file failed: /sitemap-routes.xml', old: 'all sitemap files readable', new: '/sitemap-routes.xml failed' }, site.url('/sitemap.xml'));
    expect((await monitor.run()).alerts).toEqual([]);

    const fixed = await alertsAfter(() => delete site.sitemapOverride['/sitemap-routes.xml']);
    expectOne(fixed, { severity: 'info', field: 'Sitemap file', summary: 'All sitemap files can be read again' }, site.url('/sitemap.xml'));
    expect((await monitor.run()).alerts).toEqual([]);
  });

  it('child sitemap returning 500 is a sitemap alert, not page removals', async () => {
    await baseline();
    const alerts = await alertsAfter(() => (site.sitemapOverride['/sitemap-pages.xml'] = { status: 500 }));
    expectOne(alerts, { severity: 'critical', field: 'Sitemap file', summary: '/sitemap-pages.xml', new: 'status 500' }, site.url('/sitemap.xml'));
  });

  it('page losing all internal links, then getting them back', async () => {
    await baseline();
    const others = ['/', '/about', '/guides/g', '/routes/b'];
    const withoutA = { links: others };
    const lost = await alertsAfter(() => [...others, A].forEach((path) => site.set(path, withoutA)));
    expectOne(lost, { severity: 'warning', field: 'Internal links', summary: '/routes/a has no internal links', old: '4 linking pages', new: '0 linking pages' });
    expect((await monitor.run()).alerts).toEqual([]);

    const back = await alertsAfter(() => site.set('/about', {}));
    expectOne(back, { severity: 'info', field: 'Internal links', summary: '/routes/a has internal links again', new: '1 linking page' });
  });
});

describe('must send nothing', () => {
  async function quiet(change: () => void): Promise<void> {
    await baseline();
    const result = await (change(), monitor.run());
    expect(result.alerts).toEqual([]);
    // No confirmation wait either: nothing looked like a change.
    expect(monitor.lastClock.sleeps).not.toContain(60_000);
    expect((await monitor.run()).alerts).toEqual([]);
  }

  it('200 fetches with random prices, seats, card order and nonces', async () => {
    await baseline();
    for (let i = 0; i < 5; i++) {
      const result = await monitor.run();
      expect(result.events).toEqual([]);
      expect(monitor.lastClock.sleeps).not.toContain(60_000);
    }
  });

  it('reordered or uppercase robots directives', async () => {
    site.set(A, { robots: 'noindex, nofollow' });
    await monitor.run();
    for (const robots of ['NOFOLLOW, NOINDEX', 'nofollow,noindex', '  NoIndex ,  NoFollow ', 'none', 'NONE', 'noindex, nofollow, noindex']) {
      const result = await (site.set(A, { robots }), monitor.run());
      expect(result.alerts, robots).toEqual([]);
    }
  });

  it('"index, follow" tag removed', () => quiet(() => site.set(A, { robots: null })));
  it('"index, follow" replaced by "all" or by an empty tag', async () => {
    await quiet(() => site.set(A, { robots: 'all' }));
    expect((await (site.set(A, { robots: '' }), monitor.run())).alerts).toEqual([]);
    expect((await (site.set(A, { robots: 'FOLLOW,INDEX' }), monitor.run())).alerts).toEqual([]);
  });

  it('header that only says "all"', () => quiet(() => site.set(A, { xRobots: ['all'] })));

  it('relative canonical with the same target', () => quiet(() => site.set(A, { canonical: ['/routes/a'] })));
  it('canonical with an upper-case host', () =>
    quiet(() => site.set(A, { canonical: [site.url(A).replace('http://', 'HTTP://')] })));
  it('the same canonical twice', () => quiet(() => site.set(A, { canonical: ['/routes/a', site.url(A)] })));
  it('the same canonical in the tag and in the Link header', () =>
    quiet(() => site.set(A, { linkHeader: '</routes/a>; rel="canonical"' })));

  it('title entity or whitespace changes', async () => {
    site.set(A, { title: 'Ferries, Buses &amp; Transfers | Fixture' });
    await baseline();
    for (const title of ['Ferries, Buses &#38; Transfers | Fixture', '\n  Ferries,   Buses &#x26; Transfers\t| Fixture\n', 'Ferries, Buses &amp;&nbsp;Transfers | Fixture']) {
      expect((await (site.set(A, { title }), monitor.run())).alerts, title).toEqual([]);
    }
  });

  it('lastmod change', async () => {
    await baseline();
    site.lastmod['/'] = '2026-12-22';
    site.lastmod[A] = '2026-12-22';
    const result = await monitor.run();
    expect(result.alerts).toEqual([]);
    expect(result.events.map((event) => [event.type, event.field, event.old, event.new])).toEqual([
      ['log', 'lastmod', '2026-12-01', '2026-12-22'],
      ['log', 'lastmod', '(none)', '2026-12-22'],
    ]);
  });

  it('sitemap order change', () => quiet(() => site.sitemaps['/sitemap-pages.xml']?.reverse()));

  it('reworded description', async () => {
    await baseline();
    const result = await (site.set(A, { description: 'A reworded description' }), monitor.run());
    expect(result.alerts).toEqual([]);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ type: 'log', email: false, field: 'description', old: 'About /routes/a', new: 'A reworded description' });
  });

  it('H1 wording change with the default setting', async () => {
    await baseline();
    const result = await (site.set(A, { h1: ['A reworded heading'] }), monitor.run());
    expect(result.alerts).toEqual([]);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ type: 'log', email: false, field: 'H1', old: '"Heading of /routes/a"', new: '"A reworded heading"' });
    expect((await monitor.run()).events).toEqual([]);
  });

  it('one failed request that recovers on retry', async () => {
    await baseline();
    for (const failure of [{ status: 503 }, { status: 429 }, { raw: { destroy: true } }] as PageSpec[]) {
      site.set(A, (hit) => (hit === 1 ? failure : {}));
      const result = await monitor.run();
      expect(result.alerts).toEqual([]);
      expect(result.snapshot.pages.find((page) => page.url === site.url(A))?.fetch.attempts).toBe(2);
      expect(monitor.lastClock.sleeps).not.toContain(60_000);
    }
  });

  it('smaller content changes and growth', async () => {
    await baseline();
    for (const words of [100, 70, 150, 300, 200]) {
      expect((await (site.set(A, { words }), monitor.run())).alerts, String(words)).toEqual([]);
    }
  });

  it('text changes inside JSON-LD and new types', async () => {
    await baseline();
    const changed = [
      '{"@context":"https://schema.org","@type":"FAQPage","mainEntity":[{"@type":"Question","name":"How far is it?"}]}',
      '{\n "@type": "BreadcrumbList", "name": "Trail" }',
      '{"@type":"Product","name":"New"}',
    ];
    const result = await (site.set(A, { jsonLd: changed }), monitor.run());
    expect(result.alerts).toEqual([]);
    expect(result.events.map((event) => event.type)).toEqual(['log']);
  });

  it('other internal link count changes', async () => {
    await baseline();
    const result = await (site.set('/about', { links: ['/'] }), monitor.run());
    expect(result.alerts).toEqual([]);
    expect(result.events.every((event) => event.type === 'log')).toBe(true);
    // /about no longer links to three pages; its own text also got shorter.
    expect(result.events.map((event) => event.field).sort()).toEqual([
      'Content size', 'Internal links', 'Internal links', 'Internal links',
    ]);
  });

  it('robots.txt change', async () => {
    await baseline();
    site.override('/robots.txt', { body: 'User-agent: *\nAllow: /\n' });
    const result = await monitor.run();
    expect(result.alerts).toEqual([]);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ type: 'log', field: 'robots.txt' });
  });
});
