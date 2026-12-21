import type { RobotsDirectives, RobotsFlags, RobotsInfo, RobotsRules } from '../types.ts';

/** Directives that take a value after a colon, so the name is not a crawler name. */
const VALUE_DIRECTIVES = new Set([
  'unavailable_after',
  'max-snippet',
  'max-image-preview',
  'max-video-preview',
]);

/** Tokens that mean "no restriction". */
const PERMISSIVE = new Set(['index', 'follow', 'all']);

function empty(): RobotsDirectives {
  return { noindex: false, nofollow: false, other: [] };
}

/** `max-snippet:-1` means "no limit", which is the same as no max-snippet at all. */
const NO_LIMIT = new Set(['max-snippet:-1']);

/** A date that starts with a weekday has a comma inside: "Friday, 25-Jun-27 15:00:00 PST". */
const WEEKDAY_ONLY = /unavailable_after\s*:\s*(mon|tue|wed|thu|fri|sat|sun)[a-z]*\s*$/i;

/** Splits directives at commas, but keeps a date with a comma in `unavailable_after` in one piece. */
function splitDirectives(content: string): string[] {
  const parts: string[] = [];
  for (const piece of content.split(',')) {
    const last = parts[parts.length - 1];
    if (last !== undefined && WEEKDAY_ONLY.test(last)) parts[parts.length - 1] = `${last.trimEnd()}, ${piece.trim()}`;
    else parts.push(piece);
  }
  return parts;
}

function addTokens(target: RobotsDirectives, parts: string[]): void {
  const other = new Set(target.other);
  for (const part of parts) {
    const token = part.trim().toLowerCase().replace(/\s*:\s*/, ':').replace(/\s+/g, ' ');
    if (token === '' || PERMISSIVE.has(token) || NO_LIMIT.has(token)) continue;
    if (token === 'noindex') target.noindex = true;
    else if (token === 'nofollow') target.nofollow = true;
    else if (token === 'none') {
      target.noindex = true;
      target.nofollow = true;
    } else other.add(token);
  }
  target.other = [...other].sort();
}

function rulesFor(rules: RobotsRules, agent: string): RobotsDirectives {
  return (rules[agent] ??= empty());
}

/** Crawlers with no restriction at all are dropped, so "index, follow" equals no tag. */
function withoutEmptyAgents(rules: RobotsRules): RobotsRules {
  const out: RobotsRules = {};
  for (const agent of Object.keys(rules).sort()) {
    const directives = rules[agent];
    if (directives === undefined) continue;
    if (directives.noindex || directives.nofollow || directives.other.length > 0) {
      out[agent] = directives;
    }
  }
  return out;
}

/** `metas` are `[name, content]` pairs of every robots-related meta tag on the page. */
export function parseMetaRobots(metas: { name: string; content: string }[]): RobotsRules {
  const rules: RobotsRules = {};
  for (const meta of metas) {
    const name = meta.name.trim().toLowerCase();
    addTokens(rulesFor(rules, name === 'robots' ? '*' : name), splitDirectives(meta.content));
  }
  return withoutEmptyAgents(rules);
}

/**
 * Each X-Robots-Tag value is a list of directives. A `crawler:` in front of a directive
 * names the crawler for it and for the directives after it, up to the next `crawler:`.
 * Repeated headers are passed as separate values; a server or proxy may also join them
 * into one value with commas, and both forms give the same rules.
 */
export function parseXRobotsTag(values: string[]): RobotsRules {
  const rules: RobotsRules = {};
  for (const value of values) {
    let agent = '*';
    for (const part of splitDirectives(value)) {
      const prefix = /^\s*([a-z0-9_-]+)\s*:\s*(.*)$/is.exec(part);
      const name = prefix?.[1]?.toLowerCase();
      if (prefix !== null && name !== undefined && !VALUE_DIRECTIVES.has(name)) {
        agent = name;
        addTokens(rulesFor(rules, agent), [prefix[2] ?? '']);
      } else {
        addTokens(rulesFor(rules, agent), [part]);
      }
    }
  }
  return withoutEmptyAgents(rules);
}

/** The most restrictive rule wins, across general and Googlebot rules from both sources. */
export function combineRobots(meta: RobotsRules, header: RobotsRules): RobotsFlags {
  const relevant = [meta['*'], meta['googlebot'], header['*'], header['googlebot']];
  return {
    noindex: relevant.some((rule) => rule?.noindex === true),
    nofollow: relevant.some((rule) => rule?.nofollow === true),
  };
}

export function buildRobotsInfo(
  metas: { name: string; content: string }[],
  headerValues: string[],
): RobotsInfo {
  const meta = parseMetaRobots(metas);
  const header = parseXRobotsTag(headerValues);
  return {
    meta,
    header,
    combined: combineRobots(meta, header),
    raw: { meta: metas.map((m) => `${m.name}: ${m.content}`), header: headerValues },
  };
}

/** Human-readable form, e.g. `noindex, nofollow` or `googlebot: noindex`. Empty rules read `index, follow`. */
export function formatRobotsRules(rules: RobotsRules): string {
  const parts = Object.entries(rules).map(([agent, d]) => {
    const tokens = [d.noindex ? 'noindex' : '', d.nofollow ? 'nofollow' : '', ...d.other].filter(
      (token) => token !== '',
    );
    return agent === '*' ? tokens.join(', ') : `${agent}: ${tokens.join(', ')}`;
  });
  return parts.length === 0 ? 'index, follow' : parts.join('; ');
}

export function formatRobotsFlags(flags: RobotsFlags): string {
  return `${flags.noindex ? 'noindex' : 'index'}, ${flags.nofollow ? 'nofollow' : 'follow'}`;
}
