// The local AI server (dusbam-face-generate) every AI on the booth goes to. Staff set its address on
// Data wajah CCTV; it lives in <data>/ai.json on the booth computer (mode 0600), never in the
// business document every device downloads. Without a saved address the booth uses FACEGEN_URL and
// FACEGEN_TOKEN from .env.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const fileOf = (dataDir) => join(dataDir, 'ai.json');

function saved(dataDir) {
  try {
    return JSON.parse(readFileSync(fileOf(dataDir), 'utf8'));
  } catch {
    return {};
  }
}

/** The server the booth calls: the saved address, else the environment's. */
export function readAiConfig(dataDir, env = process.env) {
  const file = saved(dataDir);
  if (file.url) return { url: file.url, token: file.token || '', source: 'saved', updatedAt: file.updatedAt ?? null, updatedBy: file.updatedBy ?? null };
  const url = env.FACEGEN_URL || '';
  return { url, token: url ? env.FACEGEN_TOKEN || '' : '', source: url ? 'env' : null, updatedAt: null, updatedBy: null };
}

/** What a page may see: everything except the token. */
export function aiConfigView(dataDir, env = process.env) {
  const { token, ...rest } = readAiConfig(dataDir, env);
  return { ...rest, hasToken: Boolean(token) };
}

/** Saves the address. A token of undefined keeps the saved one, '' removes it; an empty url goes back to .env. */
export async function writeAiConfig(dataDir, { url, token }, by) {
  const before = saved(dataDir);
  const next = url ? { url, token: token === undefined ? before.token : token, updatedAt: Date.now(), updatedBy: by } : {};
  next.stream = before.stream;
  if (!next.token) delete next.token;
  await mkdir(dataDir, { recursive: true });
  await writeFile(fileOf(dataDir), JSON.stringify(next, null, 2), { mode: 0o600 });
  return aiConfigView(dataDir);
}

/** The CCTV stream staff started, kept so the booth can start it again; null when they stopped it. */
export function savedStream(dataDir) {
  return saved(dataDir).stream ?? null;
}

/** Keeps or forgets the stream. Its address carries the camera password, so the file stays 0600. */
export async function writeStream(dataDir, stream) {
  const next = { ...saved(dataDir), stream: stream ?? undefined };
  await mkdir(dataDir, { recursive: true });
  await writeFile(fileOf(dataDir), JSON.stringify(next, null, 2), { mode: 0o600 });
}
