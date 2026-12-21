import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { httpGet, parseRetryAfter, type HttpOptions } from '../../src/fetch/http.ts';
import { RequestQueue } from '../../src/fetch/queue.ts';
import { fetchUrl } from '../../src/fetch/redirects.ts';
import { FakeClock, FixtureServer, smallestGap } from '../helpers/fixture-server.ts';

let server: FixtureServer;
let other: FixtureServer;
let clock: FakeClock;
let options: HttpOptions;

beforeEach(async () => {
  server = await new FixtureServer().start();
  other = await new FixtureServer().start();
  clock = new FakeClock();
  options = {
    queue: new RequestQueue(1100, clock),
    userAgent: 'SEO-Site-Monitor/1.0 (test)',
    timeoutMs: 2000,
    maxBodyBytes: 10_000,
    clock,
  };
});

afterEach(async () => {
  await server.stop();
  await other.stop();
});

describe('httpGet', () => {
  it('sends GET with the monitor user agent and asks for no caching', async () => {
    server.set('/', { body: 'hello' });
    const result = await httpGet(server.url('/'), options);
    expect(result).toMatchObject({ ok: true, status: 200, body: 'hello', attempts: 1 });
    const seen = server.requests[0]?.headers;
    expect(seen?.['user-agent']).toBe('SEO-Site-Monitor/1.0 (test)');
    expect(seen?.['cache-control']).toBe('no-cache');
    expect(seen?.['pragma']).toBe('no-cache');
  });

  it('keeps every value of a repeated header', async () => {
    server.set('/', { headers: { 'X-Robots-Tag': ['noindex', 'googlebot: nofollow'] } });
    const result = await httpGet(server.url('/'), options);
    expect(result.ok && result.headers['x-robots-tag']).toEqual(['noindex', 'googlebot: nofollow']);
  });

  it('retries a 503 and reports that a retry was needed', async () => {
    server.sequence('/', [{ status: 503 }, { status: 200, body: 'ok' }]);
    const result = await httpGet(server.url('/'), options);
    expect(result).toMatchObject({ ok: true, status: 200, attempts: 2, retryReasons: ['status 503'] });
    expect(server.hits('/')).toBe(2);
  });

  it('retries a dropped connection', async () => {
    server.sequence('/', [{ destroy: true }, { status: 200, body: 'ok' }]);
    const result = await httpGet(server.url('/'), options);
    expect(result).toMatchObject({ ok: true, status: 200, attempts: 2, retryReasons: ['network'] });
  });

  it('retries a 429', async () => {
    server.sequence('/', [{ status: 429 }, { status: 200 }]);
    const result = await httpGet(server.url('/'), options);
    expect(result).toMatchObject({ ok: true, status: 200, attempts: 2 });
  });

  it('gives up after two retries and returns the last answer', async () => {
    server.set('/', { status: 500 });
    const result = await httpGet(server.url('/'), options);
    expect(result).toMatchObject({ ok: true, status: 500, attempts: 3 });
    expect(server.hits('/')).toBe(3);
  });

  it('does not retry a 404', async () => {
    const result = await httpGet(server.url('/missing'), options);
    expect(result).toMatchObject({ ok: true, status: 404, attempts: 1, retryReasons: [] });
    expect(server.hits('/missing')).toBe(1);
  });

  it('reports a timeout', async () => {
    server.set('/', { delayMs: 400, body: 'late' });
    const result = await httpGet(server.url('/'), { ...options, timeoutMs: 100, maxRetries: 0 });
    expect(result).toMatchObject({ ok: false, error: 'timeout' });
  });

  it('stops reading a response over the size limit and does not retry it', async () => {
    server.set('/', { body: 'x'.repeat(20_000) });
    const result = await httpGet(server.url('/'), options);
    expect(result).toMatchObject({ ok: false, error: 'too_large', attempts: 1 });
  });

  it('backs off between retries: 2 s, then 4 s', async () => {
    server.set('/', { status: 500 });
    await httpGet(server.url('/'), options);
    expect(clock.sleeps.filter((ms) => ms >= 2000)).toEqual([2000, 4000]);
  });

  it('respects Retry-After', async () => {
    server.sequence('/', [{ status: 429, headers: { 'Retry-After': '7' } }, { status: 200 }]);
    await httpGet(server.url('/'), options);
    expect(clock.sleeps).toContain(7000);
  });

  it('caps a very long Retry-After at 30 s', async () => {
    server.sequence('/', [{ status: 503, headers: { 'Retry-After': '86400' } }, { status: 200 }]);
    await httpGet(server.url('/'), options);
    expect(Math.max(...clock.sleeps)).toBe(30_000);
  });

  it('keeps the request gap across retries', async () => {
    server.sequence('/', [{ status: 500 }, { destroy: true }, { status: 200 }]);
    await httpGet(server.url('/'), { ...options, backoffMs: 1 });
    expect(options.queue.starts).toHaveLength(3);
    expect(smallestGap(options.queue.starts)).toBeGreaterThanOrEqual(1100);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates', () => {
    expect(parseRetryAfter('12', 0)).toBe(12_000);
    const now = Date.parse('2026-12-21T10:00:00Z');
    expect(parseRetryAfter('Mon, 21 Dec 2026 10:00:20 GMT', now)).toBe(20_000);
    expect(parseRetryAfter('Mon, 21 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter(undefined, now)).toBeNull();
  });
});

describe('fetchUrl (manual redirects)', () => {
  it('returns a direct response with no hops', async () => {
    server.set('/', { body: 'home' });
    const result = await fetchUrl(server.url('/'), options);
    expect(result).toMatchObject({
      hops: [],
      finalUrl: server.url('/'),
      finalStatus: 200,
      outcome: 'response',
      body: 'home',
    });
  });

  it('records each hop with its status and target', async () => {
    server.set('/a', { status: 301, headers: { Location: '/b' } });
    server.set('/b', { status: 302, headers: { Location: server.url('/c') } });
    server.set('/c', { body: 'done' });
    const result = await fetchUrl(server.url('/a'), options);
    expect(result.hops).toEqual([
      { url: server.url('/a'), status: 301, location: server.url('/b') },
      { url: server.url('/b'), status: 302, location: server.url('/c') },
    ]);
    expect(result).toMatchObject({ finalUrl: server.url('/c'), finalStatus: 200, outcome: 'response' });
  });

  it('reports a redirect that ends in a 404', async () => {
    server.set('/a', { status: 301, headers: { Location: '/gone' } });
    const result = await fetchUrl(server.url('/a'), options);
    expect(result).toMatchObject({ finalUrl: server.url('/gone'), finalStatus: 404, outcome: 'response' });
    expect(result.hops).toHaveLength(1);
  });

  it('follows exactly 5 hops', async () => {
    for (let i = 0; i < 5; i++) server.set(`/r${i}`, { status: 302, headers: { Location: `/r${i + 1}` } });
    server.set('/r5', { body: 'end' });
    const result = await fetchUrl(server.url('/r0'), options);
    expect(result).toMatchObject({ finalStatus: 200, outcome: 'response' });
    expect(result.hops).toHaveLength(5);
  });

  it('stops at a 6th redirect', async () => {
    for (let i = 0; i < 6; i++) server.set(`/r${i}`, { status: 302, headers: { Location: `/r${i + 1}` } });
    server.set('/r6', { body: 'end' });
    const result = await fetchUrl(server.url('/r0'), options);
    expect(result).toMatchObject({ finalStatus: null, outcome: 'too_many_redirects' });
    expect(server.hits('/r6')).toBe(0);
  });

  it('detects a redirect loop', async () => {
    server.set('/a', { status: 302, headers: { Location: '/b' } });
    server.set('/b', { status: 302, headers: { Location: '/a' } });
    const result = await fetchUrl(server.url('/a'), options);
    expect(result).toMatchObject({ finalStatus: null, outcome: 'redirect_loop' });
    expect(server.requests).toHaveLength(2);
  });

  it('detects a page that redirects to itself', async () => {
    server.set('/a', { status: 301, headers: { Location: '/a' } });
    const result = await fetchUrl(server.url('/a'), options);
    expect(result.outcome).toBe('redirect_loop');
    expect(server.requests).toHaveLength(1);
  });

  it('does not follow a redirect to another host, and records the target', async () => {
    other.set('/landing', { body: 'elsewhere' });
    server.set('/a', { status: 301, headers: { Location: other.url('/landing') } });
    const result = await fetchUrl(server.url('/a'), options);
    expect(result).toMatchObject({
      finalUrl: other.url('/landing'),
      finalStatus: null,
      outcome: 'external_redirect',
    });
    expect(result.hops).toEqual([{ url: server.url('/a'), status: 301, location: other.url('/landing') }]);
    expect(other.requests).toHaveLength(0);
  });

  it('reports a redirect without a Location header', async () => {
    server.set('/a', { status: 302 });
    const result = await fetchUrl(server.url('/a'), options);
    expect(result).toMatchObject({ finalStatus: 302, outcome: 'bad_redirect' });
  });

  it('reports an unreachable host', async () => {
    const dead = await new FixtureServer().start();
    const url = dead.url('/');
    await dead.stop();
    const result = await fetchUrl(url, { ...options, backoffMs: 1 });
    expect(result).toMatchObject({ finalStatus: null, outcome: 'network', attempts: 3 });
  });

  it('keeps the request gap across hops and retries', async () => {
    server.sequence('/a', [{ status: 503 }, { status: 301, headers: { Location: '/b' } }]);
    server.set('/b', { status: 302, headers: { Location: '/c' } });
    server.set('/c', { body: 'done' });
    const result = await fetchUrl(server.url('/a'), { ...options, backoffMs: 1 });
    expect(result).toMatchObject({ finalStatus: 200, attempts: 4, retryReasons: ['status 503'] });
    expect(options.queue.starts).toHaveLength(4);
    expect(smallestGap(options.queue.starts)).toBeGreaterThanOrEqual(1100);
  });
});

describe('request gap in real time', () => {
  it('no two requests start less than 1 second apart', async () => {
    server.set('/a', { status: 301, headers: { Location: '/b' } });
    server.sequence('/b', [{ status: 500 }, { body: 'ok' }]);
    server.set('/c', { body: 'ok' });
    const queue = new RequestQueue(1000);
    const real: HttpOptions = { ...options, queue, clock: undefined, backoffMs: 1 };
    // Started together on purpose: the queue must still run them one after another.
    await Promise.all([fetchUrl(server.url('/a'), real), fetchUrl(server.url('/c'), real)]);
    expect(server.requests).toHaveLength(4);
    expect(smallestGap(queue.starts)).toBeGreaterThanOrEqual(1000);
    // Arrival times on the server side, with a little room for local network timing.
    expect(smallestGap(server.requests.map((request) => request.time))).toBeGreaterThanOrEqual(990);
  });
});
