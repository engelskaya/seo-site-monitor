import { markFailed, markSent, readOutbox } from './outbox.ts';
import { renderAlertEmail } from './render.ts';
import { errorCode, type Mailer } from './smtp.ts';

export interface DeliveryResult {
  /** Alert items in the email, or waiting when it failed. */
  items: number;
  /** Outbox entries covered: this run's and any left unsent by earlier runs. */
  entries: number;
  sent: boolean;
  /** Error code when sending failed. */
  error: string | null;
  subject: string | null;
  /** Recipients the mail server refused although the email was sent to the others. */
  rejected: number;
  /** Names of outbox files that could not be read and were skipped. */
  damaged: string[];
}

/**
 * Sends everything still pending in the outbox as one email, then marks it sent.
 * - No recipient accepted, or any other failure: the entries stay pending and the next run tries again.
 * - At least one recipient accepted: the entries are marked sent and not sent again; the
 *   number of refused recipients is saved and returned.
 * - A damaged outbox file is skipped and named in the result; the others are still sent.
 * Never throws for a failed send; the caller decides how to report it.
 */
export async function sendPending(dir: string, siteUrl: string, mailer: Mailer, now: () => Date = () => new Date()): Promise<DeliveryResult> {
  const { entries, damaged } = await readOutbox(dir);
  const pending = entries.filter((entry) => entry.status === 'pending');
  const items = pending.flatMap((entry) => entry.items);
  if (items.length === 0) return { items: 0, entries: 0, sent: false, error: null, subject: null, rejected: 0, damaged };
  const message = renderAlertEmail(items, siteUrl);
  let rejected: number;
  try {
    rejected = (await mailer.send(message))?.rejected ?? 0;
  } catch (error) {
    const code = errorCode(error);
    await markFailed(dir, pending, code);
    return { items: items.length, entries: pending.length, sent: false, error: code, subject: message.subject, rejected: 0, damaged };
  }
  await markSent(dir, pending, now().toISOString(), rejected);
  return { items: items.length, entries: pending.length, sent: true, error: null, subject: message.subject, rejected, damaged };
}
