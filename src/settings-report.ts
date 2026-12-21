import { ConfigError, loadConfig, loadMailConfig } from './config.ts';

/** Where each setting lives on GitHub, for the error message. */
const WHERE: Record<string, string> = {
  SITE_URL: 'repository variable',
  ALERT_TO: 'secret',
  ALERT_FROM: 'secret',
  SMTP_HOST: 'secret',
  SMTP_PORT: 'secret',
  SMTP_USER: 'secret',
  SMTP_PASS: 'secret',
  HEALTHCHECK_URL: 'secret',
};

function problems(load: () => unknown): string[] {
  try {
    load();
    return [];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.message.split('\n').slice(1);
  }
}

/**
 * Every missing or invalid setting, one line each, naming the setting and where to add
 * it on GitHub. Names and rules only, never values. Empty when everything is valid.
 */
export function settingsProblems(env: Record<string, string | undefined>): string[] {
  return [...problems(() => loadConfig(env)), ...problems(() => loadMailConfig(env))].map((line) => {
    const name = /^\s*([A-Z_]+)/.exec(line)?.[1] ?? '';
    const where = WHERE[name];
    return `${line}${where === undefined ? '' : `  [GitHub: ${where} ${name}]`}`;
  });
}
