import type { RobotsRules } from '../types.ts';

/** A change in one of these sends a Warning email. Other extra directives are only logged. */
export const WARN_DIRECTIVES = new Set(['nosnippet', 'max-snippet', 'unavailable_after', 'noimageindex']);

/** Crawlers whose rules decide the combined result for Google. */
export function isGoogleAgent(agent: string): boolean {
  return agent === '*' || agent === 'googlebot';
}

/**
 * Flattens rules to "crawler directive" -> value, e.g. `* noindex` -> `yes`,
 * `bingbot max-snippet` -> `50`. `email` holds only the entries that can send email.
 */
export function robotsAtoms(rules: RobotsRules): { all: Record<string, string>; email: Record<string, string> } {
  const all: Record<string, string> = {};
  const email: Record<string, string> = {};
  for (const agent of Object.keys(rules).sort()) {
    const directives = rules[agent];
    if (directives === undefined) continue;
    if (directives.noindex) all[`${agent} noindex`] = email[`${agent} noindex`] = 'yes';
    if (directives.nofollow) all[`${agent} nofollow`] = email[`${agent} nofollow`] = 'yes';
    for (const token of directives.other) {
      const name = token.split(':')[0] ?? token;
      const value = token.length > name.length ? token.slice(name.length + 1) : 'yes';
      const atom = `${agent} ${name}`;
      all[atom] = all[atom] === undefined ? value : `${all[atom]} / ${value}`;
      if (WARN_DIRECTIVES.has(name)) email[atom] = all[atom];
    }
  }
  return { all, email };
}
