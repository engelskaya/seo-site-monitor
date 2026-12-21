import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sendPending } from '../../src/alert/deliver.ts';
import { listOutbox } from '../../src/alert/outbox.ts';
import { renderAlertEmail, renderTestEmail, type EmailMessage } from '../../src/alert/render.ts';
import { createSmtpMailer, errorCode, type Mailer } from '../../src/alert/smtp.ts';
import { loadMailConfig } from '../../src/config.ts';
import type { EventRecord } from '../../src/state/types.ts';
import { monitorFor, Site, type Monitor } from '../helpers/site.ts';
import { FakeSmtpServer } from '../helpers/smtp-server.ts';

const SITE_URL = 'https://site.test/';

function item(over: Partial<EventRecord> = {}): EventRecord {
  return {
    id: 'r-001',
    run: 'r',
    time: '2026-12-21T12:57:34.243Z',
    type: 'change',
    severity: 'critical',
    email: true,
    url: 'https://site.test/routes/bangkok-to-pattaya',
    signal: 'robotsMeta',
    field: 'Robots (meta tag)',
    old: 'index, follow',
    new: 'noindex',
    summary: '/routes/bangkok-to-pattaya is now noindex (meta tag)',
    ...over,
  };
}

/** Records what it is asked to send; fails while `failing` is true. */
class FakeMailer implements Mailer {
  sent: EmailMessage[] = [];
  attempts = 0;
  failing = false;
  send(message: EmailMessage): Promise<void> {
    this.attempts++;
    if (this.failing) {
      return Promise.reject(Object.assign(new Error('550 secret-recipient@example.com rejected'), { code: 'EENVELOPE', responseCode: 550 }));
    }
    this.sent.push(message);
    return Promise.resolve();
  }
}

describe('email content', () => {
  it('uses the severity and the summary as the subject for one change', () => {
    expect(renderAlertEmail([item()], SITE_URL).subject).toBe('[Critical] /routes/bangkok-to-pattaya is now noindex (meta tag)');
  });

  it('uses the highest severity and the count for several changes', () => {
    const items = [
      item({ severity: 'info', summary: 'a' }),
      item({ severity: 'warning', summary: 'b' }),
      item({ severity: 'info', summary: 'c' }),
    ];
    expect(renderAlertEmail(items, SITE_URL).subject).toBe('[Warning] 3 SEO changes on site.test');
    expect(renderAlertEmail([...items, item()], SITE_URL).subject).toBe('[Critical] 4 SEO changes on site.test');
  });

  it('never calls first-check problems changes', () => {
    const audit = { type: 'audit' as const, old: null, note: 'Already present at first check' };
    const one = renderAlertEmail([item({ ...audit, summary: '/x is noindex (meta tag)' })], SITE_URL);
    expect(one.subject).toBe('[Critical] Already present: /x is noindex (meta tag)');
    expect(one.text).toContain('Note:      Already present at first check');
    expect(one.html).toContain('Already present at first check');
    const two = renderAlertEmail([item(audit), item({ ...audit, severity: 'warning' })], SITE_URL);
    expect(two.subject).toBe('[Critical] 2 SEO problems already present on site.test');
  });

  it('gives every item the full URL, field, old value, new value, severity and UTC time', () => {
    const { text, html } = renderAlertEmail([item()], SITE_URL);
    for (const body of [text, html]) {
      expect(body).toContain('https://site.test/routes/bangkok-to-pattaya');
      expect(body).toContain('Robots (meta tag)');
      expect(body).toContain('index, follow');
      expect(body).toContain('noindex');
      expect(body).toContain('Critical');
      expect(body).toContain('2026-12-21 12:57:34 UTC');
    }
    expect(text).toContain('   URL:       https://site.test/routes/bangkok-to-pattaya');
    expect(text).toContain('   Old value: index, follow');
    expect(text).toContain('   New value: noindex');
  });

  it('says whether the meta tag or the header changed', () => {
    const header = renderAlertEmail([item({ field: 'Robots (X-Robots-Tag header)', signal: 'robotsHeader' })], SITE_URL);
    expect(header.text).toContain('Field:     Robots (X-Robots-Tag header)');
    expect(renderAlertEmail([item()], SITE_URL).text).toContain('Field:     Robots (meta tag)');
  });

  it('puts the most severe items first', () => {
    const { text } = renderAlertEmail(
      [item({ severity: 'info', summary: 'third' }), item({ severity: 'critical', summary: 'first' }), item({ severity: 'warning', summary: 'second' })],
      SITE_URL,
    );
    expect(text.indexOf('1. [Critical] first')).toBeGreaterThan(-1);
    expect(text.indexOf('2. [Warning] second')).toBeGreaterThan(text.indexOf('1. [Critical] first'));
    expect(text.indexOf('3. [Info] third')).toBeGreaterThan(text.indexOf('2. [Warning] second'));
  });

  it('lists the affected URLs of a grouped alert', () => {
    const urls = ['https://site.test/a', 'https://site.test/b', 'https://site.test/c'];
    const { text, html } = renderAlertEmail([item({ url: SITE_URL, urls, summary: '3 of 4 pages have the same problem: 503' })], SITE_URL);
    for (const url of urls) {
      expect(text).toContain(`     - ${url}`);
      expect(html).toContain(`<li>${url}</li>`);
    }
  });

  it('escapes all site content in the HTML part', () => {
    const evil = '"<script>alert(1)</script> & <img src=x onerror=alert(2)>"';
    const { html, text } = renderAlertEmail(
      [item({ field: 'Title', old: '"Old & <b>bold</b>"', new: evil, summary: `/x title changed ${evil}`, url: 'https://site.test/x?a=1&b=<2>', urls: ['https://site.test/<i>'] })],
      SITE_URL,
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>bold');
    expect(html).not.toContain('<i>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;img src=x onerror=alert(2)&gt;');
    expect(html).toContain('https://site.test/x?a=1&amp;b=&lt;2&gt;');
    // The plain text part shows the value as it is.
    expect(text).toContain(evil);
  });

  it('keeps line breaks and control characters from the site out of the subject', () => {
    const { subject } = renderAlertEmail([item({ summary: '/x title changed\r\nBcc: someone@example.com\u0000' })], SITE_URL);
    expect(subject).toBe('[Critical] /x title changed Bcc: someone@example.com');
    expect(renderAlertEmail([item({ summary: 'x'.repeat(500) })], SITE_URL).subject.length).toBeLessThanOrEqual(200);
  });

  it('labels the test email as a test everywhere', () => {
    const message = renderTestEmail(SITE_URL, new Date('2026-12-21T10:00:00Z'));
    expect(message.subject).toBe('[TEST] SEO Site Monitor test email, no action needed');
    expect(message.text.startsWith('THIS IS A TEST EMAIL')).toBe(true);
    expect(message.html).toContain('THIS IS A TEST EMAIL');
    expect(message.text).toContain('TEST EXAMPLE, not a real change');
    expect(message.text).toContain('Nothing changed on the site.');
  });
});

describe('outbox and sending', () => {
  let site: Site;
  let monitor: Monitor;
  let mailer: FakeMailer;
  const A = '/routes/a';

  beforeEach(async () => {
    site = await new Site().start();
    monitor = await monitorFor(site);
    mailer = new FakeMailer();
  });

  afterEach(() => site.stop());

  /** One scheduled run: check, then send whatever is unsent. */
  async function cycle() {
    const result = await monitor.run();
    const delivery = await sendPending(result.dir, site.url('/'), mailer, () => new Date('2026-12-21T13:00:00Z'));
    return { result, delivery };
  }

  it('sends nothing when nothing changed', async () => {
    const { result, delivery } = await cycle();
    await cycle();
    expect(mailer.attempts).toBe(0);
    expect(delivery).toMatchObject({ items: 0, sent: false, error: null });
    expect(await listOutbox(result.dir)).toEqual([]);
  });

  it('sends exactly one email for a change and marks it sent', async () => {
    await cycle();
    site.set(A, { robots: 'noindex' });
    const { result, delivery } = await cycle();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.subject).toBe('[Critical] /routes/a is now noindex (meta tag)');
    expect(mailer.sent[0]?.text).toContain(`URL:       ${site.url(A)}`);
    expect(delivery).toMatchObject({ items: 1, entries: 1, sent: true });
    const outbox = await listOutbox(result.dir);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ id: result.summary.run, status: 'sent', sentAt: '2026-12-21T13:00:00.000Z', failedAttempts: 0 });
    expect(outbox[0]?.items.map((entry) => entry.summary)).toEqual(['/routes/a is now noindex (meta tag)']);
    // Later runs send nothing more.
    await cycle();
    await cycle();
    expect(mailer.sent).toHaveLength(1);
  });

  it('sends at most one email per run, however many changes there are', async () => {
    await cycle();
    site.set(A, { robots: 'noindex', title: 'New title' });
    site.set('/about', { status: 404 });
    site.set('/routes/b', { h1: [] });
    await cycle();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.subject).toMatch(/^\[Critical\] 4 SEO changes on 127\.0\.0\.1:\d+$/);
    for (const summary of ['/about returns 404', '/routes/a is now noindex (meta tag)', '/routes/a title changed', '/routes/b has no H1']) {
      expect(mailer.sent[0]?.text).toContain(summary);
    }
  });

  it('sends one audit email at the first check', async () => {
    site.set(A, { robots: 'noindex' });
    site.set('/about', { title: null });
    await cycle();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.subject).toMatch(/^\[Critical\] 2 SEO problems already present on /);
    expect(mailer.sent[0]?.text.match(/Already present at first check/g)).toHaveLength(2);
  });

  it('saves the alert before sending, so it exists even when sending never happens', async () => {
    await monitor.run();
    site.set(A, { title: 'New title' });
    const result = await monitor.run();
    const outbox = await listOutbox(result.dir);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ status: 'pending', sentAt: null });
    expect(mailer.attempts).toBe(0);
  });

  it('retries a failed email on the next run, and does not lose or repeat it', async () => {
    await cycle();
    site.set(A, { robots: 'noindex' });
    mailer.failing = true;
    const failed = await cycle();
    expect(failed.delivery).toMatchObject({ items: 1, sent: false, error: 'EENVELOPE 550' });
    expect(mailer.sent).toHaveLength(0);
    expect((await listOutbox(failed.result.dir))[0]).toMatchObject({ status: 'pending', failedAttempts: 1, lastError: 'EENVELOPE 550' });

    // Still failing: stays in the outbox. The change itself is not detected a second time.
    const again = await cycle();
    expect(again.result.alerts).toEqual([]);
    expect((await listOutbox(again.result.dir))[0]).toMatchObject({ status: 'pending', failedAttempts: 2 });

    // Mail works again: the next run sends it, with the original detection time.
    mailer.failing = false;
    const retried = await cycle();
    expect(retried.result.alerts).toEqual([]);
    expect(retried.delivery).toMatchObject({ items: 1, sent: true });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.subject).toBe('[Critical] /routes/a is now noindex (meta tag)');
    expect(mailer.sent[0]?.text).toContain(`Detected:  ${failed.result.alerts[0]?.time.slice(0, 19).replace('T', ' ')} UTC`);
    expect((await listOutbox(retried.result.dir))[0]).toMatchObject({ status: 'sent', failedAttempts: 2, lastError: null });

    await cycle();
    expect(mailer.sent).toHaveLength(1);
  });

  it('puts an unsent alert and a new one into the same single email', async () => {
    await cycle();
    site.set(A, { robots: 'noindex' });
    mailer.failing = true;
    await cycle();
    mailer.failing = false;
    site.set('/about', { title: 'New title' });
    const { result, delivery } = await cycle();
    expect(mailer.sent).toHaveLength(1);
    expect(delivery).toMatchObject({ items: 2, entries: 2, sent: true });
    expect(mailer.sent[0]?.subject).toMatch(/^\[Critical\] 2 SEO changes on /);
    expect((await listOutbox(result.dir)).map((entry) => entry.status)).toEqual(['sent', 'sent']);
  });

  it('sends again after a crash between sending and marking as sent (a duplicate, never a loss)', async () => {
    await cycle();
    site.set(A, { robots: 'noindex' });
    const result = await monitor.run();
    // The email goes out, then the process dies before the outbox is updated.
    await mailer.send(renderAlertEmail((await listOutbox(result.dir)).flatMap((entry) => entry.items), site.url('/')));
    await cycle();
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[1]?.subject).toBe(mailer.sent[0]?.subject);
    await cycle();
    expect(mailer.sent).toHaveLength(2);
  });

  it('never writes addresses into the state folder, even from mail errors', async () => {
    monitor.env['ALERT_TO'] = 'secret-recipient@example.com';
    monitor.env['SMTP_USER'] = 'secret-sender@example.com';
    await cycle();
    site.set(A, { robots: 'noindex' });
    mailer.failing = true;
    const { result } = await cycle();
    const files = await readdir(result.dir, { recursive: true, withFileTypes: true });
    const names = files.filter((file) => file.isFile()).map((file) => join(file.parentPath, file.name));
    expect(names.some((name) => name.includes('outbox'))).toBe(true);
    for (const name of names) expect(await readFile(name, 'utf8'), name).not.toContain('secret-');
  });
});

describe('SMTP', () => {
  let smtp: FakeSmtpServer;

  beforeEach(async () => {
    smtp = await new FakeSmtpServer().start();
  });

  afterEach(() => smtp.stop());

  it('sends plain text and HTML to every recipient without a login', async () => {
    const mail = loadMailConfig({
      ALERT_TO: 'one@example.com, two@example.com',
      ALERT_FROM: 'monitor@example.com',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(smtp.port),
    });
    expect(mail.auth).toBeNull();
    await createSmtpMailer(mail).send(renderAlertEmail([item()], SITE_URL));

    expect(smtp.commands).not.toContain('AUTH');
    expect(smtp.messages).toHaveLength(1);
    const message = smtp.messages[0];
    expect(message?.from).toBe('monitor@example.com');
    expect(message?.to).toEqual(['one@example.com', 'two@example.com']);
    expect(message?.data).toContain('Subject: [Critical] /routes/bangkok-to-pattaya is now noindex (meta tag)');
    expect(message?.data).toContain('multipart/alternative');
    expect(message?.data).toContain('Content-Type: text/plain');
    expect(message?.data).toContain('Content-Type: text/html');
  });

  it('reports a failure as a short code without addresses', async () => {
    const port = smtp.port;
    await smtp.stop();
    const mail = loadMailConfig({ ALERT_TO: 'secret-recipient@example.com', ALERT_FROM: 'm@example.com', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port) });
    const error: unknown = await createSmtpMailer(mail).send(renderAlertEmail([item()], SITE_URL)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(errorCode(error)).toMatch(/^[A-Z]+$/);
    expect(errorCode(Object.assign(new Error('550 <secret-recipient@example.com> rejected'), { code: 'EENVELOPE', responseCode: 550 }))).toBe('EENVELOPE 550');
    smtp = await new FakeSmtpServer().start();
  });
});
