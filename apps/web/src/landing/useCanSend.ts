import { useSyncExternalStore } from 'react';

// Offering to send depends on the device, never on the window width.
const FINE = '(any-pointer: fine)';

const subscribe = (change: () => void) => {
  const query = window.matchMedia(FINE);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
};

const canSend = () => {
  const { userAgentData } = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return !userAgentData?.mobile && window.matchMedia(FINE).matches;
};

export const useCanSend = () => useSyncExternalStore(subscribe, canSend);
