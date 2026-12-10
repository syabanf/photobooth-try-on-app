import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { galleryContacts, galleryStats, photoGallery } from '../scripts/photo-gallery.mjs';

const TOKEN = 'a'.repeat(32);

/** Posts a body to the gallery handler the way a guest's phone does, and answers its status. */
async function post(data: string, path: string, body: unknown): Promise<number> {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { url: path, method: 'POST', headers: {}, socket: { remoteAddress: '203.0.113.9' } }) as unknown as IncomingMessage;
  let status = 0;
  const res = { writeHead: (code: number) => (status = code), end: () => {} } as unknown as ServerResponse;
  await photoGallery({ data, publicOrigin: 'http://booth' })(req, res);
  return status;
}

describe('gallery stats', () => {
  it('counts opens, downloads and shares, and keeps only consented emails', async () => {
    const data = mkdtempSync(join(tmpdir(), 'gallery-'));
    mkdirSync(join(data, TOKEN));
    writeFileSync(join(data, TOKEN, 'manifest.json'), '{}');
    await galleryStats(data).published(TOKEN, { at: 1, boothId: 'booth-saung', aiPlace: 'makkah', kinds: ['ai'] });

    const track = `/api/gallery-track/${TOKEN}`;
    expect(await post(data, track, { type: 'open' })).toBe(200);
    expect(await post(data, track, { type: 'open' })).toBe(200);
    expect(await post(data, track, { type: 'download' })).toBe(200);
    expect(await post(data, track, { type: 'share' })).toBe(200);
    expect(await post(data, track, { type: 'contact', email: 'Tamu@Contoh.test', consent: true })).toBe(200);
    expect(await post(data, track, { type: 'contact', email: 'tanpa-izin@contoh.test' })).toBe(400);
    expect(await post(data, track, { type: 'contact', email: 'bukan email', consent: true })).toBe(400);
    expect(await post(data, `/api/gallery-track/${'b'.repeat(32)}`, { type: 'open' })).toBe(404);

    expect((await galleryStats(data).read())[TOKEN]).toEqual({ at: 1, boothId: 'booth-saung', aiPlace: 'makkah', kinds: ['ai'], opens: 2, downloads: 1, shares: 1, contacts: 1 });
    expect((await galleryContacts(data)).map(({ email, boothId }) => [email, boothId])).toEqual([['tamu@contoh.test', 'booth-saung']]);
  });
});
