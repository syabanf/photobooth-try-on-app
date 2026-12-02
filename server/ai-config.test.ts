import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { aiConfigView, readAiConfig, writeAiConfig } from '../scripts/ai-config.mjs';

const dirs: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-config-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe('Akun AI config', () => {
  it('keeps the key on disk and shows only its last four characters', async () => {
    const dir = fresh();
    const view = await writeAiConfig(dir, { apiKey: 'sk-test-abcdefghijklmnopqrstuvwxyz1234', model: 'gpt-image-2', quality: 'high' }, 'Rizky');
    expect(view).toMatchObject({ hasKey: true, keyHint: '…1234', source: 'saved', model: 'gpt-image-2', quality: 'high', updatedBy: 'Rizky' });
    expect(JSON.stringify(view)).not.toContain('abcdefgh');
    expect(readAiConfig(dir).apiKey).toBe('sk-test-abcdefghijklmnopqrstuvwxyz1234');
    expect(statSync(join(dir, 'ai.json')).mode & 0o777).toBe(0o600);
  });

  it('keeps the saved key when a change leaves it empty, and removes it on request', async () => {
    const dir = fresh();
    await writeAiConfig(dir, { apiKey: 'sk-test-abcdefghijklmnopqrstuvwxyz1234' }, 'Rizky');
    await writeAiConfig(dir, { quality: 'low' }, 'Rizky');
    expect(readAiConfig(dir)).toMatchObject({ apiKey: 'sk-test-abcdefghijklmnopqrstuvwxyz1234', quality: 'low' });
    await writeAiConfig(dir, { apiKey: null }, 'Rizky');
    expect(aiConfigView(dir).source).not.toBe('saved');
  });
});
