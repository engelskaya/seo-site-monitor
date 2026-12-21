import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';

/** A tiny SMTP server without login or TLS, like Mailpit. Keeps what it receives. */
export class FakeSmtpServer {
  private readonly server: Server;
  readonly commands: string[] = [];
  readonly messages: { from: string; to: string[]; data: string }[] = [];
  /** Recipients that are refused with 550. */
  readonly reject = new Set<string>();
  port = 0;

  constructor() {
    this.server = createServer((socket) => {
      let buffer = '';
      let inData = false;
      let current = { from: '', to: [] as string[], data: '' };
      socket.write('220 fake ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end === -1) return;
            current.data = buffer.slice(0, end);
            buffer = buffer.slice(end + 5);
            inData = false;
            this.messages.push(current);
            current = { from: '', to: [], data: '' };
            socket.write('250 queued\r\n');
            continue;
          }
          const lineEnd = buffer.indexOf('\r\n');
          if (lineEnd === -1) return;
          const line = buffer.slice(0, lineEnd);
          buffer = buffer.slice(lineEnd + 2);
          this.commands.push(line.split(' ')[0]?.toUpperCase() ?? '');
          const upper = line.toUpperCase();
          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) socket.write('250-fake\r\n250 8BITMIME\r\n');
          else if (upper.startsWith('MAIL FROM:')) {
            current.from = /<([^>]*)>/.exec(line)?.[1] ?? '';
            socket.write('250 ok\r\n');
          } else if (upper.startsWith('RCPT TO:')) {
            const recipient = /<([^>]*)>/.exec(line)?.[1] ?? '';
            if (this.reject.has(recipient)) socket.write('550 no such user\r\n');
            else {
              current.to.push(recipient);
              socket.write('250 ok\r\n');
            }
          } else if (upper === 'DATA') {
            inData = true;
            socket.write('354 go ahead\r\n');
          } else if (upper === 'QUIT') {
            socket.end('221 bye\r\n');
          } else socket.write('502 not supported\r\n');
        }
      });
      socket.on('error', () => undefined);
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
