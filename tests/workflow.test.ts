import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const text = readFileSync(new URL('../.github/workflows/monitor.yml', import.meta.url), 'utf8');
const jobsAt = text.indexOf('\njobs:');
const header = text.slice(0, jobsAt);
/** Every step of every job, as text, starting at its "- " line. */
const steps = text
  .slice(jobsAt)
  .split(/\n {6}- /)
  .slice(1);
const SECRETS = ['ALERT_TO', 'ALERT_FROM', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'HEALTHCHECK_URL'];
const secretsIn = (step: string) => SECRETS.filter((name) => step.includes(`secrets.${name}`));
const stepsRunning = (command: string) => steps.filter((step) => step.includes(command));

describe('monitor workflow: secrets', () => {
  it('gives no secret to the whole workflow or to a whole job', () => {
    expect(header).not.toContain('secrets.');
    // Job-level settings are indented 4 spaces; step settings are deeper.
    expect(text.split('\n').filter((line) => /^ {4}\S/.test(line) && line.includes('secrets.'))).toEqual([]);
  });

  it('gives npm ci, checkout and setup-node no secret at all', () => {
    const plain = steps.filter((step) => /run: npm ci|uses: actions\//.test(step));
    expect(plain).toHaveLength(6);
    for (const step of plain) expect(step).not.toMatch(/secrets\.|github\.token/);
  });

  it('gives each step only the secrets it needs', () => {
    const mail = ['ALERT_TO', 'ALERT_FROM', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS'];
    for (const step of stepsRunning('check-settings')) expect(secretsIn(step)).toEqual(SECRETS);
    for (const step of [...stepsRunning('npm run --silent send-pending'), ...stepsRunning('npm run --silent test-email')]) {
      expect(secretsIn(step)).toEqual(mail);
    }
    for (const step of stepsRunning('npm run --silent heartbeat')) expect(secretsIn(step)).toEqual(['HEALTHCHECK_URL']);
    for (const step of stepsRunning('--detect-only')) expect(secretsIn(step)).toEqual([]);
    for (const step of steps.filter((step) => step.includes('git '))) expect(secretsIn(step)).toEqual([]);
    expect(stepsRunning('check-settings')).toHaveLength(2);
    expect(stepsRunning('npm run --silent heartbeat')).toHaveLength(2);
  });
});

describe('monitor workflow: heartbeat', () => {
  it('also reports a failure when the run is cancelled or times out', () => {
    const fail = stepsRunning('heartbeat -- fail');
    expect(fail).toHaveLength(1);
    expect(fail[0]).toMatch(/if: .*failure\(\).*cancelled\(\)/);
  });
});
