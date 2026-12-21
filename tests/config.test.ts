import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, loadMailConfig } from '../src/config.ts';

const SITE = { SITE_URL: 'https://example.com' };

describe('loadConfig', () => {
  it('applies the defaults', () => {
    expect(loadConfig(SITE)).toMatchObject({
      siteUrl: 'https://example.com/',
      siteOrigin: 'https://example.com',
      userAgent: 'SEO-Site-Monitor/1.0 (+https://github.com/engelskaya/seo-site-monitor)',
      requestDelayMs: 1100,
      confirmDelayMs: 60_000,
      h1TextChange: 'log',
      contentDropRatio: 0.5,
      ignoreSelectors: ['.price', '.seats', '.live-note', '.deal-box', '.stamp'],
      healthcheckUrl: null,
      stateDir: './state',
    });
  });

  it('treats empty values as unset, the way GitHub passes missing variables', () => {
    expect(loadConfig({ ...SITE, REQUEST_DELAY_MS: '', H1_TEXT_CHANGE: ' ', HEALTHCHECK_URL: '' })).toMatchObject({
      requestDelayMs: 1100,
      h1TextChange: 'log',
      healthcheckUrl: null,
    });
  });

  it('reads overrides', () => {
    expect(
      loadConfig({
        ...SITE,
        REQUEST_DELAY_MS: '1000',
        CONFIRM_DELAY_MS: '0',
        H1_TEXT_CHANGE: 'email',
        CONTENT_DROP_RATIO: '0.3',
        IGNORE_SELECTORS: ' .a , #b ',
      }),
    ).toMatchObject({
      requestDelayMs: 1000,
      confirmDelayMs: 0,
      h1TextChange: 'email',
      contentDropRatio: 0.3,
      ignoreSelectors: ['.a', '#b'],
    });
  });

  it.each([
    ['a missing SITE_URL', {}],
    ['a SITE_URL that is not http(s)', { SITE_URL: 'ftp://example.com' }],
    ['REQUEST_DELAY_MS below 1000', { ...SITE, REQUEST_DELAY_MS: '999' }],
    ['a REQUEST_DELAY_MS that is not a number', { ...SITE, REQUEST_DELAY_MS: 'fast' }],
    ['an unknown H1_TEXT_CHANGE', { ...SITE, H1_TEXT_CHANGE: 'sms' }],
    ['a CONTENT_DROP_RATIO of 1 or more', { ...SITE, CONTENT_DROP_RATIO: '1.5' }],
    ['an invalid selector', { ...SITE, IGNORE_SELECTORS: '.ok,[[' }],
  ])('rejects %s', (_, env) => {
    expect(() => loadConfig(env)).toThrow(ConfigError);
  });

  it('does not put setting values into the error message', () => {
    expect(() => loadConfig({ SITE_URL: 'not-a-url-SECRETVALUE' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('SECRETVALUE') as unknown }),
    );
  });
});

describe('loadMailConfig', () => {
  const mail = { ALERT_TO: 'a@example.com, b@example.com', SMTP_HOST: 'localhost', SMTP_PORT: '1025' };

  it('works without a login when ALERT_FROM is set (Mailpit)', () => {
    expect(loadMailConfig({ ...mail, ALERT_FROM: 'monitor@example.com' })).toEqual({
      to: ['a@example.com', 'b@example.com'],
      from: 'monitor@example.com',
      host: 'localhost',
      port: 1025,
      auth: null,
    });
  });

  it('uses SMTP_USER as the sender by default', () => {
    expect(loadMailConfig({ ...mail, SMTP_USER: 'user@example.com', SMTP_PASS: 'pw' })).toMatchObject({
      from: 'user@example.com',
      auth: { user: 'user@example.com', pass: 'pw' },
    });
  });

  it.each([
    ['no recipients', { ...mail, ALERT_TO: ' , ', ALERT_FROM: 'm@example.com' }],
    ['no sender and no SMTP_USER', mail],
    ['a user without a password', { ...mail, SMTP_USER: 'user@example.com' }],
    ['no SMTP_HOST', { ALERT_TO: 'a@example.com', SMTP_PORT: '25', ALERT_FROM: 'm@example.com' }],
  ])('rejects %s', (_, env) => {
    expect(() => loadMailConfig(env)).toThrow(ConfigError);
  });
});
