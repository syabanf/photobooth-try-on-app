// Akun AI: the OpenAI account Edit AI runs on. Staff paste a key, pick the image model and quality,
// and test the key. The server keeps the key in a file on the booth computer and only ever shows its
// last four characters back.

import { call } from '../../../account/server-backend';
import { formDialog } from '../../../dialogs';
import type { PageContext } from '../router';
import { act, badge, dateTime, el, notice } from '../kit';
import { contentPage } from './content';

/** What GET /api/ai/config answers (scripts/ai-config.mjs): everything but the key itself. */
interface AiConfigView {
  source: 'saved' | 'env' | null;
  model: string;
  quality: 'low' | 'medium' | 'high';
  updatedAt: number | null;
  updatedBy: string | null;
  hasKey: boolean;
  keyHint: string;
}

const QUALITY_LABELS: Record<AiConfigView['quality'], string> = { low: 'Rendah (paling murah)', medium: 'Sedang', high: 'Tinggi (paling mahal)' };
const SOURCE_LABELS = { saved: 'Disimpan lewat halaman ini', env: 'Dari file .env komputer booth' } as const;

/** The models the last test found, kept so the edit form can offer them. */
let found: string[] = [];

function editConfig(config: AiConfigView, done: () => void): void {
  const models = [...new Set([config.model, ...found, 'gpt-image-2'])];
  formDialog({
    title: 'Atur akun AI',
    description: 'Key disimpan di komputer booth dan tidak pernah tampil lagi. Kosongkan key untuk memakai yang sekarang.',
    submitLabel: 'Simpan',
    fields: [
      { name: 'apiKey', label: 'Key OpenAI', value: '', type: 'password', placeholder: config.hasKey ? `Tersimpan ${config.keyHint}` : 'sk-proj-…', hint: 'Buat di platform.openai.com → API keys.' },
      { name: 'model', label: 'Model gambar', value: config.model, options: models.map((model) => ({ value: model, label: model })) },
      { name: 'quality', label: 'Kualitas', value: config.quality, options: (Object.keys(QUALITY_LABELS) as AiConfigView['quality'][]).map((value) => ({ value, label: QUALITY_LABELS[value] })) },
    ],
    async submit(values) {
      await call('/api/ai/config', { method: 'PUT', body: { apiKey: String(values.apiKey), model: String(values.model), quality: String(values.quality) } });
      notice('Akun AI disimpan.', 'ok');
      done();
    },
  });
}

export function renderAiAccount(context: PageContext): HTMLElement {
  const { redraw } = context;
  const root = contentPage(context, 'aiAccount', 'Akun OpenAI yang dipakai Edit AI untuk mengganti latar dan me-retouch foto. Tiap foto yang diproses memakai kredit akun ini.');
  const body = el('div', 'account-card');
  body.append(el('p', 'card-desc', 'Memuat…'));
  root.body.append(body);

  void call<AiConfigView>('/api/ai/config').then(
    (config) => {
      root.actions.append(
        act(config.hasKey ? 'Ubah' : 'Pasang key', 'btn btn-primary', () => editConfig(config, redraw), 'key'),
      );

      const status = el('div', 'account-who');
      status.append(config.hasKey ? badge(`Key terpasang ${config.keyHint}`, 'ok') : badge('Belum ada key: Edit AI tidak bisa dipakai', 'warn'));

      const details = el('dl', 'account-details');
      for (const [label, value] of [
        ['Sumber key', config.source ? SOURCE_LABELS[config.source] : '—'],
        ['Model gambar', config.model],
        ['Kualitas', QUALITY_LABELS[config.quality]],
        ['Terakhir diubah', config.updatedAt ? `${dateTime(config.updatedAt)} oleh ${config.updatedBy}` : '—'],
      ]) details.append(el('dt', '', label), el('dd', '', value));

      const result = el('p', 'card-desc');
      const actions = el('div', 'page-actions');
      if (config.hasKey) {
        actions.append(
          act('Tes key', 'btn btn-outline', async () => {
            result.textContent = 'Mengecek ke OpenAI…';
            const test = await call<{ ok: boolean; message: string; models: string[]; modelReady: boolean }>('/api/ai/test', { method: 'POST', body: {} });
            found = test.models;
            result.textContent = !test.ok ? test.message : test.modelReady ? `${test.message} Model ${config.model} tersedia.` : `${test.message} Tapi model ${config.model} tidak tersedia; pilih salah satu: ${test.models.join(', ') || 'tidak ada model gambar'}.`;
          }, 'refresh'),
        );
        if (config.source === 'saved')
          actions.append(
            act('Hapus key', 'btn btn-ghost', async () => {
              await call('/api/ai/config/key', { method: 'DELETE' });
              notice('Key dihapus dari komputer booth.', 'ok');
              redraw();
            }, 'trash'),
          );
      }
      body.replaceChildren(status, details, actions, result);
    },
    (error) => body.replaceChildren(el('p', 'callout', (error as Error).message)),
  );
  return root.root;
}
