import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pingHeartbeat } from '../src/heartbeat.ts';
import { settingsProblems } from '../src/settings-report.ts';
import { FixtureServer } from './helpers/fixture-server.ts';

const FULL = {
  SITE_URL: 'https://example.com/',
  ALERT_TO: 'secret-recipient@example.com',
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '465',
  SMTP_USER: 'secret-user@example.com',
  SMTP_PASS: 'secret-password',
};

describe('settings check', () => {
  it('accepts a complete set, with and without the optional settings', () => {
    expect(settingsProblems(FULL)).toEqual([]);
    expect(settingsProblems({ ...FULL, HEALTHCHECK_URL: 'https://hc.example.com/secret-id', ALERT_FROM: 'm@example.com' })).toEqual([]);
  });

  it('names every missing setting and where to add it on GitHub', () => {
    // GitHub passes unset variables and secrets as empty strings.
    const problems = settingsProblems({ SITE_URL: '', ALERT_TO: '', SMTP_HOST: '', SMTP_PORT: '', SMTP_USER: '', SMTP_PASS: '' });
    expect(problems).toEqual([
      '  SITE_URL: is required  [GitHub: repository variable SITE_URL]',
      '  ALERT_TO: is required  [GitHub: secret ALERT_TO]',
      '  SMTP_HOST: is required  [GitHub: secret SMTP_HOST]',
      '  SMTP_PORT: is required  [GitHub: secret SMTP_PORT]',
    ]);
  });

  it.each(['ALERT_TO', 'SMTP_HOST', 'SMTP_PASS', 'SMTP_USER', 'SITE_URL'] as const)('names %s when only it is missing', (name) => {
    const problems = settingsProblems({ ...FULL, [name]: '' });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('\n')).toContain(name);
  });

  it('names an invalid setting', () => {
    expect(settingsProblems({ ...FULL, REQUEST_DELAY_MS: '500' })).toEqual(['  REQUEST_DELAY_MS: must be at least 1000']);
    expect(settingsProblems({ ...FULL, SMTP_PORT: 'abc' }).join()).toContain('SMTP_PORT');
    expect(settingsProblems({ ...FULL, HEALTHCHECK_URL: 'secret-not-a-url' }).join()).toContain('HEALTHCHECK_URL');
  });

  it('never prints a value', () => {
    const broken = [
      { ...FULL, SITE_URL: 'secret-bad-url' },
      { ...FULL, SMTP_PORT: 'secret-port' },
      { ...FULL, SMTP_PASS: '' },
      { ...FULL, HEALTHCHECK_URL: 'secret-not-a-url' },
      { ...FULL, H1_TEXT_CHANGE: 'secret-mode', CONTENT_DROP_RATIO: 'secret-ratio', REQUEST_DELAY_MS: 'secret-delay' },
    ];
    for (const env of broken) {
      const text = settingsProblems(env).join('\n');
      expect(text).not.toBe('');
      expect(text).not.toContain('secret-');
    }
  });
});

describe('heartbeat', () => {
  let server: FixtureServer;

  beforeEach(async () => {
    server = await new FixtureServer().start();
    server.set('/ping/secret-id', { body: 'OK' });
    server.set('/ping/secret-id/fail', { body: 'OK' });
  });

  afterEach(() => server.stop());

  it('does nothing when no URL is set', async () => {
    expect(await pingHeartbeat(null, 'success', 'test')).toBe('not configured');
    expect(server.requests).toEqual([]);
  });

  it('pings the URL on success and its /fail endpoint on failure', async () => {
    expect(await pingHeartbeat(server.url('/ping/secret-id'), 'success', 'test-agent')).toBe('success ping answered 200');
    expect(await pingHeartbeat(server.url('/ping/secret-id/'), 'fail', 'test-agent')).toBe('fail ping answered 200');
    expect(server.requests.map((request) => request.path)).toEqual(['/ping/secret-id', '/ping/secret-id/fail']);
    expect(server.requests[0]?.headers['user-agent']).toBe('test-agent');
  });

  it('never throws and never shows the URL when the ping fails', async () => {
    const url = server.url('/ping/secret-id');
    await server.stop();
    const outcome = await pingHeartbeat(url, 'success', 'test');
    expect(outcome).toMatch(/^success ping failed \(\w+\)$/);
    expect(outcome).not.toContain('secret-id');
    server = await new FixtureServer().start();
  });
});
