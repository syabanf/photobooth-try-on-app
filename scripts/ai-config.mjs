// The AI account for Edit AI: the OpenAI key, image model and quality. Staff set them on Akun AI;
// they live in <data>/ai.json on the booth computer (mode 0600), never in the business document
// every device downloads. Without a saved key the server falls back to OPENAI_API_KEY.
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const QUALITIES = ['low', 'medium', 'high'];
export const DEFAULT_MODEL = 'gpt-image-2';

const fileOf = (dataDir) => join(dataDir, 'ai.json');

function saved(dataDir) {
  try {
    return JSON.parse(readFileSync(fileOf(dataDir), 'utf8'));
  } catch {
    return {};
  }
}

/** The settings Edit AI runs with: the saved ones, then the environment, then the defaults. */
export function readAiConfig(dataDir) {
  const file = saved(dataDir);
  const apiKey = file.apiKey || process.env.OPENAI_API_KEY || '';
  return {
    apiKey,
    source: file.apiKey ? 'saved' : apiKey ? 'env' : null,
    model: file.model || process.env.OPENAI_IMAGE_MODEL || DEFAULT_MODEL,
    quality: QUALITIES.includes(file.quality) ? file.quality : process.env.OPENAI_IMAGE_QUALITY || 'medium',
    updatedAt: file.updatedAt ?? null,
    updatedBy: file.updatedBy ?? null,
  };
}

/** What a page may see: everything except the key, which shows as its last four characters. */
export function aiConfigView(dataDir) {
  const { apiKey, ...rest } = readAiConfig(dataDir);
  return { ...rest, hasKey: Boolean(apiKey), keyHint: apiKey ? `…${apiKey.slice(-4)}` : '' };
}

/** Saves changes; an apiKey of null removes the saved key, undefined keeps it. */
export async function writeAiConfig(dataDir, { apiKey, model, quality }, by) {
  const next = { ...saved(dataDir), updatedAt: Date.now(), updatedBy: by };
  if (apiKey === null) delete next.apiKey;
  else if (apiKey) next.apiKey = apiKey;
  if (model) next.model = model;
  if (QUALITIES.includes(quality)) next.quality = quality;
  await mkdir(dataDir, { recursive: true });
  await writeFile(fileOf(dataDir), JSON.stringify(next, null, 2), { mode: 0o600 });
  return aiConfigView(dataDir);
}
