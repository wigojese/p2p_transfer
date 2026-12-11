// The connection to the signaling server. The room and owner token travel in messages,
// never in the address, which hosts tend to log.

export type ServerMessage =
  | { type: 'registered'; room: string }
  | { type: 'joined' }
  | { type: 'msg'; data: string; from?: number }
  | { type: 'left'; from: number }
  | { type: 'error'; code: 'bad' | 'offline' | 'full' | 'closed' };

export const signalingUrl = () =>
  import.meta.env.VITE_SIGNALING_URL ||
  `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/signal`;

export function openSignaling(on: {
  open(): void;
  message(message: ServerMessage): void;
  close(): void;
}) {
  const socket = new WebSocket(signalingUrl());
  let wanted = true;
  socket.onopen = () => on.open();
  socket.onmessage = ({ data }) => {
    try {
      on.message(JSON.parse(String(data)) as ServerMessage);
    } catch {
      // Not from our server; ignore it.
    }
  };
  socket.onclose = () => {
    if (wanted) on.close();
  };
  return {
    send(message: object) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
    close() {
      wanted = false;
      socket.close();
    },
  };
}
