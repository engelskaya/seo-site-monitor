/**
 * Dry run: one read-only pass over the site, printed as a table.
 * Writes no state and sends no email.
 */
import { ConfigError, loadConfig } from '../config.ts';
import { crawl, createContext } from '../crawl.ts';
import { canonicalTargets } from '../extract/canonical.ts';
import { formatRobotsFlags, formatRobotsRules } from '../extract/robots.ts';
import { displayPath } from '../normalize/url.ts';
import type { PageSnapshot, Snapshot } from '../types.ts';
import { loadDotEnv } from './env.ts';

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => (row[column] ?? '').length)),
  );
  const line = (cells: string[]) =>
    cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ').trimEnd();
  return [line(headers), line(widths.map((width) => '-'.repeat(width))), ...rows.map(line)].join('\n');
}

function statusCell(page: PageSnapshot): string {
  const { hops, finalStatus, outcome } = page.fetch;
  const chain = hops.map((hop) => String(hop.status));
  chain.push(outcome === 'response' ? String(finalStatus) : outcome);
  return chain.join(' > ');
}

function canonicalCell(page: PageSnapshot): string {
  if (page.fields === null) return '-';
  const { html, header } = page.fields.canonical;
  if (html.length + header.length === 0) return 'MISSING';
  const targets = canonicalTargets(page.fields.canonical);
  const label =
    targets.length === 1 && targets[0] === page.url
      ? 'self'
      : targets.map((target) => displayPath(target)).join(' | ') || 'EMPTY';
  const count = html.length + header.length;
  return count > 1 ? `${label} (x${count})` : label;
}

function report(snapshot: Snapshot): string {
  const out: string[] = [];
  out.push(`Site: ${snapshot.siteUrl}`);
  out.push(`Checked: ${snapshot.startedAt} to ${snapshot.finishedAt}`);
  out.push(`robots.txt: ${snapshot.robotsTxt.status ?? snapshot.robotsTxt.outcome}`);
  out.push('');
  out.push(
    table(
      ['Sitemap file', 'OK', 'Kind', 'URLs', 'Lastmod', 'Error'],
      snapshot.sitemap.files.map((file) => [
        displayPath(file.url),
        file.ok ? 'yes' : 'NO',
        file.kind ?? '-',
        String(file.urlCount),
        file.lastmod ?? '-',
        file.error ?? '',
      ]),
    ),
  );
  out.push('');
  out.push(
    table(
      ['Page', 'Status', 'Meta robots', 'X-Robots-Tag', 'Combined', 'Canonical', 'Sitemap', 'Lastmod', 'H1', 'Words', 'Links in', 'JSON-LD types'],
      snapshot.pages.map((page) => {
        const f = page.fields;
        return [
          displayPath(page.url),
          statusCell(page),
          f === null ? '-' : formatRobotsRules(f.robots.meta),
          f === null ? '-' : Object.keys(f.robots.header).length === 0 ? 'none' : formatRobotsRules(f.robots.header),
          f === null ? '-' : formatRobotsFlags(f.robots.combined),
          canonicalCell(page),
          page.inSitemap ? page.sitemapFiles.map((file) => displayPath(file)).join(' | ') : 'NOT LISTED',
          page.lastmod ?? '-',
          f === null ? '-' : String(f.h1.length),
          f === null ? '-' : String(f.wordCount),
          String(page.inlinks),
          f === null ? '-' : `${f.jsonLd.types.join(', ') || 'none'}${f.jsonLd.invalidCount > 0 ? ` (${f.jsonLd.invalidCount} INVALID)` : ''}`,
        ];
      }),
    ),
  );
  out.push('');
  out.push(
    table(
      ['Page', 'Title', 'H1', 'Meta description'],
      snapshot.pages.map((page) => [
        displayPath(page.url),
        page.fields?.title ?? (page.fields === null ? '-' : 'MISSING'),
        page.fields === null ? '-' : page.fields.h1.join(' | ') || 'MISSING',
        page.fields === null ? '-' : (page.fields.metaDescription ?? 'MISSING'),
      ]),
    ),
  );
  out.push('');
  if (snapshot.sitemap.offHost.length > 0) {
    out.push(`URLs on another host (not fetched): ${snapshot.sitemap.offHost.join(', ')}`);
  }
  if (snapshot.unreadPages.length > 0) {
    out.push(`Pages that could not be read: ${snapshot.unreadPages.map(displayPath).join(', ')}`);
  }
  return out.join('\n');
}

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig(process.env);
  const context = createContext(config, (message) => console.error(`[log] ${message}`));
  const started = performance.now();
  const snapshot = await crawl(context);
  const elapsed = (performance.now() - started) / 1000;
  const starts = context.http.queue.starts;
  const gaps = starts.slice(1).map((start, index) => start - (starts[index] ?? 0));

  console.log(report(snapshot));
  console.log(
    `Pages: ${snapshot.pages.length}. Requests: ${snapshot.requestCount} in ${elapsed.toFixed(1)} s. ` +
      `Shortest gap between request starts: ${gaps.length > 0 ? Math.round(Math.min(...gaps)) : 0} ms ` +
      `(setting: ${config.requestDelayMs} ms).`,
  );
  if (process.argv.includes('--json')) console.log(JSON.stringify(snapshot, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exitCode = 1;
});
