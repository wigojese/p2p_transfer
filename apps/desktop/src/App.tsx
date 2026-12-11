import { Logo } from '@passage/ui';
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';

export function App() {
  const [engine, setEngine] = useState('Asking the engine…');

  useEffect(() => {
    invoke<number>('protocol_version').then(
      (version) => setEngine(`Engine connected, protocol version ${version}.`),
      () => setEngine('The engine is only available inside the app.'),
    );
  }, []);

  return (
    <main className="desktop">
      <Logo />
      <h1>Send files</h1>
      <p>Placeholder. The sending screens are built in Stage 8. Nothing can be sent yet.</p>
      <p role="status">{engine}</p>
    </main>
  );
}
