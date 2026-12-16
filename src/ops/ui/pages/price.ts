// Harga: what a guest pays for one 4R photo, one price for Photobooth Biasa and one for Photobooth AI.
// Biasa is the 4R print price. An AI order carries the same print line plus the AI preset line, so
// the AI price is saved as the print price plus presetPrice.

import { formDialog } from '../../../dialogs';
import type { PageContext } from '../router';
import { act, money, page, parseAmount, statRow } from '../kit';

export function renderPrice({ ops }: PageContext): HTMLElement {
  const view = page('Harga', 'Harga satu foto 4R yang dibayar tamu lewat QRIS. Photobooth Biasa dan Photobooth AI punya harga sendiri.');
  const biasa = ops.state.printPrices.find((entry) => entry.size === '4R')?.price ?? 0;
  const ai = biasa + ops.state.settings.presetPrice;
  view.actions.append(
    act('Ubah harga', 'btn btn-primary', () =>
      formDialog({
        title: 'Harga per foto',
        submitLabel: 'Simpan',
        fields: [
          { name: 'biasa', label: 'Photobooth Biasa (Rp)', value: String(biasa || ''), type: 'number' },
          { name: 'ai', label: 'Photobooth AI (Rp)', value: String(ai || ''), type: 'number', hint: 'Tidak boleh lebih murah dari Photobooth Biasa.' },
        ],
        async submit(values) {
          const nextBiasa = parseAmount(String(values.biasa));
          const nextAi = parseAmount(String(values.ai));
          if (nextBiasa <= 0 || nextAi <= 0) throw new Error('Isi kedua harga.');
          if (nextAi < nextBiasa) throw new Error('Harga Photobooth AI tidak boleh lebih murah dari Photobooth Biasa.');
          ops.edit('settings.manage', 'print.save', `Harga Photobooth Biasa ${money(nextBiasa)}, Photobooth AI ${money(nextAi)}.`, (draft) => {
            draft.printPrices = [...draft.printPrices.filter((entry) => entry.size !== '4R'), { size: '4R', price: nextBiasa }];
          });
          if (ops.state.settings.presetPrice !== nextAi - nextBiasa) ops.savePresetPrice(nextAi - nextBiasa);
        },
      }), 'edit'),
  );
  view.body.append(
    statRow([
      { label: 'Photobooth Biasa', value: biasa ? money(biasa) : 'Belum diatur', hint: '1 foto 4R, cetak + download QR' },
      { label: 'Photobooth AI', value: biasa ? money(ai) : 'Belum diatur', hint: '1 foto 4R dengan wajah dari CCTV, cetak + download QR' },
    ]),
  );
  return view.root;
}
