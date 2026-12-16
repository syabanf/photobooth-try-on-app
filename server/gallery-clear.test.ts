import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearGalleries } from '../scripts/photo-gallery.mjs';

const DAY = 86_400_000;
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function gallery(data: string, token: string, createdAt: number, expiresAt: number | null = null) {
  mkdirSync(join(data, token), { recursive: true });
  writeFileSync(join(data, token, 'manifest.json'), JSON.stringify({ createdAt, expiresAt, files: [] }));
}

describe('clearGalleries', () => {
  it('deletes galleries older than the cutoff and expired ones, and leaves other files', async () => {
    const data = mkdtempSync(join(tmpdir(), 'gallery-'));
    dirs.push(data);
    const now = Date.now();
    gallery(data, 'a'.repeat(32), now - 10 * DAY);
    gallery(data, 'b'.repeat(32), now - DAY);
    gallery(data, 'c'.repeat(32), now - DAY, now - 1);
    writeFileSync(join(data, 'qris.json'), '{}');
    mkdirSync(join(data, 'blobs'));

    expect(await clearGalleries(data, now - 7 * DAY)).toBe(2);
    expect(existsSync(join(data, 'b'.repeat(32)))).toBe(true);
    expect(await clearGalleries(data)).toBe(1);
    expect(existsSync(join(data, 'qris.json')) && existsSync(join(data, 'blobs'))).toBe(true);
  });
});
