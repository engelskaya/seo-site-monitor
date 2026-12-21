import type { FetchResult, Headers, Hop } from '../types.ts';
import { httpGet, type HttpOptions } from './http.ts';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const MAX_HOPS = 5;

function resolveLocation(location: string | undefined, base: string): URL | null {
  if (location === undefined || location.trim() === '') return null;
  try {
    const target = new URL(location.trim(), base);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
    target.hash = '';
    return target;
  } catch {
    return null;
  }
}

/**
 * GET a URL and follow redirects by hand, at most MAX_HOPS, staying on the starting host.
 * Every hop goes through the global queue. Never throws.
 */
export async function fetchUrl(url: string, options: HttpOptions): Promise<FetchResult> {
  const startHost = new URL(url).host;
  const hops: Hop[] = [];
  const seen = new Set<string>([url]);
  const retryReasons: string[] = [];
  let attempts = 0;
  let current = url;

  const finish = (
    part: Pick<FetchResult, 'finalUrl' | 'finalStatus' | 'outcome' | 'message'> & {
      headers?: Headers;
      body?: string;
    },
  ): FetchResult => ({
    requestedUrl: url,
    hops,
    headers: {},
    body: '',
    attempts,
    retryReasons,
    ...part,
  });

  for (;;) {
    const result = await httpGet(current, options);
    attempts += result.attempts;
    retryReasons.push(...result.retryReasons);

    if (!result.ok) {
      return finish({
        finalUrl: current,
        finalStatus: null,
        outcome: result.error,
        message: result.message,
      });
    }
    if (!REDIRECT_STATUSES.has(result.status)) {
      return finish({
        finalUrl: current,
        finalStatus: result.status,
        outcome: 'response',
        message: null,
        headers: result.headers,
        body: result.body,
      });
    }

    const target = resolveLocation(result.headers['location']?.[0], current);
    if (target === null) {
      return finish({
        finalUrl: current,
        finalStatus: result.status,
        outcome: 'bad_redirect',
        message: `status ${result.status} without a usable Location header`,
      });
    }
    hops.push({ url: current, status: result.status, location: target.href });

    if (target.host !== startHost) {
      return finish({
        finalUrl: target.href,
        finalStatus: null,
        outcome: 'external_redirect',
        message: `redirect to another host (${target.host}) was not followed`,
      });
    }
    if (seen.has(target.href)) {
      return finish({
        finalUrl: target.href,
        finalStatus: null,
        outcome: 'redirect_loop',
        message: `redirect loop at ${target.href}`,
      });
    }
    if (hops.length > MAX_HOPS) {
      return finish({
        finalUrl: target.href,
        finalStatus: null,
        outcome: 'too_many_redirects',
        message: `more than ${MAX_HOPS} redirects`,
      });
    }
    seen.add(target.href);
    current = target.href;
  }
}
