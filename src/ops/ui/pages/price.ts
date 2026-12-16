// Harga: the one price the booth charges, for one 4R photo, Photobooth Biasa or Photobooth AI alike.
// It is the 4R print price; Photobooth AI adds nothing on top.

import { formDialog } from '../../../dialogs';
import type { PageContext } from '../router';
import { act, money, page, parseAmount, statRow } from '../kit';

export function renderPrice({ ops }: PageContext): HTMLElement {
  const view = page('Harga', 'Harga satu foto 4R yang dibayar tamu lewat QRIS, untuk Photobooth Biasa dan Photobooth AI.');
  const price = ops.state.printPrices.find((entry) => entry.size === '4R')?.price ?? 0;
  view.actions.append(
    act('Ubah harga', 'btn btn-primary', () =>
      formDialog({
        title: 'Harga per foto',
        submitLabel: 'Simpan',
        fields: [{ name: 'price', label: 'Harga (Rp)', value: String(price || ''), type: 'number' }],
        async submit(values) {
          const next = parseAmount(String(values.price));
          if (next <= 0) throw new Error('Isi harga.');
          ops.edit('settings.manage', 'print.save', `Harga per foto menjadi ${money(next)}.`, (draft) => {
            draft.printPrices = [...draft.printPrices.filter((entry) => entry.size !== '4R'), { size: '4R', price: next }];
          });
          if (ops.state.settings.presetPrice) ops.savePresetPrice(0);
        },
      }), 'edit'),
  );
  view.body.append(statRow([{ label: 'Harga per foto', value: price ? money(price) : 'Belum diatur', hint: '1 foto 4R, cetak + download QR' }]));
  return view.root;
}
