import { describe, expect, it } from 'vitest';
import { ICE, reveal, routeOf } from './peer';

describe('connection facts', () => {
  it('configures no relay', () => {
    const urls = ICE.iceServers!.flatMap((server) => server.urls);
    expect(urls.every((url) => url.startsWith('stun:'))).toBe(true);
    expect(urls.join()).not.toMatch(/turns?:/);
  });

  it('reads a hidden address from the description only when all are local', () => {
    const line = (address: string) => `a=candidate:1 1 udp 2113937151 ${address} 5000 typ host\r\n`;
    const hidden = { candidateType: 'host' };
    expect(reveal(hidden, line('ab.local') + line('192.168.0.2')).address).toBe('hidden.local');
    expect(reveal(hidden, line('ab.local') + line('2001:db8::1')).address).toBeUndefined();
    expect(reveal(hidden, '').address).toBeUndefined();
    expect(reveal({ candidateType: 'prflx' }, line('ab.local')).address).toBeUndefined();
  });

  it('calls a connection local only on evidence', () => {
    const at = (address?: string, candidateType = 'host') => ({ address, candidateType });
    expect(routeOf(at('192.168.1.4'), at('abc.local'))).toBe('local');
    expect(routeOf(at('172.20.0.2'), at('fe80::1'))).toBe('local');
    expect(routeOf(at('192.168.1.4'), at(undefined))).toBe('direct');
    expect(routeOf(at('172.32.0.1'), at('10.0.0.1'))).toBe('direct');
    expect(routeOf(at('203.0.113.5', 'srflx'), at('198.51.100.2', 'srflx'))).toBe('direct');
    expect(routeOf(at('203.0.113.5', 'relay'), at('10.0.0.1'))).toBe('relayed');
  });
});
