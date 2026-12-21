/** Sends one clearly labelled test email, to check the SMTP settings. Touches neither the site nor the state. */
import { renderTestEmail } from '../alert/render.ts';
import { createSmtpMailer, errorCode } from '../alert/smtp.ts';
import { ConfigError, loadConfig, loadMailConfig } from '../config.ts';
import { loadDotEnv } from './env.ts';

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig(process.env);
  const mail = loadMailConfig(process.env);
  const message = renderTestEmail(config.siteUrl, new Date());
  try {
    await createSmtpMailer(mail).send(message);
  } catch (error) {
    console.error(`Test email NOT sent (${errorCode(error)}). Check the SMTP settings.`);
    process.exitCode = 1;
    return;
  }
  console.log(`Test email sent to ${mail.to.length} recipient${mail.to.length === 1 ? '' : 's'}: "${message.subject}"`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exitCode = 1;
});
