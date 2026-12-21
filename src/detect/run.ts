import { queueAlerts } from '../alert/outbox.ts';
import { crawl, recheck, type CrawlContext } from '../crawl.ts';
import { realClock } from '../fetch/queue.ts';
import { displayPath } from '../normalize/url.ts';
import { appendEvents, appendRun, loadState, saveState, siteDir } from '../state/store.ts';
import type {
  EventRecord,
  EventType,
  RunSummary,
  ScopeState,
  Severity,
  Signal,
  SignalName,
  State,
} from '../state/types.ts';
import type { Snapshot } from '../types.ts';
import { classify, FIELD_LABELS } from './classify.ts';
import { groupSiteWide, type StatusChange } from './group.ts';
import { h1Key, isErrorStatus, observe, SITE, statusClass, type Observation } from './signals.ts';

export const AUDIT_NOTE = 'Already present at first check';
/** For a page that was already monitored but could not be read until now (for example a 404 at the first check). */
export const LATE_AUDIT_NOTE = 'Already present at first successful read';
/** Runs in a row without a confirmed value before the "unstable" warning is sent. */
export const UNSTABLE_AFTER_RUNS = 3;

/** `sitemap` first: it decides whether a new URL is taken into the state at all. */
const SIGNAL_ORDER: SignalName[] = [
  'sitemapHealth', 'sitemap', 'status', 'robotsMeta', 'robotsHeader', 'canonical',
  'title', 'h1', 'content', 'jsonLd', 'inlinks',
];

export interface DetectResult {
  state: State;
  /** Everything that happened, for events.jsonl. */
  events: EventRecord[];
  /** The events that go into this run's email. */
  alerts: EventRecord[];
  firstRun: boolean;
  snapshot: Snapshot;
  requests: number;
}

function emptyScope(time: string): ScopeState {
  return { firstSeen: time, signals: {}, facts: {}, pending: {} };
}

/**
 * One check: crawl, compare with the confirmed state, look again at anything that
 * differs, and return the new state with the events. Reads and writes no files.
 */
export async function detect(
  previous: State | null,
  context: CrawlContext,
  now: () => Date = () => new Date(),
): Promise<DetectResult> {
  const { config } = context;
  const clock = context.http.clock ?? realClock;
  const startedAt = now().toISOString();
  const run = startedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const firstRun = previous === null;
  const state: State = previous === null
    ? {
        version: 1,
        siteUrl: config.siteUrl,
        createdAt: startedAt,
        updatedAt: startedAt,
        baselineComplete: false,
        site: emptyScope(startedAt),
        pages: {},
      }
    : structuredClone(previous);
  const hadBaseline = state.baselineComplete;
  const scopeOf = (scope: string): ScopeState | undefined => (scope === SITE ? state.site : state.pages[scope]);
  /** The key a stored signal is compared on. */
  const keyOf = (name: SignalName, signal: Signal): string =>
    name === 'h1' ? h1Key(signal.value, config) : name === 'status' ? statusClass(signal.key) : signal.key;
  /** The key a freshly observed signal is compared on. */
  const seenKey = (name: SignalName, signal: Signal): string =>
    name === 'status' ? statusClass(signal.key) : signal.key;

  // First look.
  const first = await crawl(context, Object.keys(state.pages));
  const seen = observe(first, state, config);

  // What differs from the confirmed state, or is new and looks like a problem?
  const candidates = new Set<string>();
  const candidateId = (scope: string, name: SignalName) => `${name}\n${scope}`;
  for (const [scope, observation] of seen) {
    for (const [name, signal] of Object.entries(observation.signals) as [SignalName, Signal][]) {
      const known = scopeOf(scope)?.signals[name];
      const differs =
        known === undefined
          ? name === 'sitemap'
            ? hadBaseline
            : classify(name, scope, null, signal, config) !== null
          : keyOf(name, known) !== seenKey(name, signal);
      if (differs) candidates.add(candidateId(scope, name));
    }
  }

  // Second look, after a wait, at everything that differed.
  let second: Snapshot | null = null;
  let confirmed = new Map<string, Observation>();
  if (candidates.size > 0) {
    const ids = [...candidates].map((id) => id.split('\n') as [SignalName, string]);
    await clock.sleep(config.confirmDelayMs);
    second = await recheck(context, first, {
      sitemap: ids.some(([name]) => name === 'sitemap' || name === 'sitemapHealth'),
      // A link count depends on every other page, so all pages are read again.
      urls: ids.some(([name]) => name === 'inlinks')
        ? first.pages.map((page) => page.url)
        : [...new Set(ids.map(([, scope]) => scope).filter((scope) => scope !== SITE))],
    });
    confirmed = observe(second, state, config);
  }
  const latest = second ?? first;

  const events: EventRecord[] = [];
  const statusChanges: StatusChange[] = [];
  const time = () => now().toISOString();
  const sitemapUrl = new URL('/sitemap.xml', config.siteOrigin).href;
  const add = (
    type: EventType,
    severity: Severity | 'log',
    scope: string,
    signal: SignalName | 'fact',
    old: string | null,
    next: string,
    summary: string,
    field = FIELD_LABELS[signal],
  ): EventRecord => {
    const event: EventRecord = {
      id: `${run}-${String(events.length + 1).padStart(3, '0')}`,
      run,
      time: time(),
      type,
      severity,
      email: severity !== 'log',
      url: scope === SITE ? sitemapUrl : scope,
      signal,
      field,
      old,
      new: next,
      summary,
    };
    if (type === 'audit') {
      event.note = scope !== SITE && previous?.pages[scope] !== undefined ? LATE_AUDIT_NOTE : AUDIT_NOTE;
    }
    events.push(event);
    return event;
  };
  const label = (scope: string) => (scope === SITE ? 'site' : displayPath(scope));
  /** What is kept in the state: the signal without its summary wording. */
  const stored = ({ key, value, display }: Signal): Signal => ({ key, value, display });

  for (const [scope, observation] of seen) {
    let target = scopeOf(scope);
    for (const name of SIGNAL_ORDER) {
      const seenSignal = observation.signals[name];
      if (seenSignal === undefined) continue;
      const again = confirmed.get(scope)?.signals[name];
      const known = target?.signals[name];
      const isCandidate = candidates.has(candidateId(scope, name));

      if (known === undefined) {
        // First time this signal is seen: it becomes the baseline. Problems are audited, not reported as changes.
        if (name === 'sitemap' && isCandidate && again?.key !== 'listed') {
          add('transient', 'log', scope, name, 'not listed', seenSignal.display, `${label(scope)} appeared in the sitemap and was gone at the second look`);
          break;
        }
        const baseline = isCandidate ? again : seenSignal;
        if (baseline === undefined) continue;
        target ??= state.pages[scope] = emptyScope(startedAt);
        target.signals[name] = stored(baseline);
        if (name === 'sitemap') {
          if (isCandidate) add('change', 'info', scope, name, 'not listed', baseline.display, `${displayPath(scope)} was added to the sitemap`);
          continue;
        }
        const verdict = classify(name, scope, null, baseline, config);
        if (verdict !== null) {
          const event = add('audit', verdict.severity, scope, name, null, baseline.display, verdict.summary);
          if (name === 'status') statusChanges.push({ event, key: statusClass(baseline.key) });
        }
        continue;
      }
      if (target === undefined) continue;

      if (!isCandidate) {
        const pending = target.pending[name];
        if (pending !== undefined) {
          delete target.pending[name];
          add('log', 'log', scope, name, null, seenSignal.display, `${label(scope)} ${FIELD_LABELS[name]} is stable again after ${pending.runs} unsettled run${pending.runs === 1 ? '' : 's'}`);
        }
        if (known.value !== seenSignal.value) {
          add('log', 'log', scope, name, known.display, seenSignal.display, `${label(scope)} ${FIELD_LABELS[name]} changed (log only)`);
        }
        target.signals[name] = stored(seenSignal);
        continue;
      }

      // Unavailable at both looks, whatever the two errors were.
      const downTwice =
        name === 'status' && again !== undefined && isErrorStatus(seenSignal.key) && isErrorStatus(again.key);
      const agrees = again !== undefined && seenKey(name, again) === seenKey(name, seenSignal);
      if (again !== undefined && (agrees || (downTwice && !isErrorStatus(known.key)))) {
        // Same new value twice, or a working page that failed twice: confirmed, with the value of the second look.
        const verdict = classify(name, scope, known, again, config);
        delete target.pending[name];
        target.signals[name] = stored(again);
        if (verdict !== null) {
          const event = add('change', verdict.severity, scope, name, known.display, again.display, verdict.summary);
          if (name === 'status') statusChanges.push({ event, key: statusClass(again.key) });
        }
        continue;
      }
      if (downTwice) {
        // Already reported as unavailable, and the two looks disagree about the new error:
        // nothing is confirmed, the state is kept, and it never counts as "unstable".
        delete target.pending[name];
        add('log', 'log', scope, name, known.display, `${seenSignal.display} then ${again?.display ?? 'not readable'}`, `${label(scope)} is still unavailable, with a different error at each look (log only)`);
        continue;
      }

      // Back to the old value, or a third value: nothing is confirmed and the state is kept.
      const back = again !== undefined && seenKey(name, again) === keyOf(name, known);
      const pending = (target.pending[name] ??= { runs: 0, alerted: false });
      pending.runs++;
      add(
        back ? 'transient' : 'pending',
        'log',
        scope,
        name,
        known.display,
        back ? seenSignal.display : `${seenSignal.display} then ${again?.display ?? 'not readable'}`,
        back
          ? `${label(scope)} ${FIELD_LABELS[name]} differed once and was back at the second look (transient)`
          : `${label(scope)} ${FIELD_LABELS[name]} gave two different values; checking again next run`,
      );
      if (pending.runs >= UNSTABLE_AFTER_RUNS && !pending.alerted) {
        pending.alerted = true;
        add('unstable', 'warning', scope, name, known.display, `${seenSignal.display} then ${again?.display ?? 'not readable'}`, `${label(scope)} ${FIELD_LABELS[name]} is unstable: no steady value for ${pending.runs} runs`);
      }
    }
  }

  // Values that are only logged, and the baselines that signals are measured against.
  for (const [scope, observation] of second === null ? seen : observe(latest, state, config)) {
    const target = scopeOf(scope);
    if (target === undefined) continue;
    for (const [name, value] of Object.entries(observation.facts)) {
      const old = target.facts[name];
      if (old !== undefined && old !== value) {
        add('log', 'log', scope, 'fact', old, value, `${label(scope)} ${name} changed (log only)`, name);
      }
      target.facts[name] = value;
    }
    const fields = latest.pages.find((page) => page.url === scope)?.fields;
    if (fields === null || fields === undefined) continue;
    if (target.signals.content?.key === 'ok' && observation.signals.content?.key === 'ok') {
      const words = fields.wordCount;
      if (target.contentBaseline === undefined) target.contentBaseline = words;
      else if (words > target.contentBaseline && (target.lastWords ?? 0) > target.contentBaseline) {
        // Growth raises the baseline once it was seen in two runs. Shrinking never lowers it.
        target.contentBaseline = Math.min(words, target.lastWords ?? words);
      }
      target.lastWords = words;
    }
    const monitored = new Set(latest.pages.map((page) => page.url));
    target.linksOut = fields.internalLinks.filter((url) => monitored.has(url));
    if (fields.jsonLd.invalidCount === 0 && target.signals.jsonLd !== undefined) {
      target.jsonLdKnown = [...new Set([...(target.jsonLdKnown ?? []), ...fields.jsonLd.types])].sort();
    }
  }

  state.baselineComplete ||= latest.sitemap.complete;
  state.updatedAt = time();
  const finalEvents = groupSiteWide(events, statusChanges, latest.pages.length, config.siteUrl);
  return {
    state,
    events: finalEvents,
    alerts: finalEvents.filter((event) => event.email),
    firstRun,
    snapshot: latest,
    requests: first.requestCount + (second?.requestCount ?? 0),
  };
}

export interface RunResult extends DetectResult {
  summary: RunSummary;
  dir: string;
}

/** One complete check with its files: loads the state, detects, then saves events, the outbox entry, state and the run line. */
export async function runCheck(context: CrawlContext, now: () => Date = () => new Date()): Promise<RunResult> {
  const dir = siteDir(context.config.stateDir, context.config.siteUrl);
  const startedAt = now().toISOString();
  const previous = await loadState(dir);
  try {
    const result = await detect(previous, context, now);
    const count = (type: EventType) => result.events.filter((event) => event.type === type).length;
    const bySeverity = (severity: Severity) => result.alerts.filter((event) => event.severity === severity).length;
    const summary: RunSummary = {
      run: result.events[0]?.run ?? startedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'),
      startedAt,
      finishedAt: now().toISOString(),
      ok: true,
      firstRun: result.firstRun,
      pages: result.snapshot.pages.length,
      requests: result.requests,
      sitemapComplete: result.snapshot.sitemap.complete,
      confirmed: count('change'),
      transient: count('transient'),
      pending: count('pending'),
      logged: count('log'),
      alerts: { critical: bySeverity('critical'), warning: bySeverity('warning'), info: bySeverity('info') },
    };
    // Order matters: the alert is in the outbox before the state says "already seen".
    // A crash in between repeats the detection next run; it cannot lose the alert.
    await appendEvents(dir, result.events);
    await queueAlerts(dir, summary.run, summary.finishedAt, result.alerts);
    await saveState(dir, result.state);
    await appendRun(dir, summary);
    return { ...result, summary, dir };
  } catch (error) {
    await appendRun(dir, {
      run: startedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'),
      startedAt,
      finishedAt: now().toISOString(),
      ok: false,
      firstRun: previous === null,
      pages: 0,
      requests: context.http.queue.starts.length,
      sitemapComplete: false,
      confirmed: 0,
      transient: 0,
      pending: 0,
      logged: 0,
      alerts: { critical: 0, warning: 0, info: 0 },
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
