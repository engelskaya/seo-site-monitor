import { existsSync } from 'node:fs';

/** Loads `.env` from the working directory when present. Real environment variables win. */
export function loadDotEnv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}
