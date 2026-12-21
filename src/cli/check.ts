/**
 * One complete check: crawl, compare with the saved state, confirm changes, save state,
 * logs and the outbox, then send one email with everything unsent. Works from any scheduler.
 *
 * `--detect-only` stops before sending, so a scheduler can store the state first and
 * send afterwards with `npm run send-pending`.
 *
 * Prints what happened; never prints settings or addresses.
 */
import { sendPending } from '../alert/deliver.ts';
import { createSmtpMailer } from '../alert/smtp.ts';
import { ConfigError, loadConfig, loadMailConfig, type Config } from '../config.ts';
import { createContext } from '../crawl.ts';
import { runCheck } from '../detect/run.ts';
import { pingHeartbeat } from '../heartbeat.ts';
import { loadDotEnv } from './env.ts';
import { reportDelivery } from './report.ts';

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig(process.env);
  const detectOnly = process.argv.includes('--detect-only');
  try {
    await check(config, detectOnly);
  } catch (error) {
    // In detect-only mode the scheduler sends the heartbeat itself, after its own later steps.
    if (!detectOnly) console.error(`Heartbeat: ${await pingHeartbeat(config.healthcheckUrl, 'fail', config.userAgent)}.`);
    throw error;
  }
}

async function check(config: Config, detectOnly: boolean): Promise<void> {
  // Checked before any request, so a broken mail setup is found at once and not when an alert is due.
  // In detect-only mode nothing is sent, so the mail settings (secrets) are not needed and not read.
  const mail = detectOnly ? null : loadMailConfig(process.env);
  const context = createContext(config, (message) => console.error(`[log] ${message}`));
  const result = await runCheck(context);
  const { summary } = result;

  console.log(
    `${summary.firstRun ? 'First check (audit)' : 'Check'} of ${config.siteUrl}: ` +
      `${summary.pages} pages, ${summary.requests} requests, sitemap ${summary.sitemapComplete ? 'complete' : 'INCOMPLETE'}.`,
  );
  for (const event of result.events) {
    const tag = event.email ? `[${event.severity.toUpperCase()}]` : `[${event.type}]`;
    console.log(`${tag} ${event.summary}`);
    if (event.note !== undefined) console.log(`    ${event.note}`);
    console.log(`    ${event.field}: ${event.old === null ? '' : `${event.old}  ->  `}${event.new}`);
    console.log(`    ${event.url}  (${event.time})`);
    for (const url of event.urls ?? []) console.log(`      - ${url}`);
  }
  console.log(
    `Alerts for email: ${result.alerts.length} ` +
      `(critical ${summary.alerts.critical}, warning ${summary.alerts.warning}, info ${summary.alerts.info}). ` +
      `Logged only: ${result.events.length - result.alerts.length}. State: ${result.dir}`,
  );

  if (mail === null) {
    console.log('Detect only: nothing was sent. Run "npm run send-pending" to send the outbox.');
    return;
  }
  const delivered = reportDelivery(await sendPending(result.dir, config.siteUrl, createSmtpMailer(mail)));
  if (!delivered) process.exitCode = 1;
  console.log(`Heartbeat: ${await pingHeartbeat(config.healthcheckUrl, delivered ? 'success' : 'fail', config.userAgent)}.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exitCode = 1;
});
