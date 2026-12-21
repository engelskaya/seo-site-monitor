import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventRecord } from '../state/types.ts';

/**
 * One file per run that produced alerts: `outbox/<run>.json`. It is written before any
 * email is sent and marked as sent afterwards, so an alert can be sent twice after a
 * crash but cannot be lost. It never holds addresses.
 */
export interface OutboxEntry {
  id: string;
  createdAt: string;
  status: 'pending' | 'sent';
  sentAt: string | null;
  /** Failed send attempts so far. */
  failedAttempts: number;
  /** Error code of the last failure, e.g. ECONNECTION. Never the message, which can contain addresses. */
  lastError: string | null;
  /** Recipients the mail server refused while it accepted at least one other. Only the number is kept. */
  rejectedRecipients?: number;
  items: EventRecord[];
}

const folder = (dir: string) => join(dir, 'outbox');

async function write(dir: string, entry: OutboxEntry): Promise<void> {
  await mkdir(folder(dir), { recursive: true });
  const file = join(folder(dir), `${entry.id}.json`);
  await writeFile(`${file}.tmp`, `${JSON.stringify(entry, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
}

export async function queueAlerts(dir: string, run: string, createdAt: string, items: EventRecord[]): Promise<void> {
  if (items.length === 0) return;
  await write(dir, { id: run, createdAt, status: 'pending', sentAt: null, failedAttempts: 0, lastError: null, items });
}

function isEntry(value: unknown): value is OutboxEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<OutboxEntry>;
  return typeof entry.id === 'string' && (entry.status === 'pending' || entry.status === 'sent') && Array.isArray(entry.items);
}

/**
 * Every readable outbox entry, and the names of files that are damaged (not JSON, or not
 * an outbox entry). A damaged file is left where it is and never stops the others.
 */
export async function readOutbox(dir: string): Promise<{ entries: OutboxEntry[]; damaged: string[] }> {
  let names: string[];
  try {
    names = await readdir(folder(dir));
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { entries: [], damaged: [] };
    throw error;
  }
  const entries: OutboxEntry[] = [];
  const damaged: string[] = [];
  for (const name of names.filter((file) => file.endsWith('.json')).sort()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(folder(dir), name), 'utf8'));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (isEntry(parsed)) entries.push(parsed);
    else damaged.push(name);
  }
  return { entries, damaged };
}

export async function listOutbox(dir: string): Promise<OutboxEntry[]> {
  return (await readOutbox(dir)).entries;
}

export async function listPending(dir: string): Promise<OutboxEntry[]> {
  return (await listOutbox(dir)).filter((entry) => entry.status === 'pending');
}

export async function markSent(dir: string, entries: OutboxEntry[], sentAt: string, rejectedRecipients = 0): Promise<void> {
  for (const entry of entries) {
    await write(dir, {
      ...entry,
      status: 'sent',
      sentAt,
      lastError: null,
      ...(rejectedRecipients > 0 ? { rejectedRecipients } : {}),
    });
  }
}

export async function markFailed(dir: string, entries: OutboxEntry[], errorCode: string): Promise<void> {
  for (const entry of entries) {
    await write(dir, { ...entry, failedAttempts: entry.failedAttempts + 1, lastError: errorCode });
  }
}
