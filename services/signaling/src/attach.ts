// Puts the signaling service on an existing web server, at one path.
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { createRates, RATES, type RateOptions } from './limits.ts';
import { createHub, LIMITS, type Limits, type Socket } from './rooms.ts';

export type Options = {
  path?: string;
  /** Websites allowed besides the one served from the same host. */
  origins?: string[];
  /** Only behind a proxy that sets X-Forwarded-For itself. */
  trustProxy?: boolean;
  limits?: Limits;
  rates?: RateOptions;
  /** How long a connection may stay without saying who it is, and in each role. */
  timeouts?: { hello: number; recipient: number; sender: number; heartbeat: number };
};

const MINUTE = 60_000;
const TIMEOUTS = {
  hello: 10_000,
  recipient: 15 * MINUTE,
  sender: 8 * 24 * 60 * MINUTE,
  heartbeat: 30_000,
};

type Upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
// Only what is used, so that the development server fits as well.
type HttpServer = {
  on(event: 'upgrade', listener: Upgrade): unknown;
  off(event: 'upgrade', listener: Upgrade): unknown;
};

function allowed(request: IncomingMessage, origins: string[]) {
  const { origin, host } = request.headers;
  // Programs that are not browsers send no origin.
  if (!origin) return true;
  if (origins.includes(origin)) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function attachSignaling(server: HttpServer, options: Options = {}) {
  const path = options.path ?? '/signal';
  const timeouts = options.timeouts ?? TIMEOUTS;
  const rates = createRates(options.rates ?? RATES);
  const addresses = new WeakMap<Socket, string>();
  const hub = createHub(options.limits ?? LIMITS, (socket) =>
    rates.joinFailed(addresses.get(socket)!),
  );
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const alive = new WeakSet<WebSocket>();

  const addressOf = (request: IncomingMessage) => {
    const forwarded = options.trustProxy && request.headers['x-forwarded-for'];
    // The last entry is the one our own proxy added.
    if (typeof forwarded === 'string') return forwarded.split(',').at(-1)!.trim();
    return request.socket.remoteAddress ?? '';
  };

  const refuse = (socket: Duplex, status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  };

  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Other upgrades on this server, such as the development reload channel, are not ours.
    if ((request.url ?? '').split('?')[0] !== path) return;
    if (!allowed(request, options.origins ?? [])) return refuse(socket, '403 Forbidden');
    const address = addressOf(request);
    if (!rates.admit(address)) return refuse(socket, '429 Too Many Requests');

    sockets.handleUpgrade(request, socket, head, (ws) => {
      const wire: Socket = { send: (text) => ws.send(text), close: () => ws.close() };
      addresses.set(wire, address);
      const peer = hub.connect(wire);
      let timer = setTimeout(() => ws.close(), timeouts.hello);
      let timed = 'new';
      alive.add(ws);
      ws.on('pong', () => alive.add(ws));
      ws.on('message', (data: RawData, binary: boolean) => {
        if (binary) return ws.close();
        // Once the message is dealt with the role is known (registering takes a moment, and a
        // sender says nothing more), so switch to the lifetime that role gets.
        void peer.message(data.toString()).then(() => {
          const role = peer.role();
          if (role === timed || (role !== 'sender' && role !== 'recipient')) return;
          timed = role;
          clearTimeout(timer);
          timer = setTimeout(() => ws.close(), timeouts[role]);
        });
      });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        clearTimeout(timer);
        peer.closed();
        rates.release(address);
      });
    });
  };

  server.on('upgrade', upgrade);
  // A device that vanished without closing must not leave its room behind.
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
    rates.sweep();
  }, timeouts.heartbeat);
  heartbeat.unref?.();

  return {
    rooms: hub.rooms,
    close() {
      clearInterval(heartbeat);
      server.off('upgrade', upgrade);
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
    },
  };
}
