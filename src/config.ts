import { load } from 'cheerio';
import { z } from 'zod';

const DEFAULT_USER_AGENT =
  'SEO-Site-Monitor/1.0 (+https://github.com/engelskaya/seo-site-monitor)';

const intFromEnv = (fallback: number) =>
  z
    .string()
    .regex(/^\d+$/, 'must be a whole number')
    .transform(Number)
    .default(fallback);

function isValidSelector(selector: string): boolean {
  try {
    load('<p></p>')(selector);
    return true;
  } catch {
    return false;
  }
}

const baseSchema = z.object({
  SITE_URL: z
    .url({ protocol: /^https?$/, error: 'must be an http(s) URL' })
    .transform((value) => new URL(value).href),
  USER_AGENT: z.string().min(1).default(DEFAULT_USER_AGENT),
  REQUEST_DELAY_MS: intFromEnv(1100).refine((n) => n >= 1000, 'must be at least 1000'),
  CONFIRM_DELAY_MS: intFromEnv(60_000),
  H1_TEXT_CHANGE: z.enum(['log', 'email']).default('log'),
  CONTENT_DROP_RATIO: z
    .string()
    .transform(Number)
    .refine((n) => Number.isFinite(n) && n > 0 && n < 1, 'must be a number between 0 and 1')
    .default(0.5),
  IGNORE_SELECTORS: z
    .string()
    .default('.price,.seats,.live-note,.deal-box,.stamp')
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    )
    .refine((list) => list.every(isValidSelector), 'contains an invalid CSS selector'),
  HEALTHCHECK_URL: z.url({ protocol: /^https?$/ }).optional(),
  STATE_DIR: z.string().min(1).default('./state'),
});

const mailSchema = z.object({
  ALERT_TO: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    )
    .refine((list) => list.length > 0, 'needs at least one address'),
  ALERT_FROM: z.string().min(1).optional(),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z
    .string()
    .regex(/^\d+$/, 'must be a whole number')
    .transform(Number)
    .refine((n) => n > 0 && n < 65536, 'must be a valid port'),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
});

export interface Config {
  siteUrl: string;
  /** Scheme, host and port of the site; requests never leave it. */
  siteOrigin: string;
  userAgent: string;
  requestDelayMs: number;
  confirmDelayMs: number;
  h1TextChange: 'log' | 'email';
  contentDropRatio: number;
  ignoreSelectors: string[];
  healthcheckUrl: string | null;
  stateDir: string;
  /** Fixed limits, not settings. */
  requestTimeoutMs: number;
  maxBodyBytes: number;
}

export interface MailConfig {
  to: string[];
  from: string;
  host: string;
  port: number;
  /** Null for a server without login (Mailpit). */
  auth: { user: string; pass: string } | null;
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

/** Empty values count as unset: GitHub passes unset variables and secrets as "". */
function withoutEmpty(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value.trim() !== '') out[key] = value.trim();
  }
  return out;
}

/** Error text names the setting and the rule, never the value: values can be secrets. */
function fail(error: z.ZodError): never {
  const lines = error.issues.map((issue) => {
    const name = issue.path.join('.') || 'settings';
    const reason = issue.code === 'invalid_type' ? 'is required' : issue.message;
    return `  ${name}: ${reason}`;
  });
  throw new ConfigError(`Invalid settings:\n${lines.join('\n')}`);
}

export function loadConfig(env: Env): Config {
  const parsed = baseSchema.safeParse(withoutEmpty(env));
  if (!parsed.success) fail(parsed.error);
  const v = parsed.data;
  return {
    siteUrl: v.SITE_URL,
    siteOrigin: new URL(v.SITE_URL).origin,
    userAgent: v.USER_AGENT,
    requestDelayMs: v.REQUEST_DELAY_MS,
    confirmDelayMs: v.CONFIRM_DELAY_MS,
    h1TextChange: v.H1_TEXT_CHANGE,
    contentDropRatio: v.CONTENT_DROP_RATIO,
    ignoreSelectors: v.IGNORE_SELECTORS,
    healthcheckUrl: v.HEALTHCHECK_URL ?? null,
    stateDir: v.STATE_DIR,
    requestTimeoutMs: 10_000,
    maxBodyBytes: 2 * 1024 * 1024,
  };
}

/** Needed only by commands that send email. */
export function loadMailConfig(env: Env): MailConfig {
  const parsed = mailSchema.safeParse(withoutEmpty(env));
  if (!parsed.success) fail(parsed.error);
  const v = parsed.data;
  const from = v.ALERT_FROM ?? v.SMTP_USER;
  if (from === undefined) {
    throw new ConfigError('Invalid settings:\n  ALERT_FROM: is required when SMTP_USER is not set');
  }
  if ((v.SMTP_USER === undefined) !== (v.SMTP_PASS === undefined)) {
    throw new ConfigError('Invalid settings:\n  SMTP_USER and SMTP_PASS: set both, or neither');
  }
  return {
    to: v.ALERT_TO,
    from,
    host: v.SMTP_HOST,
    port: v.SMTP_PORT,
    auth:
      v.SMTP_USER !== undefined && v.SMTP_PASS !== undefined
        ? { user: v.SMTP_USER, pass: v.SMTP_PASS }
        : null,
  };
}
