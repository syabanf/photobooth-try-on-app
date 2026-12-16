import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiConfigView, readAiConfig, savedStream, writeAiConfig, writeStream } from '../scripts/ai-config.mjs';
import { configuredServer, keepStreamRunning } from '../scripts/face-generate.mjs';

const dirs: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-config-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const ENV = { FACEGEN_URL: 'http://10.0.0.5:8000', FACEGEN_TOKEN: 'env-token' };

describe('Server AI config', () => {
  it('uses .env until staff save an address, and never shows the token', async () => {
    const dir = fresh();
    expect(readAiConfig(dir, ENV)).toMatchObject({ url: 'http://10.0.0.5:8000', token: 'env-token', source: 'env' });
    expect(readAiConfig(dir, {}).source).toBeNull();

    const view = await writeAiConfig(dir, { url: 'http://192.168.10.91:8000', token: 'secret-token' }, 'Rizky');
    expect(view).toMatchObject({ url: 'http://192.168.10.91:8000', source: 'saved', hasToken: true, updatedBy: 'Rizky' });
    expect(JSON.stringify(aiConfigView(dir, ENV))).not.toContain('secret');
    expect(readAiConfig(dir, ENV).token).toBe('secret-token');
    expect(statSync(join(dir, 'ai.json')).mode & 0o777).toBe(0o600);
  });

  it('keeps the token when only the address changes, and goes back to .env when cleared', async () => {
    const dir = fresh();
    await writeAiConfig(dir, { url: 'http://192.168.10.91:8000', token: 'secret-token' }, 'Rizky');
    await writeAiConfig(dir, { url: 'http://192.168.10.92:8000' }, 'Rizky');
    expect(readAiConfig(dir, ENV)).toMatchObject({ url: 'http://192.168.10.92:8000', token: 'secret-token' });
    await writeAiConfig(dir, { url: '' }, 'Rizky');
    expect(readAiConfig(dir, ENV)).toMatchObject({ url: 'http://10.0.0.5:8000', source: 'env' });
  });

  it('keeps one client per address and switches when the address changes', async () => {
    const dir = fresh();
    const first = configuredServer(dir, ENV);
    expect(configuredServer(dir, ENV)).toBe(first);
    await writeAiConfig(dir, { url: 'http://192.168.10.91:8000' }, 'Rizky');
    expect(configuredServer(dir, ENV)).not.toBe(first);
    expect(configuredServer(fresh(), {})).toBeNull();
  });

  it('starts the saved CCTV stream again when the server reports it stopped', async () => {
    const dir = fresh();
    await writeAiConfig(dir, { url: 'http://192.168.10.91:8000', token: 'secret-token' }, 'Rizky');
    await writeStream(dir, { source: 'rtsp://user:pw@10.0.0.9/stream1', preset: 'fast' });
    await writeAiConfig(dir, { url: 'http://192.168.10.92:8000' }, 'Rizky');
    expect(savedStream(dir)?.preset).toBe('fast');

    const sent: { path: string; body?: string }[] = [];
    let running = false;
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname;
      sent.push({ path, body: init.body as string | undefined });
      if (path === '/api/stream/start') running = true;
      return new Response(JSON.stringify(path === '/api/status' ? { running } : {}), { status: 200 });
    }) as typeof fetch;
    const stop = keepStreamRunning(dir, 60_000, {}, fetcher);
    await vi.waitFor(() => expect(sent.some((call) => call.path === '/api/stream/start')).toBe(true));
    stop();
    expect(JSON.parse(sent.find((call) => call.path === '/api/stream/start')!.body!)).toEqual({ source: 'rtsp://user:pw@10.0.0.9/stream1', preset: 'fast' });

    await writeStream(dir, null);
    expect(savedStream(dir)).toBeNull();
  });
});
