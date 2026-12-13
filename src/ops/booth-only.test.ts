import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientAddress, fromBoothComputer, fromBoothNetwork, sameSite } from '../../scripts/booth-only.mjs';

const request = (remoteAddress: string, headers: Record<string, string> = {}) => ({ socket: { remoteAddress }, headers: { host: '127.0.0.1:4173', ...headers } });

describe('fromBoothComputer', () => {
  it('accepts the booth computer, directly or through nginx', () => {
    expect(fromBoothComputer(request('127.0.0.1'))).toBe(true);
    expect(fromBoothComputer(request('::ffff:127.0.0.1', { host: 'localhost:5173' }))).toBe(true);
    expect(fromBoothComputer(request('127.0.0.1', { 'x-real-ip': '127.0.0.1' }))).toBe(true);
    expect(fromBoothComputer(request('::1', { 'x-real-ip': '::1', host: '[::1]' }))).toBe(true);
  });

  it('reads the host from :authority over HTTP/2', () => {
    const http2 = (authority: string) => ({ socket: { remoteAddress: '::1' }, headers: { ':authority': authority, 'sec-fetch-site': 'same-origin', origin: `https://${authority}` } });
    expect(fromBoothComputer(http2('localhost:5174'))).toBe(true);
    expect(fromBoothComputer(http2('evil.example:5174'))).toBe(false);
  });

  it('refuses another device, directly or through nginx', () => {
    expect(fromBoothComputer(request('192.168.1.20'))).toBe(false);
    expect(fromBoothComputer(request('127.0.0.1', { 'x-real-ip': '192.168.1.20' }))).toBe(false);
    // A caller who reaches Node directly cannot vouch for itself with the header.
    expect(fromBoothComputer(request('192.168.1.20', { 'x-real-ip': '127.0.0.1' }))).toBe(false);
  });

  it('refuses other sites open in the booth computer\'s browser', () => {
    // A hostile domain pointed at 127.0.0.1 (DNS rebinding) arrives with its own name as Host.
    expect(fromBoothComputer(request('127.0.0.1', { host: 'evil.example:4173', 'sec-fetch-site': 'same-origin' }))).toBe(false);
    expect(fromBoothComputer(request('127.0.0.1', { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }))).toBe(false);
    expect(fromBoothComputer(request('127.0.0.1', { 'sec-fetch-site': 'same-origin', origin: 'http://127.0.0.1:4173' }))).toBe(true);
  });
});

describe('the booth computer\'s own port in Docker', () => {
  afterEach(() => vi.unstubAllEnvs());
  const onPort = (localPort: number, headers: Record<string, string> = {}) => {
    const req = request('172.18.0.1', { host: 'localhost:4173', ...headers });
    return { ...req, socket: { ...req.socket, localPort } };
  };

  it('counts only that port as the booth computer', () => {
    expect(fromBoothComputer(onPort(4173))).toBe(false);
    vi.stubEnv('BOOTH_ONLY_PORT', '4173');
    expect(fromBoothComputer(onPort(4173))).toBe(true);
    expect(clientAddress(onPort(4173))).toBe('127.0.0.1');
    // A guest's phone can claim any Host and X-Real-IP on the network's port.
    expect(fromBoothComputer(onPort(4180, { 'x-real-ip': '127.0.0.1' }))).toBe(false);
  });

  it('still refuses other sites open in the booth computer\'s browser', () => {
    vi.stubEnv('BOOTH_ONLY_PORT', '4173');
    expect(fromBoothComputer(onPort(4173, { host: 'evil.example:4173' }))).toBe(false);
    expect(fromBoothComputer(onPort(4173, { origin: 'https://evil.example' }))).toBe(false);
  });
});

describe('fromBoothNetwork', () => {
  afterEach(() => vi.unstubAllEnvs());
  const lan = { host: '192.168.1.63:5174', 'sec-fetch-site': 'same-origin' };

  it('takes only the booth computer unless BOOTH_LAN is on', () => {
    expect(fromBoothNetwork(request('127.0.0.1'))).toBe(true);
    expect(fromBoothNetwork(request('192.168.1.20', lan))).toBe(false);
  });

  it('with BOOTH_LAN, takes a PC on the local network that opened the page by IP', () => {
    vi.stubEnv('BOOTH_LAN', '1');
    expect(fromBoothNetwork(request('192.168.1.20', lan))).toBe(true);
    expect(fromBoothNetwork(request('::ffff:10.0.0.7', { ...lan, host: '10.0.0.2:5174' }))).toBe(true);
    // The internet, a hostile domain pointed at a private address, and another site's page stay out.
    expect(fromBoothNetwork(request('203.0.113.9', lan))).toBe(false);
    expect(fromBoothNetwork(request('192.168.1.20', { ...lan, host: 'evil.example:5174' }))).toBe(false);
    expect(fromBoothNetwork(request('192.168.1.20', { ...lan, 'sec-fetch-site': 'cross-site' }))).toBe(false);
    // Behind nginx the caller's address comes from X-Real-IP, so a public visitor stays out.
    expect(fromBoothNetwork(request('127.0.0.1', { ...lan, 'x-real-ip': '203.0.113.9' }))).toBe(false);
  });
});

describe('clientAddress', () => {
  it('trusts X-Real-IP only from nginx on this computer', () => {
    expect(clientAddress(request('127.0.0.1', { 'x-real-ip': '192.168.1.20' }))).toBe('192.168.1.20');
    expect(clientAddress(request('192.168.1.20', { 'x-real-ip': '192.168.1.99' }))).toBe('192.168.1.20');
    expect(clientAddress(request('192.168.1.20'))).toBe('192.168.1.20');
  });
});

describe('sameSite', () => {
  it('passes the app\'s own pages and apps without a browser', () => {
    expect(sameSite(request('192.168.1.20', { host: '192.168.1.5:4173', 'sec-fetch-site': 'same-origin', origin: 'http://192.168.1.5:4173' }))).toBe(true);
    expect(sameSite(request('192.168.1.40'))).toBe(true);
  });

  it('refuses another site\'s page', () => {
    expect(sameSite(request('192.168.1.20', { 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(sameSite(request('192.168.1.20', { 'sec-fetch-site': 'same-site' }))).toBe(false);
    // An older browser without Sec-Fetch headers still sends Origin on a POST.
    expect(sameSite(request('192.168.1.20', { origin: 'http://evil.example' }))).toBe(false);
  });
});
