import type { EventRecord } from '../state/types.ts';

export interface StatusChange {
  event: EventRecord;
  /** Status class of the new state: pages with the same class failed (or recovered) in the same way. */
  key: string;
}

/**
 * Site-wide failure is one alert: when more than half of the monitored pages got the same
 * new status in this run, their alerts are replaced by one that lists the URLs. A sitemap
 * alert of the same kind (failure with failure, recovery with recovery) is folded in.
 */
export function groupSiteWide(
  events: EventRecord[],
  statusChanges: StatusChange[],
  totalPages: number,
  siteUrl: string,
): EventRecord[] {
  const byKey = new Map<string, StatusChange[]>();
  for (const change of statusChanges) {
    const id = `${change.event.type}|${change.key}`;
    byKey.set(id, [...(byKey.get(id) ?? []), change]);
  }
  let result = events;
  for (const members of byKey.values()) {
    const first = members[0];
    if (first === undefined || members.length < 2 || members.length <= totalPages / 2) continue;
    const memberIds = new Set(members.map((member) => member.event.id));
    const recovered = first.key.startsWith('ok:');
    const olds = [...new Set(members.map((member) => member.event.old ?? ''))];
    // Server errors and "unreachable" are one class, so the pages can show different errors.
    const news = [...new Set(members.map((member) => member.event.new))].sort();
    const problem = news.join(' / ');
    const sitemap = result.find(
      (event) =>
        event.signal === 'sitemapHealth' &&
        event.email &&
        event.type === first.event.type &&
        (event.severity === 'info') === recovered,
    );
    const grouped: EventRecord = {
      ...first.event,
      url: siteUrl,
      old: first.event.type === 'audit' ? null : olds.length === 1 ? (olds[0] ?? null) : 'various',
      new: problem + (sitemap === undefined ? '' : `; ${sitemap.new}`),
      summary:
        `${members.length} of ${totalPages} pages ` +
        (recovered ? 'are available again (200)' : news.length === 1 ? `have the same problem: ${problem}` : `are unavailable: ${problem}`),
      urls: members.map((member) => member.event.url).sort(),
    };
    let placed = false;
    result = result.flatMap((event) => {
      if (event === sitemap) return [];
      if (!memberIds.has(event.id)) return [event];
      if (placed) return [];
      placed = true;
      return [grouped];
    });
  }
  return result;
}
