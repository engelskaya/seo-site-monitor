import nodemailer from 'nodemailer';
import type { MailConfig } from '../config.ts';
import type { EmailMessage } from './render.ts';

export interface SendResult {
  /** Recipients the server refused, when it accepted at least one other. */
  rejected: number;
}

export interface Mailer {
  /** Resolves when at least one recipient was accepted, and rejects when none was. */
  send(message: EmailMessage): Promise<SendResult | void>;
}

/** A short code for logs and the outbox. Error messages are not used: they can contain addresses. */
export function errorCode(error: unknown): string {
  const record = (typeof error === 'object' && error !== null ? error : {}) as Record<string, unknown>;
  const code = typeof record['code'] === 'string' ? record['code'] : error instanceof Error ? error.name : 'ERROR';
  const response = typeof record['responseCode'] === 'number' ? ` ${record['responseCode']}` : '';
  return `${code}${response}`.replace(/[^A-Za-z0-9_ -]/g, '').slice(0, 60);
}

/** SMTP with a login when one is set, and without one otherwise (Mailpit). */
export function createSmtpMailer(mail: MailConfig): Mailer {
  const transport = nodemailer.createTransport({
    host: mail.host,
    port: mail.port,
    secure: mail.port === 465,
    // With a login, the connection must be encrypted before the password is sent.
    requireTLS: mail.auth !== null && mail.port !== 465,
    ...(mail.auth === null ? {} : { auth: mail.auth }),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return {
    async send(message) {
      const info = await transport.sendMail({
        from: mail.from,
        to: mail.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      // Only the number is passed on: the addresses stay out of logs and state.
      return { rejected: info.rejected.length };
    },
  };
}
