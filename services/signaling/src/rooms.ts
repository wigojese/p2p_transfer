// The server's whole job: put two devices in a room and pass sealed messages between them.
// It cannot read them, stores nothing on disk and logs nothing. No Node APIs here, so that
// it can run elsewhere.
import { roomFor } from '@passage/protocol';

export type Socket = { send(text: string): void; close(): void };

export type ErrorCode = 'bad' | 'offline' | 'full' | 'closed';

type Room = { sender: Peer; recipients: Map<number, Peer> };
type Peer = {
  socket: Socket;
  role: 'new' | 'sender' | 'recipient' | 'gone';
  room: string;
  id: number;
  messages: number;
};

export type Limits = {
  maxRooms: number;
  /** Recipients who have not finished connecting yet. */
  maxRecipients: number;
  maxMessages: number;
};

export const LIMITS: Limits = { maxRooms: 5000, maxRecipients: 3, maxMessages: 200 };

const TOKEN = /^[\w-]{43}$/; // 32 bytes
const ROOM = /^[\w-]{22}$/; // 16 bytes
const DATA = /^[\w-]{1,12000}$/;

export function createHub(
  limits: Limits = LIMITS,
  onJoinFailed: (socket: Socket) => void = () => {},
) {
  const rooms = new Map<string, Room>();
  let nextId = 1;

  const say = (peer: Peer, message: object) => peer.socket.send(JSON.stringify(message));

  const leave = (peer: Peer) => {
    const room = rooms.get(peer.room);
    const { role } = peer;
    peer.role = 'gone';
    if (!room) return;
    if (role === 'recipient' && room.recipients.delete(peer.id)) {
      say(room.sender, { type: 'left', from: peer.id });
    }
    if (role === 'sender' && room.sender === peer) {
      rooms.delete(peer.room);
      for (const recipient of room.recipients.values()) fail(recipient, 'offline');
    }
  };

  const fail = (peer: Peer, code: ErrorCode) => {
    if (peer.role === 'gone') return;
    say(peer, { type: 'error', code });
    leave(peer);
    peer.socket.close();
  };

  async function register(peer: Peer, owner: unknown) {
    if (typeof owner !== 'string' || !TOKEN.test(owner)) return fail(peer, 'bad');
    // The room name is a hash of the token, so only its owner can take the sender's place.
    const name = await roomFor(owner);
    if (peer.role !== 'new') return;
    const old = rooms.get(name);
    if (!old && rooms.size >= limits.maxRooms) return fail(peer, 'full');
    peer.role = 'sender';
    peer.room = name;
    rooms.set(name, { sender: peer, recipients: old?.recipients ?? new Map() });
    if (old) fail(old.sender, 'closed');
    say(peer, { type: 'registered', room: name });
  }

  function join(peer: Peer, name: unknown) {
    if (typeof name !== 'string' || !ROOM.test(name)) return fail(peer, 'bad');
    const room = rooms.get(name);
    if (!room) {
      onJoinFailed(peer.socket);
      return fail(peer, 'offline');
    }
    if (room.recipients.size >= limits.maxRecipients) return fail(peer, 'full');
    peer.role = 'recipient';
    peer.room = name;
    peer.id = nextId++;
    room.recipients.set(peer.id, peer);
    say(peer, { type: 'joined' });
  }

  async function handle(peer: Peer, text: string) {
    if (peer.role === 'gone') return;
    if (++peer.messages > limits.maxMessages) return fail(peer, 'full');
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(text) as Record<string, unknown>;
      if (typeof message !== 'object' || message === null) throw new Error();
    } catch {
      return fail(peer, 'bad');
    }
    const { type, data, to } = message;

    if (peer.role === 'new') {
      if (type === 'register') return register(peer, message.owner);
      if (type === 'join') return join(peer, message.room);
      return fail(peer, 'bad');
    }
    const room = rooms.get(peer.room);
    if (!room) return fail(peer, 'closed');
    if (type === 'msg' && typeof data === 'string' && DATA.test(data)) {
      if (peer.role === 'recipient') return say(room.sender, { type: 'msg', from: peer.id, data });
      const recipient = room.recipients.get(to as number);
      return recipient && say(recipient, { type: 'msg', data });
    }
    // The sender may turn a recipient away.
    if (type === 'drop' && peer.role === 'sender') {
      const recipient = room.recipients.get(to as number);
      return recipient && fail(recipient, 'closed');
    }
    return fail(peer, 'bad');
  }

  return {
    rooms: () => rooms.size,
    connect(socket: Socket) {
      const peer: Peer = { socket, role: 'new', room: '', id: 0, messages: 0 };
      // One at a time, so a message cannot overtake the registration before it.
      let queue: Promise<unknown> = Promise.resolve();
      return {
        role: () => peer.role,
        /** Settles once this message has been dealt with, so the role is then known. */
        message(text: string) {
          queue = queue.then(() => handle(peer, text)).catch(() => fail(peer, 'bad'));
          return queue;
        },
        closed: () => leave(peer),
      };
    },
  };
}
