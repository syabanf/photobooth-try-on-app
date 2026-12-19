import { describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { decodeImage, FaceGenerateError, faceGenerateHandler, faceServer } from '../scripts/face-generate.mjs';

/** A stand-in for the face-generate server that records what the booth sent. */
function fakeServer(detected = [{ filename: '2026-12-15/face_0001.jpg' }], cctv: Record<string, unknown> = { running: false }) {
  const calls: { method: string; path: string; body?: unknown; auth?: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const { pathname: path, search } = new URL(url);
    const method = init.method ?? 'GET';
    const auth = (init.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({ method, path: path + search, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined, auth });
    if (path === '/api/faces')
      return Response.json({
        faces: [
          { filename: '2026-12-15/old.jpg', mtime: 1 },
          { filename: '2026-12-15/new.jpg', mtime: 9 },
          { filename: '../secret.jpg', mtime: 5 },
        ],
      });
    if (path === '/api/stream/start') return Response.json({ status: 'started' });
    if (path === '/api/backgrounds') return Response.json({ backgrounds: [] });
    if (path === '/api/backgrounds/upload') return Response.json({ status: 'ok' });
    if (path === '/api/status') return Response.json(cctv);
    if (path === '/api/image') return Response.json({ faces: detected });
    if (path === '/api/generate' || path === '/api/generate/selfie/keep-outfit') return Response.json({ filename: '2026-12-15/out.png', elapsed_ms: 42000 });
    if (path === '/api/generated/2026-12-15/out.png' && method === 'GET') return new Response(new Uint8Array([137, 80, 78, 71]));
    if (method === 'DELETE') return Response.json({ status: 'ok' });
    return Response.json({ detail: 'not found' }, { status: 404 });
  }) as typeof fetch;
  return { calls, fetcher };
}

const photo = { image: Buffer.from([1, 2, 3]), type: 'image/jpeg' };

describe('face generate', () => {
  it('lists the faces of the last 24 hours when no day is asked, whatever the server\'s day folder says', async () => {
    const now = Date.now() / 1000;
    const fetcher = (async () => Response.json({ faces: [{ filename: '2026-12-14/a.jpg', mtime: now - 60 }, { filename: '2026-12-13/b.jpg', mtime: now - 2 * 86_400 }] })) as unknown as typeof fetch;
    expect((await faceServer('http://gpu:8000', '', fetcher).faces()).map((face) => face.id)).toEqual(['2026-12-14/a.jpg']);
  });

  it('lists the day\'s faces newest first, through the booth, without paths that climb out', async () => {
    const { calls, fetcher } = fakeServer();
    const faces = await faceServer('http://gpu:8000', '', fetcher).faces('2026-12-15');
    expect(calls[0].path).toBe('/api/faces?date=2026-12-15');
    expect(faces).toEqual([
      { id: '2026-12-15/new.jpg', url: '/api/facegen/faces/2026-12-15/new.jpg' },
      { id: '2026-12-15/old.jpg', url: '/api/facegen/faces/2026-12-15/old.jpg' },
    ]);
  });

  it('generates the picked faces into the background, returns the PNG and deletes the server copy', async () => {
    const { calls, fetcher } = fakeServer();
    const picked = ['2026-12-15/a.jpg', '2026-12-15/b.jpg'];
    const result = await faceServer('http://gpu:8000/', 't0k', fetcher).generate({ faces: picked, background: 'Danau.jpg', format: '4r_landscape' });
    expect([...result.png]).toEqual([137, 80, 78, 71]);
    expect(result).toMatchObject({ faces: 2, elapsedMs: 42000 });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /api/generate', 'GET /api/generated/2026-12-15/out.png', 'DELETE /api/generated/2026-12-15/out.png']);
    expect(calls[0].body).toEqual({ background: 'Danau.jpg', faces: picked, output_format: '4r_landscape' });
    expect(calls.every((call) => call.auth === 'Bearer t0k')).toBe(true);
  });

  it('crops the faces from a booth photo first when it gets one', async () => {
    const { calls, fetcher } = fakeServer();
    await faceServer('http://gpu:8000', '', fetcher).generate({ ...photo, background: 'Danau.jpg' });
    expect(calls[1].path).toBe('/api/image');
    expect(calls[2]).toMatchObject({ path: '/api/generate/selfie/keep-outfit', body: { faces: ['2026-12-15/face_0001.jpg'] } });
  });

  it('starts the CCTV stream again after a booth photo stopped it', async () => {
    const { calls, fetcher } = fakeServer(undefined, { running: true, source: 'rtsp://user:pw@cam/1', preset: 'fast' });
    await faceServer('http://gpu:8000', '', fetcher).generate({ ...photo, background: 'Danau.jpg' });
    const paths = calls.map((call) => call.path);
    expect(paths.indexOf('/api/stream/start')).toBeGreaterThan(paths.indexOf('/api/image'));
    expect(calls.find((call) => call.path === '/api/stream/start')?.body).toEqual({ source: 'rtsp://user:pw@cam/1', preset: 'fast' });
  });

  it('stops before the GPU when the photo has no face', async () => {
    const { calls, fetcher } = fakeServer([]);
    await expect(faceServer('http://gpu:8000', '', fetcher).generate({ ...photo, background: 'Danau.jpg' })).rejects.toMatchObject({ status: 422 });
    expect(calls.map((call) => call.path)).toEqual(['/api/status', '/api/image']);
  });

  it('passes the server refusal on as a 502', async () => {
    const fetcher = (async () => Response.json({ detail: 'background not found: X.jpg' }, { status: 404 })) as typeof fetch;
    const error = await faceServer('http://gpu:8000', '', fetcher)
      .generate({ faces: ['a.jpg'], background: 'X.jpg' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FaceGenerateError);
    expect(error).toMatchObject({ status: 502, message: 'Face generate menolak: background not found: X.jpg' });
  });

  it('reads only image data URLs', () => {
    expect(decodeImage('data:image/png;base64,AQID')).toMatchObject({ type: 'image/png' });
    expect(decodeImage('data:text/html;base64,AQID')).toBeNull();
  });

  it('uploads a venue photo once as a background, named by its bytes', async () => {
    const { calls, fetcher } = fakeServer();
    const server = faceServer('http://gpu:8000', '', fetcher);
    const first = await server.scene(photo.image, photo.type);
    const again = await server.scene(photo.image, photo.type);
    expect(first).toMatch(/^booth-[0-9a-f]{16}\.jpg$/);
    expect(again).toBe(first);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET /api/backgrounds', 'POST /api/backgrounds/upload']);
  });

  describe('Edit AI', () => {
    let servers = 0;
    /** Posts to /api/ai/edit from the booth computer and returns the status and what reached the GPU server. */
    async function edit(input: Record<string, unknown>) {
      const { calls, fetcher } = fakeServer();
      // The booth keeps one client per address, so each call gets its own address and fake server.
      const handle = faceGenerateHandler('/nonexistent', { FACEGEN_URL: `http://gpu-${++servers}:8000` }, fetcher);
      const body = Buffer.from(JSON.stringify({ image: 'data:image/jpeg;base64,AQID', width: 1800, height: 1200, ...input }));
      const req = Object.assign((async function* () { yield body; })(), { method: 'POST', url: '/api/ai/edit', headers: { host: '127.0.0.1:4173' }, socket: { remoteAddress: '127.0.0.1' } });
      const status = await new Promise<number>((resolve) => {
        const res = { headersSent: false, writeHead: (code: number) => resolve(code), end: () => {} };
        handle(req as unknown as IncomingMessage, res as unknown as ServerResponse);
      });
      return { status, generate: calls.find((call) => call.path.startsWith('/api/generate')) };
    }

    it('moves the guests to the place in their own clothes, through the keep-outfit endpoint', async () => {
      expect(await edit({ mode: 'background', backgroundName: 'Danau.jpg', note: 'pakai topi' })).toMatchObject({
        status: 200,
        generate: { path: '/api/generate/selfie/keep-outfit', body: { background: 'Danau.jpg', notes: 'pakai topi', output_format: '4r_photobooth' } },
      });
      const portrait = await edit({ mode: 'background', backgroundName: 'Danau.jpg', height: 1800, width: 1200 });
      expect(portrait.generate).toMatchObject({ path: '/api/generate/selfie/keep-outfit', body: { output_format: '4r_portrait' } });
      expect(portrait.generate?.body).not.toHaveProperty('selfie_mode');
      expect(portrait.generate?.body).not.toHaveProperty('notes');
    });

    it('refuses a retouch, a template redraw and a move with no place photo', async () => {
      expect(await edit({ mode: 'retouch' })).toMatchObject({ status: 422, generate: undefined });
      expect(await edit({ mode: 'both', backgroundName: 'Danau.jpg' })).toMatchObject({ status: 422, generate: undefined });
      expect(await edit({ mode: 'preset' })).toMatchObject({ status: 422, generate: undefined });
      expect(await edit({ mode: 'background', background: 'pantai' })).toMatchObject({ status: 422, generate: undefined });
    });
  });

  it('starts the CCTV stream with the camera address and detector preset', async () => {
    const { calls, fetcher } = fakeServer();
    await faceServer('http://gpu:8000', '', fetcher).streamStart('rtsp://cam/1', 'fast');
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/stream/start', body: { source: 'rtsp://cam/1', preset: 'fast' } });
  });
});
