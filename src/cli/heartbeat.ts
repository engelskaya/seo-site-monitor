/** `npm run heartbeat -- success|fail`: for schedulers that run the check in separate steps. */
import { ConfigError, loadConfig } from '../config.ts';
import { pingHeartbeat } from '../heartbeat.ts';
import { loadDotEnv } from './env.ts';

async function main(): Promise<void> {
  loadDotEnv();
  const outcome = process.argv[2];
  if (outcome !== 'success' && outcome !== 'fail') {
    console.error('Usage: npm run heartbeat -- success|fail');
    process.exitCode = 1;
    return;
  }
  const config = loadConfig(process.env);
  console.log(`Heartbeat: ${await pingHeartbeat(config.healthcheckUrl, outcome, config.userAgent)}.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : error);
  process.exitCode = 1;
});
