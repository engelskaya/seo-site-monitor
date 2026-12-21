import { request } from 'undici';
import type { Headers, HttpResult, TransportError } from '../types.ts';
import { realClock, type Clock, type RequestQueue } from './queue.ts';

export interface HttpOptions {
  queue: RequestQueue;
  userAgent: string;
  timeoutMs: number;
  maxBodyBytes: number;
  /** Retries after the first attempt. */
  maxRetries?: number;
  /** Wait before retry n (1-based): backoffMs * 2^(n-1). */
  backoffMs?: number;
  /** Upper limit for a server-provided Retry-After. */
  maxRetryAfterMs?: number;
  clock?: Clock;
}

type Attempt =
  | { ok: true; status: number; headers: Headers; body: string }
  | { ok: false; error: TransportError; message: string };

class BodyTooLarge extends Error {}

function normaliseHeaders(raw: Record<string, string | string[] | undefined>): Headers {
  const out: Headers = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out[name.toLowerCase()] = Array.isArray(value) ? value : [value];
  }
  return out;
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: unknown }).code;
  const cause = (error as { cause?: unknown }).cause;
  const causeCode = (cause as { code?: unknown } | undefined)?.code;
  return [error.name, typeof code === 'string' ? code : typeof causeCode === 'string' ? causeCode : '', error.message]
    .filter((part) => part !== '')
    .join(': ');
}

function isTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return (
    error.name === 'TimeoutError' ||
    error.name === 'AbortError' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  );
}

/** One GET, no redirects, no retries. Never throws. */
async function getOnce(url: string, options: HttpOptions): Promise<Attempt> {
  try {
    const response = await request(url, {
      method: 'GET',
      headers: {
        'user-agent': options.userAgent,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
      },
      headersTimeout: options.timeoutMs,
      bodyTimeout: options.timeoutMs,
      // One limit for the whole request, however slowly the bytes arrive.
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const declared = Number(response.headers['content-length']);
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      if (Number.isFinite(declared) && declared > options.maxBodyBytes) throw new BodyTooLarge();
      for await (const chunk of response.body) {
        const buffer = chunk as Buffer;
        size += buffer.length;
        if (size > options.maxBodyBytes) throw new BodyTooLarge();
        chunks.push(buffer);
      }
    } catch (error) {
      response.body.destroy();
      if (error instanceof BodyTooLarge) {
        return {
          ok: false,
          error: 'too_large',
          message: `response larger than ${options.maxBodyBytes} bytes`,
        };
      }
      throw error;
    }
    return {
      ok: true,
      status: response.statusCode,
      headers: normaliseHeaders(response.headers),
      body: Buffer.concat(chunks).toString('utf8'),
    };
  } catch (error) {
    return { ok: false, error: isTimeout(error) ? 'timeout' : 'network', message: describe(error) };
  }
}

/** Retry-After as milliseconds, from seconds or an HTTP date. Null when absent or unreadable. */
export function parseRetryAfter(value: string | undefined, nowMs: number): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - nowMs);
}

function retryReason(attempt: Attempt): string | null {
  if (!attempt.ok) return attempt.error === 'too_large' ? null : attempt.error;
  if (attempt.status === 429 || attempt.status >= 500) return `status ${attempt.status}`;
  return null;
}

/**
 * GET one URL through the global queue. Network errors, timeouts, 429 and 5xx are
 * retried with backoff; every retry is a new queue entry, so the request gap holds.
 */
export async function httpGet(url: string, options: HttpOptions): Promise<HttpResult> {
  const maxRetries = options.maxRetries ?? 2;
  const backoffMs = options.backoffMs ?? 2000;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 30_000;
  const clock = options.clock ?? realClock;
  const retryReasons: string[] = [];

  for (let attempts = 1; ; attempts++) {
    const attempt = await options.queue.run(() => getOnce(url, options));
    const reason = retryReason(attempt);
    if (reason === null || attempts > maxRetries) {
      return attempt.ok
        ? { ...attempt, url, attempts, retryReasons }
        : { ...attempt, url, attempts, retryReasons };
    }
    retryReasons.push(reason);
    const backoff = backoffMs * 2 ** (attempts - 1);
    const retryAfter = attempt.ok
      ? parseRetryAfter(attempt.headers['retry-after']?.[0], Date.now())
      : null;
    await clock.sleep(Math.max(backoff, Math.min(retryAfter ?? 0, maxRetryAfterMs)));
  }
}
