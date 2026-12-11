import { Logo } from '@passage/ui';
import { SendFlow } from '@passage/ui/flow';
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
    <>
      <header className="desktop-top">
        <Logo />
      </header>
      <main>
        <SendFlow platform="app" />
      </main>
      <footer className="desktop-bottom">
        <p role="status">{engine}</p>
      </footer>
    </>
  );
}
