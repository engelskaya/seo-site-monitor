import { request } from 'undici';

/**
 * Pings the optional healthcheck URL: the URL itself on success, `<url>/fail` on failure
 * (the healthchecks.io convention). Never throws and never prints the URL, which is a secret.
 * Returns a short outcome for the log.
 */
export async function pingHeartbeat(url: string | null, outcome: 'success' | 'fail', userAgent: string): Promise<string> {
  if (url === null) return 'not configured';
  const target = outcome === 'success' ? url : `${url.replace(/\/+$/, '')}/fail`;
  try {
    const response = await request(target, {
      method: 'GET',
      headers: { 'user-agent': userAgent },
      signal: AbortSignal.timeout(10_000),
    });
    await response.body.dump();
    return `${outcome} ping answered ${response.statusCode}`;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return `${outcome} ping failed (${typeof code === 'string' ? code : error instanceof Error ? error.name : 'error'})`;
  }
}
