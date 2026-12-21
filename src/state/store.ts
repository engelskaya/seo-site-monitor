import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventRecord, RunSummary, State } from './types.ts';

/** Each SITE_URL gets its own folder, so another copy of the site starts a fresh baseline. */
export function siteDir(stateDir: string, siteUrl: string): string {
  const host = new URL(siteUrl).host.replace(/[^a-z0-9.-]/gi, '_');
  const hash = createHash('sha256').update(siteUrl).digest('hex').slice(0, 8);
  return join(stateDir, `${host}-${hash}`);
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Null when there is no state yet. A damaged file is an error, never a silent new baseline. */
export async function loadState(dir: string): Promise<State | null> {
  let text: string;
  try {
    text = await readFile(join(dir, 'state.json'), 'utf8');
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null;
    throw error;
  }
  const state = JSON.parse(text) as State;
  if (state.version !== 1 || typeof state.pages !== 'object') {
    throw new Error(`Unreadable state file: ${join(dir, 'state.json')}`);
  }
  return state;
}

/** Readable JSON with pages in a fixed order, so Git history shows only real changes. */
export async function saveState(dir: string, state: State): Promise<void> {
  await mkdir(dir, { recursive: true });
  const ordered: State = { ...state, pages: sortKeys(state.pages) };
  const file = join(dir, 'state.json');
  await writeFile(`${file}.tmp`, `${JSON.stringify(ordered, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
}

async function appendJsonl(file: string, records: unknown[]): Promise<void> {
  if (records.length === 0) return;
  await appendFile(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
}

export async function appendEvents(dir: string, events: EventRecord[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  await appendJsonl(join(dir, 'events.jsonl'), events);
}

export async function appendRun(dir: string, summary: RunSummary): Promise<void> {
  await mkdir(dir, { recursive: true });
  await appendJsonl(join(dir, `runs-${summary.startedAt.slice(0, 7)}.jsonl`), [summary]);
}
