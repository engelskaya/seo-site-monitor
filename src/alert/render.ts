import type { EventRecord, Severity } from '../state/types.ts';

export interface EmailMessage {
  subject: string;
  text: string;
  html: string;
}

const RANK: Record<string, number> = { critical: 2, warning: 1, info: 0 };
const LABEL: Record<string, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' };
const COLOUR: Record<string, string> = { critical: '#b91c1c', warning: '#b45309', info: '#1d4ed8' };

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** One line, no control characters: site content must not be able to add mail headers. */
function oneLine(value: string, max = 200): string {
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function utc(time: string): string {
  return `${time.slice(0, 19).replace('T', ' ')} UTC`;
}

export function highestSeverity(items: EventRecord[]): Severity {
  let top: Severity = 'info';
  for (const item of items) {
    if (item.severity !== 'log' && (RANK[item.severity] ?? 0) > (RANK[top] ?? 0)) top = item.severity;
  }
  return top;
}

/** Most severe first; items of the same severity keep the order they were detected in. */
function sorted(items: EventRecord[]): EventRecord[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (RANK[b.item.severity] ?? 0) - (RANK[a.item.severity] ?? 0) || a.index - b.index)
    .map(({ item }) => item);
}

export function subjectFor(items: EventRecord[], siteUrl: string): string {
  const label = LABEL[highestSeverity(items)] ?? 'Info';
  const host = new URL(siteUrl).host;
  const first = items[0];
  if (items.length === 1 && first !== undefined) {
    return oneLine(`[${label}] ${first.type === 'audit' ? 'Already present: ' : ''}${first.summary}`);
  }
  return items.every((item) => item.type === 'audit')
    ? `[${label}] ${items.length} SEO problems already present on ${host}`
    : `[${label}] ${items.length} SEO changes on ${host}`;
}

function rows(item: EventRecord): [string, string][] {
  const list: [string, string][] = [
    ['URL', item.url],
    ['Field', item.field],
    ['Old value', item.old ?? (item.type === 'audit' ? '(no earlier value)' : '(none)')],
    ['New value', item.new],
    ['Severity', LABEL[item.severity] ?? item.severity],
    ['Detected', utc(item.time)],
  ];
  if (item.note !== undefined) list.push(['Note', item.note]);
  if (item.type === 'unstable') list.push(['Note', 'The value keeps changing between checks, so no change could be confirmed.']);
  return list;
}

/** One email for every item: plain text and simple HTML. Everything from the site is escaped in the HTML. */
export function renderAlertEmail(items: EventRecord[], siteUrl: string): EmailMessage {
  const ordered = sorted(items);
  const top = LABEL[highestSeverity(ordered)] ?? 'Info';
  const count = `${ordered.length} item${ordered.length === 1 ? '' : 's'}`;
  const intro = `SEO Site Monitor report for ${siteUrl}`;

  const text: string[] = [intro, `${count}. Highest severity: ${top}.`, ''];
  for (const [index, item] of ordered.entries()) {
    text.push(`${index + 1}. [${LABEL[item.severity] ?? item.severity}] ${oneLine(item.summary, 500)}`);
    for (const [name, value] of rows(item)) text.push(`   ${`${name}:`.padEnd(11)}${oneLine(value, 2000)}`);
    if (item.urls !== undefined) {
      text.push(`   Affected URLs (${item.urls.length}):`);
      for (const url of item.urls) text.push(`     - ${oneLine(url, 2000)}`);
    }
    text.push('');
  }
  text.push('All times are UTC. Sent by SEO Site Monitor.');

  const cell = 'padding:4px 10px 4px 0;vertical-align:top;font-size:14px;';
  const html: string[] = [
    '<!DOCTYPE html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#111827;">',
    `<p style="font-size:15px;"><strong>${escapeHtml(intro)}</strong><br>${escapeHtml(`${count}. Highest severity: ${top}.`)}</p>`,
  ];
  for (const [index, item] of ordered.entries()) {
    html.push(
      `<div style="border-left:4px solid ${COLOUR[item.severity] ?? '#6b7280'};padding:2px 0 2px 12px;margin:0 0 18px 0;">`,
      `<p style="margin:0 0 6px 0;font-size:15px;"><strong>${index + 1}. [${escapeHtml(LABEL[item.severity] ?? item.severity)}] ${escapeHtml(oneLine(item.summary, 500))}</strong></p>`,
      '<table style="border-collapse:collapse;">',
    );
    for (const [name, value] of rows(item)) {
      html.push(`<tr><td style="${cell}color:#6b7280;white-space:nowrap;">${escapeHtml(name)}</td><td style="${cell}">${escapeHtml(oneLine(value, 2000))}</td></tr>`);
    }
    html.push('</table>');
    if (item.urls !== undefined) {
      html.push(`<p style="margin:6px 0 2px 0;font-size:14px;color:#6b7280;">Affected URLs (${item.urls.length}):</p><ul style="margin:0;font-size:14px;">`);
      for (const url of item.urls) html.push(`<li>${escapeHtml(oneLine(url, 2000))}</li>`);
      html.push('</ul>');
    }
    html.push('</div>');
  }
  html.push('<p style="font-size:12px;color:#6b7280;">All times are UTC. Sent by SEO Site Monitor.</p></body></html>');

  return { subject: subjectFor(ordered, siteUrl), text: text.join('\n'), html: html.join('\n') };
}

/** The `npm run test-email` message: an example item in the real layout, labelled as a test everywhere. */
export function renderTestEmail(siteUrl: string, now: Date): EmailMessage {
  const sample: EventRecord = {
    id: 'test',
    run: 'test',
    time: now.toISOString(),
    type: 'change',
    severity: 'critical',
    email: true,
    url: new URL('/example-page', siteUrl).href,
    signal: 'robotsMeta',
    field: 'Robots (meta tag)',
    old: 'index, follow',
    new: 'noindex',
    summary: 'TEST EXAMPLE, not a real change: /example-page is now noindex (meta tag)',
    note: 'This item is made up to show the layout. Nothing changed on the site.',
  };
  const body = renderAlertEmail([sample], siteUrl);
  const notice = 'THIS IS A TEST EMAIL from SEO Site Monitor (npm run test-email). No change was detected. It only shows that email delivery works and what an alert looks like.';
  return {
    subject: '[TEST] SEO Site Monitor test email, no action needed',
    text: `${notice}\n\n${body.text}`,
    html: body.html.replace(
      '<p style="font-size:15px;">',
      `<p style="font-size:15px;background:#fef3c7;padding:10px;"><strong>${escapeHtml(notice)}</strong></p>\n<p style="font-size:15px;">`,
    ),
  };
}
