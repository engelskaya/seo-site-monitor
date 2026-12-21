import { createHash } from 'node:crypto';
import type { Config } from '../config.ts';
import { canonicalTargets } from '../extract/canonical.ts';
import { formatRobotsRules } from '../extract/robots.ts';
import { displayPath, sameHost } from '../normalize/url.ts';
import type { PageSnapshot, RobotsRules, Snapshot } from '../types.ts';
import type { ScopeState, Signal, SignalName, State } from '../state/types.ts';
import { robotsAtoms } from './robots-rules.ts';

export interface Observation {
  signals: Partial<Record<SignalName, Signal>>;
  facts: Record<string, string>;
}

/** Key of the site-level observation in the result of `observe`. */
export const SITE = '';

function short(url: string, pageUrl: string): string {
  return sameHost(url, pageUrl) ? displayPath(url) : url;
}

/**
 * Status keys start with a class: `ok` (direct 200 HTML), `redirect` (ends on a working
 * page, or leaves the host), `odd` (reachable but unusual) or `error`.
 */
export function statusSignal(page: PageSnapshot): Signal {
  const { hops, finalUrl, finalStatus, outcome } = page.fetch;
  const make = (kind: string, signature: string, display: string, phrase: string): Signal => ({
    key: `${kind}:${signature}`,
    value: `${kind}:${signature}`,
    display,
    phrase,
  });
  const chain = hops.map((hop) => `${hop.status}>${hop.location}`).join('|');
  const arrows = hops.map((hop) => `${hop.status} → ${short(hop.location, page.url)}`).join(', ');
  const target = short(finalUrl, page.url);

  if (outcome === 'timeout' || outcome === 'network') {
    return hops.length === 0
      ? make('error', 'unreachable', 'unreachable', 'is unreachable')
      : make('error', `${chain}|unreachable`, `${arrows} (unreachable)`, `redirects to ${target}, which is unreachable`);
  }
  if (outcome === 'too_large') {
    return make('error', `${chain}|too_large`, 'response too large to read', 'sends a response too large to read');
  }
  if (outcome === 'redirect_loop') {
    return make('error', `${chain}|loop`, `${arrows} (redirect loop)`, 'is in a redirect loop');
  }
  if (outcome === 'too_many_redirects') {
    return make('error', `${chain}|too_many`, `${arrows} (too many redirects)`, 'redirects more than 5 times');
  }
  if (outcome === 'bad_redirect') {
    return make('error', `${chain}|bad:${finalStatus}`, `${finalStatus} without a redirect target`, `returns ${finalStatus} without a redirect target`);
  }
  if (outcome === 'external_redirect') {
    return make('redirect', `${chain}|external`, `${arrows} (another host, not followed)`, `redirects to another host: ${finalUrl}`);
  }
  const status = finalStatus ?? 0;
  if (hops.length > 0) {
    return status >= 400
      ? make('error', `${chain}|${status}`, `${arrows} (${status})`, `redirects to ${target}, which returns ${status}`)
      : make('redirect', `${chain}|${status}`, `${arrows} (${status})`, `redirects to ${target}`);
  }
  if (status === 200) {
    return page.fields === null
      ? make('odd', '200-not-html', '200 (not HTML)', 'no longer returns HTML')
      : make('ok', '200', '200', 'is available again (200)');
  }
  return status >= 400
    ? make('error', String(status), String(status), `returns ${status}`)
    : make('odd', String(status), String(status), `returns ${status}`);
}

/**
 * What a status is compared on. A direct 5xx answer and "unreachable" are one class,
 * because a failing server often gives a different one of them on every request.
 * A redirect that ends in one of them is one class per redirect path. Every other
 * status is its own class.
 */
export function statusClass(key: string): string {
  if (!key.startsWith('error:')) return key;
  const signature = key.slice('error:'.length);
  const cut = signature.lastIndexOf('|');
  const last = signature.slice(cut + 1);
  if (last !== 'unreachable' && !/^5\d\d$/.test(last)) return key;
  return `error:server:${cut === -1 ? '' : signature.slice(0, cut)}`;
}

export function isErrorStatus(key: string): boolean {
  return key.startsWith('error:');
}

function robotsSignal(rules: RobotsRules): Signal {
  const atoms = robotsAtoms(rules);
  return {
    key: JSON.stringify(atoms.email),
    value: JSON.stringify(atoms.all),
    display: formatRobotsRules(rules),
  };
}

export type H1State = 'ok' | 'missing' | 'empty' | 'multiple';

export function h1State(texts: string[]): H1State {
  if (texts.length === 0) return 'missing';
  if (texts.length > 1) return 'multiple';
  return texts[0] === '' ? 'empty' : 'ok';
}

/**
 * The key an H1 value is compared on. It is worked out from the stored value on every
 * run, so switching H1_TEXT_CHANGE never looks like a change of the page.
 */
export function h1Key(value: string, config: Config): string {
  if (config.h1TextChange === 'email') return value;
  return h1State(JSON.parse(value) as string[]);
}

function h1Signal(texts: string[], config: Config): Signal {
  const value = JSON.stringify(texts);
  const state = h1State(texts);
  const display =
    state === 'missing' ? '(no H1)' : state === 'empty' ? '(empty H1)' : texts.map((text) => `"${text}"`).join(' | ');
  return { key: h1Key(value, config), value, display };
}

export interface JsonLdKey {
  invalid: boolean;
  missing: string[];
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/**
 * Turns one fetched page into signals. A page that is not a direct 200 gives only
 * `status` and `sitemap`: its SEO signals keep their last good values in the state.
 */
export function observePage(
  page: PageSnapshot,
  state: State,
  snapshot: Snapshot,
  config: Config,
): Observation {
  const previous: ScopeState | undefined = state.pages[page.url];
  const signals: Observation['signals'] = { status: statusSignal(page) };
  const facts: Record<string, string> = {};

  if (page.inSitemap) {
    const files = page.sitemapFiles.map((file) => displayPath(file)).sort();
    signals.sitemap = { key: 'listed', value: `listed:${files.join(',')}`, display: `listed in ${files.join(', ')}` };
    facts['lastmod'] = page.lastmod ?? '(none)';
  } else if (snapshot.sitemap.complete) {
    signals.sitemap = { key: 'not listed', value: 'not listed', display: 'not listed' };
  } else if (previous?.signals.sitemap !== undefined) {
    // A sitemap file failed, so "not found in the sitemap" proves nothing.
    signals.sitemap = previous.signals.sitemap;
  }

  const fields = page.fields;
  if (fields === null) return { signals, facts };

  signals.robotsMeta = robotsSignal(fields.robots.meta);
  signals.robotsHeader = robotsSignal(fields.robots.header);

  const targets = canonicalTargets(fields.canonical);
  const tagCount = fields.canonical.html.length + fields.canonical.header.length;
  signals.canonical = {
    key: JSON.stringify(targets),
    value: JSON.stringify({ targets, tags: tagCount, inHeader: fields.canonical.header.length }),
    display:
      targets.length === 0
        ? tagCount === 0
          ? '(no canonical)'
          : '(empty canonical)'
        : targets.join(' | ') + (targets.length > 1 ? ' (conflicting)' : ''),
  };

  signals.title = {
    key: fields.title ?? '',
    value: fields.title ?? '',
    display: fields.title === null ? '(no title)' : `"${fields.title}"`,
  };

  signals.h1 = h1Signal(fields.h1, config);

  const baseline = previous?.contentBaseline;
  const dropped = baseline !== undefined && fields.wordCount < baseline * config.contentDropRatio;
  signals.content = {
    key: dropped ? 'drop' : 'ok',
    value: String(fields.wordCount),
    display: dropped ? `${fields.wordCount} words (healthy baseline: ${baseline})` : `${fields.wordCount} words`,
  };

  const invalid = fields.jsonLd.invalidCount > 0;
  const previousKey =
    previous?.signals.jsonLd === undefined ? null : (JSON.parse(previous.signals.jsonLd.key) as JsonLdKey);
  // While a block is broken its types cannot be read, so the list of missing types is kept as it was.
  const missing = invalid
    ? (previousKey?.missing ?? [])
    : (previous?.jsonLdKnown ?? []).filter((type) => !fields.jsonLd.types.includes(type)).sort();
  const jsonLdKey: JsonLdKey = { invalid, missing };
  signals.jsonLd = {
    key: JSON.stringify(jsonLdKey),
    value: JSON.stringify({ invalid: fields.jsonLd.invalidCount, types: fields.jsonLd.types }),
    display:
      (fields.jsonLd.types.length === 0 ? '(no types)' : fields.jsonLd.types.join(', ')) +
      (invalid ? ` (${fields.jsonLd.invalidCount} block${fields.jsonLd.invalidCount > 1 ? 's' : ''} invalid)` : '') +
      (missing.length > 0 ? ` (missing: ${missing.join(', ')})` : ''),
  };

  // Links are counted from the pages that could be read. A count of zero proves nothing
  // while a page that linked here (or was never read) is unreadable, so it is not evaluated then.
  const known = previous?.signals.inlinks;
  const mayStillLink = snapshot.unreadPages.some((other) => {
    const linksOut = state.pages[other]?.linksOut;
    return other !== page.url && (linksOut === undefined || linksOut.includes(page.url));
  });
  const incomplete = page.inlinks === 0 ? mayStillLink : snapshot.unreadPages.length > 0 && known?.key === 'linked';
  if (!incomplete) {
    signals.inlinks = {
      key: page.inlinks === 0 ? 'zero' : 'linked',
      value: String(page.inlinks),
      display: `${page.inlinks} linking page${page.inlinks === 1 ? '' : 's'}`,
    };
  } else if (known !== undefined) {
    // Keep the last full count instead of logging a lower one that only reflects the unreadable page.
    signals.inlinks = known;
  }

  facts['description'] = fields.metaDescription ?? '(none)';
  return { signals, facts };
}

function observeSite(snapshot: Snapshot): Observation {
  const failed = snapshot.sitemap.files.filter((file) => !file.ok);
  const names = failed.map((file) => displayPath(file.url)).sort();
  const facts: Record<string, string> = {
    'robots.txt':
      snapshot.robotsTxt.body === null
        ? `not readable (${snapshot.robotsTxt.status ?? snapshot.robotsTxt.outcome})`
        : `sha256 ${sha(snapshot.robotsTxt.body)}`,
  };
  if (snapshot.sitemap.complete) {
    facts['sitemap files'] = snapshot.sitemap.files.map((file) => displayPath(file.url)).join(', ');
  }
  return {
    signals: {
      sitemapHealth: {
        key: JSON.stringify(names),
        value: JSON.stringify(failed.map((file) => `${displayPath(file.url)}: ${file.error ?? 'failed'}`).sort()),
        display:
          failed.length === 0
            ? 'all sitemap files readable'
            : failed.map((file) => `${displayPath(file.url)} failed (${file.error ?? 'unknown error'})`).join('; '),
      },
    },
    facts,
  };
}

/** Observations for the site (under the key `SITE`) and for every page in the snapshot. */
export function observe(snapshot: Snapshot, state: State, config: Config): Map<string, Observation> {
  const result = new Map<string, Observation>([[SITE, observeSite(snapshot)]]);
  for (const page of snapshot.pages) {
    result.set(page.url, observePage(page, state, snapshot, config));
  }
  return result;
}
