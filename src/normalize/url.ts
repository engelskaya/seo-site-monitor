/**
 * Absolute http(s) URL without the fragment, or null. Scheme and host are lower-cased
 * and default ports dropped by the URL parser; path case, trailing slash and query
 * string are kept exactly, because they are significant.
 */
export function absoluteUrl(value: string, base?: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

export function sameHost(url: string, origin: string): boolean {
  try {
    return new URL(url).host === new URL(origin).host;
  } catch {
    return false;
  }
}

/** Path, query included, for compact display. */
export function displayPath(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname + parsed.search;
}
