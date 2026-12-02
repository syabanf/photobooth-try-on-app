// Customer photo links: the booth uploads a finished session to /api/gallery/<token>, and a phone
// on the same network opens it through the random token. Shared by `pnpm serve` and the Vite dev
// server. Uploads come only from the booth (fromBoothNetwork); downloads need the token.
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fromBoothNetwork, privateIPv4 } from './booth-only.mjs';

/** The booth makes every gallery token from a UUID: 32 hex characters, 128 random bits. */
const tokenPattern = /^[a-f0-9]{32}$/;
const filePattern = /^[a-zA-Z0-9-]{1,80}$/;
const maxUpload = 100 * 1024 * 1024;
const dayMs = 86_400_000;

/** This computer's address on the local network, preferring a private LAN over VPN addresses. */
export function localAddress() {
  const addresses = Object.values(networkInterfaces()).flat().filter((entry) => entry?.family === 'IPv4' && !entry.internal).map((entry) => entry.address);
  return addresses.find((address) => privateIPv4(address)) ?? addresses[0] ?? '127.0.0.1';
}

async function bytes(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Upload is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Handles /connection-test, /api/delivery-config and /api/gallery/...; resolves false for any other
 * request. `headers` go on every response (the production server's security headers).
 */
export const photoGallery = ({ data, publicOrigin, headers = {} }) => {
  const send = (res, status, body) => {
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
    return true;
  };

  return async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/connection-test' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><html lang="id"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Koneksi booth</title><body style="font:18px system-ui;max-width:32rem;margin:12vh auto;padding:1.5rem"><h1>Ponsel terhubung</h1><p>Ponsel ini bisa menjangkau server foto booth. Kembali ke booth untuk memulai sesi.</p></body></html>');
      return true;
    }
    if (url.pathname === '/api/delivery-config' && req.method === 'GET') return send(res, 200, { publicOrigin });
    const match = /^\/api\/gallery\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) return false;

    const [, token, fileId] = match;
    if (!tokenPattern.test(token) || (fileId && !filePattern.test(fileId))) return send(res, 404, { error: 'Not found' });
    const folder = join(data, token);
    if (req.method === 'PUT' || req.method === 'POST') {
      if (!fromBoothNetwork(req)) return send(res, 403, { error: 'Uploads must come from the booth computer.' });
      await mkdir(folder, { recursive: true, mode: 0o700 });
      if (req.method === 'PUT' && fileId) {
        const type = String(req.headers['content-type'] || '');
        if (!/^(image\/(png|jpeg|gif)|video\/(webm|mp4))$/.test(type)) return send(res, 415, { error: 'Unsupported file type.' });
        const body = await bytes(req, maxUpload);
        await writeFile(join(folder, fileId), body, { mode: 0o600 });
        await writeFile(join(folder, `${fileId}.type`), type, { mode: 0o600 });
        return send(res, 201, { ok: true });
      }
      if (req.method === 'POST' && !fileId) {
        const manifest = JSON.parse((await bytes(req, 16_384)).toString());
        if (!Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 30 ||
            manifest.files.some((file) => !filePattern.test(file.id) || !filePattern.test(file.kind) || !existsSync(join(folder, file.id)))) {
          return send(res, 400, { error: 'Invalid gallery.' });
        }
        const retentionDays = Number(manifest.retentionDays);
        if (!Number.isSafeInteger(retentionDays) || retentionDays < 0 || retentionDays > 3650) return send(res, 400, { error: 'Invalid retention period.' });
        const safe = { brand: String(manifest.brand || '').slice(0, 100), files: manifest.files.map(({ id, kind }) => ({ id, kind })), createdAt: Date.now(), expiresAt: retentionDays ? Date.now() + retentionDays * dayMs : null };
        await writeFile(join(folder, 'manifest.json'), JSON.stringify(safe), { mode: 0o600 });
        return send(res, 201, { ok: true });
      }
    }
    if (req.method === 'GET') {
      if (!existsSync(join(folder, 'manifest.json'))) return send(res, 404, { error: 'Gallery not found.' });
      const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
      if (manifest.expiresAt && manifest.expiresAt <= Date.now()) return send(res, 410, { error: 'These photos have expired.' });
      if (!fileId) return send(res, 200, manifest);
      if (!manifest.files.some((file) => file.id === fileId)) return send(res, 404, { error: 'File not found.' });
      res.writeHead(200, { ...headers, 'Content-Type': await readFile(join(folder, `${fileId}.type`), 'utf8'), 'Cache-Control': 'private, max-age=3600' });
      createReadStream(join(folder, fileId)).pipe(res);
      return true;
    }
    return send(res, 405, { error: 'Method not allowed.' });
  };
};
