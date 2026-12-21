export type Severity = 'critical' | 'warning' | 'info';

/** Per-page signals. Each is compared on its own. */
export type PageSignalName =
  | 'status'
  | 'sitemap'
  | 'robotsMeta'
  | 'robotsHeader'
  | 'canonical'
  | 'title'
  | 'h1'
  | 'content'
  | 'jsonLd'
  | 'inlinks';

export type SignalName = PageSignalName | 'sitemapHealth';

/**
 * One tracked value.
 * - `key`: the meaning that matters for alerts. A different key is a change that can send email.
 * - `value`: the full normalised value. A different value with the same key is only logged.
 * - `display`: the value in words, for people.
 */
export interface Signal {
  key: string;
  value: string;
  display: string;
  /** Short sentence ending for summaries, e.g. "returns 404". */
  phrase?: string;
}

export interface Pending {
  /** Runs in a row in which the value differed and could not be confirmed. */
  runs: number;
  /** True once the "unstable" warning was sent. */
  alerted: boolean;
}

export interface ScopeState {
  firstSeen: string;
  signals: Partial<Record<SignalName, Signal>>;
  /** Values that are only ever logged: meta description, lastmod, robots.txt, ... */
  facts: Record<string, string>;
  pending: Partial<Record<SignalName, Pending>>;
  /** Healthy word count that drops are measured against. */
  contentBaseline?: number;
  lastWords?: number;
  /** Every JSON-LD type seen on the page while its JSON-LD was valid. */
  jsonLdKnown?: string[];
  /** Monitored pages this page linked to when it was last read. */
  linksOut?: string[];
}

export interface State {
  version: 1;
  siteUrl: string;
  createdAt: string;
  updatedAt: string;
  /** False until every sitemap file was read once. Until then, new URLs are audited, not reported as added. */
  baselineComplete: boolean;
  site: ScopeState;
  pages: Record<string, ScopeState>;
}

export type EventType = 'change' | 'audit' | 'unstable' | 'log' | 'transient' | 'pending';

/** One line in events.jsonl. Events with `email: true` go into the alert email. */
export interface EventRecord {
  id: string;
  run: string;
  /** UTC time of detection. */
  time: string;
  type: EventType;
  severity: Severity | 'log';
  email: boolean;
  /** Full URL of the page or sitemap file. */
  url: string;
  signal: SignalName | 'fact';
  field: string;
  old: string | null;
  new: string;
  summary: string;
  /** Set on audit items: "Already present at first check". */
  note?: string;
  /** For a grouped alert: every affected URL. */
  urls?: string[];
}

/** One line in runs-YYYY-MM.jsonl. */
export interface RunSummary {
  run: string;
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  firstRun: boolean;
  pages: number;
  requests: number;
  sitemapComplete: boolean;
  confirmed: number;
  transient: number;
  pending: number;
  logged: number;
  alerts: { critical: number; warning: number; info: number };
  error?: string;
}
