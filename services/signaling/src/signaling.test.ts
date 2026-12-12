// @vitest-environment node
import { createInvitation } from '@passage/protocol';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { attachSignaling, type Options } from './attach.ts';
import { createRates } from './limits.ts';

let server: Server;
let service: ReturnType<typeof attachSignaling>;

async function start(options: Options = {}) {
  server = createServer();
  service = attachSignaling(server, options);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
}
afterEach(async () => {
  service.close();
  await new Promise((done) => server.close(done));
});

/** A client that keeps what it hears, in order. */
async function client(headers: Record<string, string> = {}) {
  const { port } = server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/signal`, { headers });
  const heard: Record<string, unknown>[] = [];
  const waiting: ((value: Record<string, unknown>) => void)[] = [];
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const next = waiting.shift();
    if (next) next(message);
    else heard.push(message);
  });
  const closed = new Promise<void>((done) => ws.on('close', () => done()));
  await new Promise((done, fail) => ws.on('open', done).on('error', fail));
  return {
    ws,
    closed,
    send: (message: object | string) =>
      ws.send(typeof message === 'string' ? message : JSON.stringify(message)),
    next: () =>
      new Promise<Record<string, unknown>>((done) => {
        const message = heard.shift();
        if (message) done(message);
        else waiting.push(done);
      }),
  };
}

async function room() {
  const invitation = await createInvitation();
  const sender = await client();
  sender.send({ type: 'register', owner: invitation.owner });
  expect(await sender.next()).toEqual({ type: 'registered', room: invitation.room });
  const join = async () => {
    const recipient = await client();
    recipient.send({ type: 'join', room: invitation.room });
    return { ...recipient, first: await recipient.next() };
  };
  return { invitation, sender, join };
}

describe('passing messages', () => {
  it('carries sealed data both ways and says who left', async () => {
    await start();
    const { sender, join } = await room();
    const recipient = await join();
    expect(recipient.first).toEqual({ type: 'joined' });
    recipient.send({ type: 'msg', data: 'aGVsbG8' });
    const got = await sender.next();
    expect(got).toMatchObject({ type: 'msg', data: 'aGVsbG8' });
    sender.send({ type: 'msg', to: got.from, data: 'b2s' });
    expect(await recipient.next()).toEqual({ type: 'msg', data: 'b2s' });
    recipient.ws.close();
    expect(await sender.next()).toEqual({ type: 'left', from: got.from });
  });

  it('keeps a room only while its sender is connected', async () => {
    await start();
    const { invitation, sender, join } = await room();
    const recipient = await join();
    sender.ws.close();
    expect(await recipient.next()).toEqual({ type: 'error', code: 'offline' });
    await recipient.closed;
    expect(service.rooms()).toBe(0);
    const late = await client();
    late.send({ type: 'join', room: invitation.room });
    expect(await late.next()).toEqual({ type: 'error', code: 'offline' });
  });

  it('gives the sender’s place only to the owner of the token', async () => {
    await start();
    const { invitation, sender, join } = await room();
    // Knowing the room name is not enough: another token names another room.
    const stranger = await client();
    stranger.send({ type: 'register', owner: (await createInvitation()).owner });
    expect((await stranger.next()).room).not.toBe(invitation.room);
    // The owner reconnecting takes the place over.
    const again = await client();
    again.send({ type: 'register', owner: invitation.owner });
    expect(await again.next()).toMatchObject({ type: 'registered' });
    expect(await sender.next()).toEqual({ type: 'error', code: 'closed' });
    const recipient = await join();
    recipient.send({ type: 'msg', data: 'eA' });
    expect(await again.next()).toMatchObject({ type: 'msg', data: 'eA' });
  });
});

describe('limits', () => {
  it('holds at most three recipients who have not finished', async () => {
    await start();
    const { join } = await room();
    for (let i = 0; i < 3; i++) expect((await join()).first).toEqual({ type: 'joined' });
    expect((await join()).first).toEqual({ type: 'error', code: 'full' });
  });

  it('closes on rubbish, oversize frames and too many messages', async () => {
    await start({ limits: { maxRooms: 10, maxRecipients: 3, maxMessages: 3 } });
    for (const bad of ['nope', '{"type":"msg","data":"eA"}', '{"type":"register","owner":"x"}']) {
      const one = await client();
      one.send(bad);
      expect(await one.next()).toEqual({ type: 'error', code: 'bad' });
      await one.closed;
    }
    const big = await client();
    big.send('x'.repeat(20_000));
    await big.closed;

    const { join } = await room();
    const chatty = await join();
    for (let i = 0; i < 3; i++) chatty.send({ type: 'msg', data: 'eA' });
    expect(await chatty.next()).toEqual({ type: 'error', code: 'full' });
  });

  it('refuses other websites, and too many connections or guesses', async () => {
    await start({ rates: { perMinute: 100, open: 100, failedJoins: 2 } });
    await expect(client({ Origin: 'https://elsewhere.invalid' })).rejects.toThrow('403');
    for (let i = 0; i < 2; i++) {
      const guess = await client();
      guess.send({ type: 'join', room: 'A'.repeat(22) });
      await guess.closed;
    }
    await expect(client()).rejects.toThrow('429');
  });

  it('does not take the client’s word for its address', async () => {
    await start({ rates: { perMinute: 1, open: 10, failedJoins: 10 } });
    await client({ 'X-Forwarded-For': '203.0.113.1' });
    await expect(client({ 'X-Forwarded-For': '203.0.113.2' })).rejects.toThrow('429');
  });

  it('closes a connection that never says who it is', async () => {
    await start({ timeouts: { hello: 50, recipient: 1000, sender: 1000, heartbeat: 1000 } });
    await (
      await client()
    ).closed;
  });

  it('keeps a registered sender that says nothing more, past the time for a first message', async () => {
    await start({ timeouts: { hello: 150, recipient: 60_000, sender: 60_000, heartbeat: 1000 } });
    const invitation = await createInvitation();
    const sender = await client();
    sender.send({ type: 'register', owner: invitation.owner });
    expect(await sender.next()).toMatchObject({ type: 'registered' });
    let closed = false;
    void sender.closed.then(() => (closed = true));
    await new Promise((wait) => setTimeout(wait, 500));
    expect(closed).toBe(false);
  });

  it('forgets addresses after a minute', () => {
    let time = 0;
    const rates = createRates({ perMinute: 1, open: 5, failedJoins: 5 }, () => time);
    expect(rates.admit('a')).toBe(true);
    expect(rates.admit('a')).toBe(false);
    time = 61_000;
    expect(rates.admit('a')).toBe(true);
    rates.release('a');
    rates.release('a');
    time = 122_000;
    rates.sweep();
    expect(rates.size()).toBe(0);
  });
});

describe('logging', () => {
  it('writes nothing while handling a room', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name),
    );
    await start();
    const { join } = await room();
    (await join()).send({ type: 'msg', data: 'eA' });
    (await client()).send('rubbish');
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
