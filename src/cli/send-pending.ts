/** Sends everything unsent in the outbox as one email and marks it sent. Makes no requests to the site. */
import { sendPending } from '../alert/deliver.ts';
import { createSmtpMailer } from '../alert/smtp.ts';
import { ConfigError, loadConfig, loadMailConfig } from '../config.ts';
import { siteDir } from '../state/store.ts';
import { loadDotEnv } from './env.ts';
import { reportDelivery } from './report.ts';

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig(process.env);
  const mail = loadMailConfig(process.env);
  const dir = siteDir(config.stateDir, config.siteUrl);
  if (!reportDelivery(await sendPending(dir, config.siteUrl, createSmtpMailer(mail)))) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exitCode = 1;
});
