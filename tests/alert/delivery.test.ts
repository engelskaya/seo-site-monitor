import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendPending } from '../../src/alert/deliver.ts';
import { listOutbox, queueAlerts } from '../../src/alert/outbox.ts';
import { renderAlertEmail, type EmailMessage } from '../../src/alert/render.ts';
import { createSmtpMailer } from '../../src/alert/smtp.ts';
import { reportDelivery } from '../../src/cli/report.ts';
import { loadMailConfig } from '../../src/config.ts';
import type { EventRecord } from '../../src/state/types.ts';
import { FakeSmtpServer } from '../helpers/smtp-server.ts';

const SITE_URL = 'https://site.test/';

function item(summary: string): EventRecord {
  return {
    id: 'r-001',
    run: 'r',
    time: '2026-12-21T12:57:34.243Z',
    type: 'change',
    severity: 'critical',
    email: true,
    url: 'https://site.test/page',
    signal: 'status',
    field: 'HTTP status',
    old: '200',
    new: '404',
    summary,
  };
}

let dir: string;
let smtp: FakeSmtpServer;
const errors: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'seo-monitor-test-'));
  smtp = await new FakeSmtpServer().start();
  errors.length = 0;
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void errors.push(String(line)));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await smtp.stop();
});

const mailerFor = (to: string) =>
  createSmtpMailer(loadMailConfig({ ALERT_TO: to, ALERT_FROM: 'monitor@example.com', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port) }));

describe('a recipient that the mail server rejects', () => {
  it('marks the alert as sent when at least one recipient is accepted, and saves only the number rejected', async () => {
    await queueAlerts(dir, 'run1', '2026-12-21T13:00:00.000Z', [item('/page returns 404')]);
    smtp.reject.add('gone@example.com');
    const mailer = mailerFor('ok@example.com, gone@example.com');

    const delivery = await sendPending(dir, SITE_URL, mailer);
    expect(delivery).toMatchObject({ sent: true, items: 1, rejected: 1, error: null });
    expect(smtp.messages.map((message) => message.to)).toEqual([['ok@example.com']]);

    const outbox = await listOutbox(dir);
    expect(outbox[0]).toMatchObject({ status: 'sent', rejectedRecipients: 1 });
    expect(await readFile(join(dir, 'outbox', 'run1.json'), 'utf8')).not.toContain('example.com');

    // The run is red, and the output gives the number without any address.
    expect(reportDelivery(delivery)).toBe(false);
    expect(errors.join('\n')).toContain('1 recipient was rejected');
    expect(errors.join('\n')).not.toContain('example.com');

    // Not sent again.
    const again = await sendPending(dir, SITE_URL, mailer);
    expect(again).toMatchObject({ items: 0, sent: false });
    expect(smtp.messages).toHaveLength(1);
    expect(reportDelivery(again)).toBe(true);
  });

  it('keeps the alert pending and retries when nobody is accepted', async () => {
    await queueAlerts(dir, 'run1', '2026-12-21T13:00:00.000Z', [item('/page returns 404')]);
    smtp.reject.add('gone@example.com').add('away@example.com');
    const mailer = mailerFor('gone@example.com, away@example.com');

    const failed = await sendPending(dir, SITE_URL, mailer);
    expect(failed).toMatchObject({ sent: false, items: 1, rejected: 0 });
    expect((await listOutbox(dir))[0]).toMatchObject({ status: 'pending', failedAttempts: 1 });
    expect(reportDelivery(failed)).toBe(false);

    smtp.reject.clear();
    const retried = await sendPending(dir, SITE_URL, mailer);
    expect(retried).toMatchObject({ sent: true, rejected: 0 });
    expect(reportDelivery(retried)).toBe(true);
    expect((await listOutbox(dir))[0]).toMatchObject({ status: 'sent' });
  });

  it('reports no rejection for a mailer that returns nothing', async () => {
    await queueAlerts(dir, 'run1', '2026-12-21T13:00:00.000Z', [item('/page returns 404')]);
    const sent: EmailMessage[] = [];
    const delivery = await sendPending(dir, SITE_URL, {
      send: (message) => {
        sent.push(message);
        return Promise.resolve();
      },
    });
    expect(delivery).toMatchObject({ sent: true, rejected: 0, damaged: [] });
    expect(sent[0]?.subject).toBe(renderAlertEmail([item('/page returns 404')], SITE_URL).subject);
  });
});

describe('a damaged outbox file', () => {
  it('is skipped and named, the other alerts are still sent, and the run is red', async () => {
    await queueAlerts(dir, 'run1', '2026-12-21T13:00:00.000Z', [item('/page returns 404')]);
    await writeFile(join(dir, 'outbox', 'run0.json'), '{"id":');
    await writeFile(join(dir, 'outbox', 'run2.json'), '');
    await writeFile(join(dir, 'outbox', 'run3.json'), '{"id":"run3","status":"pending"}');

    const delivery = await sendPending(dir, SITE_URL, mailerFor('ok@example.com'));
    expect(delivery).toMatchObject({ sent: true, items: 1, damaged: ['run0.json', 'run2.json', 'run3.json'] });
    expect(smtp.messages).toHaveLength(1);
    expect(smtp.messages[0]?.data).toContain('/page returns 404');
    expect((await listOutbox(dir)).map((entry) => `${entry.id}:${entry.status}`)).toEqual(['run1:sent']);

    expect(reportDelivery(delivery)).toBe(false);
    for (const name of ['run0.json', 'run2.json', 'run3.json']) expect(errors.join('\n')).toContain(name);
  });

  it('is still named when there is nothing else to send', async () => {
    await mkdir(join(dir, 'outbox'), { recursive: true });
    await writeFile(join(dir, 'outbox', 'broken.json'), 'not json');
    const delivery = await sendPending(dir, SITE_URL, mailerFor('ok@example.com'));
    expect(delivery).toMatchObject({ sent: false, items: 0, damaged: ['broken.json'] });
    expect(smtp.messages).toHaveLength(0);
    expect(reportDelivery(delivery)).toBe(false);
    expect(errors.join('\n')).toContain('broken.json');
  });
});
