// Customer photo links: the booth uploads a finished session to /api/gallery/<token>, and a phone
// on the same network opens it through the random token. Shared by `pnpm serve` and the Vite dev
// server. Uploads come only from the booth (fromBoothNetwork); downloads need the token.
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fromBoothNetwork, privateIPv4 } from './booth-only.mjs';

/** The booth makes every gallery token from a UUID: 32 hex characters, 128 random bits. */
const tokenPattern = /^[a-f0-9]{32}$/;
const filePattern = /^[a-zA-Z0-9-]{1,80}$/;
const maxUpload = 100 * 1024 * 1024;
const dayMs = 86_400_000;
const emailPattern = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const EVENTS = { open: 'opens', download: 'downloads', share: 'shares' };

/**
 * What guests do with their photos, by gallery token, in <data>/gallery-stats.json: when the
 * booth published it, which booth and Edit AI place, how often the QR page opened, the downloads and
 * shares, and how many guests left an email they agreed to receive promos at. It outlives the
 * photos, so reports still count a gallery after it expires. Writes queue one behind another.
 */
export function galleryStats(data) {
  const file = join(data, 'gallery-stats.json');
  let queue = Promise.resolve();
  const read = async () => (existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {});
  const change = (edit) => (queue = queue.then(async () => {
    const all = await read();
    await edit(all);
    await writeFile(file, JSON.stringify(all), { mode: 0o600 });
  }).catch((error) => console.warn('Gallery stats not saved', error)));
  return {
    read,
    published: (token, entry) => change((all) => (all[token] = { opens: 0, downloads: 0, shares: 0, contacts: 0, ...all[token], ...entry })),
    count: (token, field) => change((all) => {
      if (all[token] && all[token][field] < 10_000) all[token][field] += 1;
    }),
    contact: (token, email) => change((all) => {
      if (all[token]) all[token].contacts += 1;
      const list = join(data, 'contacts.jsonl');
      return writeFile(list, `${JSON.stringify({ at: Date.now(), email, boothId: all[token]?.boothId ?? '' })}\n`, { flag: 'a', mode: 0o600 });
    }),
  };
}

/** Guests who agreed to receive promos, oldest first, from <data>/contacts.jsonl. */
export async function galleryContacts(data) {
  const file = join(data, 'contacts.jsonl');
  if (!existsSync(file)) return [];
  return (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/**
 * Deletes guests' softcopy folders made before `before` (every one by default), and any whose link
 * has expired. The stats in gallery-stats.json stay, so reports still count them. Returns how many went.
 */
export async function clearGalleries(data, before = Infinity) {
  const now = Date.now();
  let deleted = 0;
  for (const token of existsSync(data) ? await readdir(data) : []) {
    if (!tokenPattern.test(token)) continue;
    const manifest = await readFile(join(data, token, 'manifest.json'), 'utf8').then(JSON.parse, () => ({}));
    const made = manifest.createdAt ?? 0;
    if (made >= before && !(manifest.expiresAt && manifest.expiresAt <= now)) continue;
    await rm(join(data, token), { recursive: true, force: true });
    deleted += 1;
  }
  return deleted;
}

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
  const stats = galleryStats(data);
  // Expired links answer 410 anyway; their photos go from the disk every hour.
  const purge = () => clearGalleries(data, 0).catch((error) => console.warn('Expired galleries not deleted', error?.message));
  void purge();
  setInterval(purge, 3_600_000).unref?.();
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
    // The guest's phone reports what it did: opened the page, downloaded or shared a file, or left an email.
    const track = /^\/api\/gallery-track\/([^/]+)$/.exec(url.pathname);
    if (track && req.method === 'POST') {
      if (!tokenPattern.test(track[1]) || !existsSync(join(data, track[1], 'manifest.json'))) return send(res, 404, { error: 'Not found' });
      const body = JSON.parse((await bytes(req, 1024)).toString() || '{}');
      if (EVENTS[body.type]) await stats.count(track[1], EVENTS[body.type]);
      else if (body.type === 'contact') {
        const email = String(body.email || '').trim().toLowerCase();
        if (!emailPattern.test(email) || email.length > 254) return send(res, 400, { error: 'Email tidak valid.' });
        if (body.consent !== true) return send(res, 400, { error: 'Centang persetujuan dulu.' });
        await stats.contact(track[1], email);
      } else return send(res, 400, { error: 'Unknown event.' });
      return send(res, 200, { ok: true });
    }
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
        const tag = (value) => (filePattern.test(String(value ?? '')) ? String(value) : '');
        await stats.published(token, { at: safe.createdAt, boothId: tag(manifest.boothId), aiPlace: tag(manifest.aiPlace), kinds: safe.files.map((file) => file.kind) });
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
