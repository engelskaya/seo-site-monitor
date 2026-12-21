import type { Config } from '../config.ts';
import { displayPath } from '../normalize/url.ts';
import type { Severity, Signal, SignalName } from '../state/types.ts';
import { isGoogleAgent } from './robots-rules.ts';
import { h1State, type JsonLdKey } from './signals.ts';

export interface Verdict {
  severity: Severity;
  summary: string;
}

export const FIELD_LABELS: Record<SignalName | 'fact', string> = {
  status: 'HTTP status',
  sitemap: 'Sitemap',
  robotsMeta: 'Robots (meta tag)',
  robotsHeader: 'Robots (X-Robots-Tag header)',
  canonical: 'Canonical URL',
  title: 'Title',
  h1: 'H1',
  content: 'Content size',
  jsonLd: 'JSON-LD',
  inlinks: 'Internal links',
  sitemapHealth: 'Sitemap file',
  fact: 'Logged value',
};

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

export function worst(a: Severity, b: Severity): Severity {
  return RANK[a] >= RANK[b] ? a : b;
}

function parse<T>(json: string): T {
  return JSON.parse(json) as T;
}

function robotsVerdict(path: string, source: string, previous: Signal | null, next: Signal): Verdict | null {
  const before = previous === null ? {} : parse<Record<string, string>>(previous.key);
  const after = parse<Record<string, string>>(next.key);
  const audit = previous === null;
  let severity: Severity | null = null;
  const added: string[] = [];
  const removed: string[] = [];
  const other: string[] = [];

  for (const atom of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const was = before[atom];
    const is = after[atom];
    if (was === is) continue;
    const [agent = '*', directive = ''] = atom.split(' ');
    const google = isGoogleAgent(agent);
    const flag = directive === 'noindex' || directive === 'nofollow';
    const label = agent === '*' ? directive : `${directive} for ${agent}`;
    let level: Severity;
    if (flag && google) {
      level = is === undefined ? 'info' : directive === 'noindex' ? 'critical' : 'warning';
      (is === undefined ? removed : added).push(label);
    } else {
      // Rules for one named crawler, and snippet or expiry directives: always a warning.
      level = 'warning';
      if (flag) (is === undefined ? removed : added).push(label);
      else if (was === undefined) other.push(`${label}${is === 'yes' ? '' : ` (${is})`} added`);
      else if (is === undefined) other.push(`${label} removed`);
      else other.push(`${label} changed from ${was} to ${is}`);
    }
    severity = severity === null ? level : worst(severity, level);
  }
  if (severity === null) return null;

  // "noindex, nofollow" reads better than alphabetical order.
  const noindexFirst = (a: string, b: string) => Number(b.startsWith('noindex')) - Number(a.startsWith('noindex'));
  added.sort(noindexFirst);
  removed.sort(noindexFirst);
  const parts: string[] = [];
  if (added.length > 0) parts.push(`is ${audit ? '' : 'now '}${added.join(', ')}`);
  if (removed.length > 0) parts.push(`is no longer ${removed.join(', ')}`);
  if (other.length > 0) parts.push(other.join(', '));
  return { severity, summary: `${path} ${parts.join('; ')} (${source})` };
}

/**
 * Decides how serious a signal value is.
 * - With `previous`: the value changed from `previous` to `next`.
 * - Without (`null`): first check. Returns null when `next` is not a problem.
 */
export function classify(
  name: SignalName,
  url: string,
  previous: Signal | null,
  next: Signal,
  config: Config,
): Verdict | null {
  const path = name === 'sitemapHealth' ? '' : displayPath(url);
  const audit = previous === null;
  const result = (severity: Severity, summary: string): Verdict => ({ severity, summary });

  switch (name) {
    case 'status': {
      const kind = next.key.split(':')[0];
      const summary = `${path} ${next.phrase ?? `status is ${next.display}`}`;
      if (kind === 'ok') return audit ? null : result('info', summary);
      return result(kind === 'error' ? 'critical' : 'warning', summary);
    }
    case 'sitemap':
      if (audit) return null;
      return next.key === 'listed'
        ? result('info', `${path} was added to the sitemap`)
        : result('warning', `${path} was removed from the sitemap`);
    case 'robotsMeta':
      return robotsVerdict(path, 'meta tag', previous, next);
    case 'robotsHeader':
      return robotsVerdict(path, 'X-Robots-Tag header', previous, next);
    case 'canonical': {
      const targets = parse<string[]>(next.key);
      if (targets.length === 0) return result('warning', `${path} has no canonical URL`);
      if (targets.length > 1) return result('warning', `${path} has conflicting canonical URLs`);
      if (targets[0] !== url) return result('critical', `${path} canonical points to another URL: ${targets[0]}`);
      return audit ? null : result('info', `${path} canonical points to the page itself again`);
    }
    case 'title':
      if (next.key === '') return result('warning', `${path} has no title`);
      if (audit) return null;
      return previous.key === ''
        ? result('info', `${path} has a title again`)
        : result('warning', `${path} title changed`);
    case 'h1': {
      const texts = parse<string[]>(next.value);
      const state = h1State(texts);
      if (state === 'missing') return result('warning', `${path} has no H1`);
      if (state === 'empty') return result('warning', `${path} has an empty H1`);
      if (state === 'multiple') return result('warning', `${path} has ${texts.length} H1 elements`);
      if (audit) return null;
      return h1State(parse<string[]>(previous.value)) === 'ok'
        ? result('warning', `${path} H1 wording changed`)
        : result('info', `${path} H1 problem fixed`);
    }
    case 'content':
      if (next.key === 'drop') {
        return result('critical', `${path} content collapsed to ${next.value} words (below ${Math.round(config.contentDropRatio * 100)}% of the baseline)`);
      }
      return audit ? null : result('info', `${path} content size recovered`);
    case 'jsonLd': {
      const before: JsonLdKey = audit ? { invalid: false, missing: [] } : parse<JsonLdKey>(previous.key);
      const after = parse<JsonLdKey>(next.key);
      const newlyMissing = after.missing.filter((type) => !before.missing.includes(type));
      if (after.invalid && !before.invalid) return result('warning', `${path} has invalid JSON-LD`);
      if (newlyMissing.length > 0) {
        return result('warning', `${path} JSON-LD type disappeared: ${newlyMissing.join(', ')}`);
      }
      if (audit) return null;
      const better: string[] = [];
      if (before.invalid && !after.invalid) better.push('is valid again');
      const back = before.missing.filter((type) => !after.missing.includes(type));
      if (back.length > 0) better.push(`type is back: ${back.join(', ')}`);
      const left: string[] = [];
      if (after.invalid) left.push('a block is still invalid');
      if (after.missing.length > 0) left.push(`still missing: ${after.missing.join(', ')}`);
      // "Fixed" is said only when nothing is left to fix.
      if (left.length === 0) return result('info', `${path} JSON-LD problem fixed`);
      return result('info', `${path} JSON-LD ${better.join(' and ') || 'changed'}; ${left.join('; ')}`);
    }
    case 'inlinks':
      if (next.key === 'zero') return result('warning', `${path} has no internal links from other monitored pages`);
      return audit ? null : result('info', `${path} has internal links again`);
    case 'sitemapHealth': {
      const failed = parse<string[]>(next.key);
      const before = audit ? [] : parse<string[]>(previous.key);
      const newlyFailed = failed.filter((file) => !before.includes(file));
      const stillFailing = failed.filter((file) => before.includes(file));
      const still = stillFailing.length > 0 ? ` (still failing: ${stillFailing.join(', ')})` : '';
      if (newlyFailed.length > 0) return result('critical', `Sitemap file failed: ${newlyFailed.join(', ')}${still}`);
      if (failed.length > 0) {
        // Nothing new is broken: one of several failed files works again.
        const recovered = before.filter((file) => !failed.includes(file));
        return result('info', `Sitemap file can be read again: ${recovered.join(', ')}${still}`);
      }
      return audit ? null : result('info', 'All sitemap files can be read again');
    }
  }
}
