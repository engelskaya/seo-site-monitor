/**
 * Validates every setting and stops with a message that names what is missing or wrong.
 * Prints names only, never values. Makes no requests.
 */
import { settingsProblems } from '../settings-report.ts';
import { loadDotEnv } from './env.ts';

loadDotEnv();
const found = settingsProblems(process.env);
if (found.length === 0) {
  console.log('Settings: all required settings are present and valid.');
} else {
  console.error('Settings are missing or invalid. Nothing was checked and nothing was sent.');
  for (const line of found) console.error(line);
  console.error('On GitHub: Settings > Secrets and variables > Actions. Locally: the .env file (see .env.example).');
  // Shown as an error annotation on the run page.
  if (process.env['GITHUB_ACTIONS'] === 'true') {
    console.error(`::error title=Missing or invalid settings::${found.map((line) => line.trim()).join('; ')}`);
  }
  process.exitCode = 1;
}
