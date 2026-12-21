import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Clock } from '../../src/fetch/queue.ts';

export interface Reply {
  status?: number;
  headers?: Record<string, string | string[]>;
  body?: string;
  /** Wait this long before answering. */
  delayMs?: number;
  /** Drop the connection without answering. */
  destroy?: boolean;
}

/** `hit` is 1 for the first request to the path, 2 for the second, and so on. */
export type Responder = Reply | ((hit: number) => Reply);

export interface SeenRequest {
  path: string;
  /** performance.now() when the request arrived. */
  time: number;
  headers: Record<string, string | string[] | undefined>;
}

/** A local site whose answers can be changed between requests. */
export class FixtureServer {
  private readonly routes = new Map<string, Responder>();
  private readonly server: Server;
  readonly requests: SeenRequest[] = [];
  origin = '';

  constructor() {
    this.server = createServer((req, res) => {
      const path = req.url ?? '/';
      this.requests.push({ path, time: performance.now(), headers: req.headers });
      const responder = this.routes.get(path);
      const reply: Reply =
        responder === undefined
          ? { status: 404, body: '<html><head><title>Not found</title><meta name="robots" content="noindex"></head><body><h1>Not found</h1></body></html>' }
          : typeof responder === 'function'
            ? responder(this.hits(path))
            : responder;
      const send = () => {
        if (reply.destroy === true) {
          req.socket.destroy();
          return;
        }
        res.writeHead(reply.status ?? 200, {
          'content-type': 'text/html; charset=utf-8',
          ...reply.headers,
        });
        res.end(reply.body ?? '');
      };
      if (reply.delayMs !== undefined) setTimeout(send, reply.delayMs);
      else send();
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  url(path: string): string {
    return this.origin + path;
  }

  set(path: string, responder: Responder): this {
    this.routes.set(path, responder);
    return this;
  }

  /** Answers with each reply in turn; the last one repeats. */
  sequence(path: string, replies: Reply[]): this {
    return this.set(path, (hit) => replies[Math.min(hit, replies.length) - 1] ?? {});
  }

  remove(path: string): this {
    this.routes.delete(path);
    return this;
  }

  hits(path: string): number {
    return this.requests.filter((request) => request.path === path).length;
  }
}

/** Virtual time: sleeping returns at once and moves the clock forward. */
export class FakeClock implements Clock {
  private time = 0;
  readonly sleeps: number[] = [];
  now = (): number => this.time;
  sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.time += ms;
    return Promise.resolve();
  };
}

export function smallestGap(starts: number[]): number {
  let smallest = Infinity;
  for (let i = 1; i < starts.length; i++) {
    smallest = Math.min(smallest, (starts[i] ?? 0) - (starts[i - 1] ?? 0));
  }
  return smallest;
}
