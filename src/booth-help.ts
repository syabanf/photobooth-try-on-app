// Bantuan Petugas on the guest screens. Below the problems sits a short FAQ, for guests who only
// need an answer. The guest picks what went wrong; the booth saves a help
// request that staff see on /admin, and the dialog follows it from waiting to handled. Nothing
// here touches the run: the photos, the payment and the step stay where they were. The booth also
// asks on its own when the printer or the camera fails.

import { MAX_RETAKES } from './booth-panel';
import { openDialog, type DialogHandle } from './dialogs';
import { el } from './dom';
import { HELP_CATEGORIES } from './ops/help';
import type { HelpCategory, HelpRequest } from './ops/model';
import type { Ops } from './ops/ops';
import { icon, type IconName } from './icons';

export interface HelpSource {
  /** The booth's business records, or null while they are not connected. */
  sales(): { ops: Ops; boothId: string } | null;
  /** The guest screen now showing, in words. */
  screen(): string;
  orderId(): string | null;
  /** What the booth knows: printer, camera, the last error. */
  detail(): string;
}

const CATEGORY_ICONS: Record<HelpCategory, IconName> = { screen: 'hand', payment: 'qr', photo: 'camera', print: 'printer' };
const CALL_NEAREST = 'Panggil petugas terdekat, ya.';

/** What guests ask most, answered without calling anyone. */
const faq = (retentionDays: number): [question: string, answer: string][] => [
  ['Sudah bayar, tapi layar belum lanjut?', 'Tunggu sebentar, booth mengecek pembayaran setiap beberapa detik. Kalau masih belum lanjut, jangan bayar lagi. Pilih Masalah pembayaran di atas dan tunjukkan bukti bayarmu ke petugas.'],
  ['Bisa ulangi foto?', `Bisa, sampai ${MAX_RETAKES} kali tanpa bayar lagi. Ketuk Ulangi foto setelah sesi selesai, sebelum fotomu dicetak.`],
  ['Bagaimana cara download fotonya?', `Scan QR di layar Selesai dengan kamera ponsel. Link-nya berlaku ${retentionDays} hari.`],
  ['Fotonya tidak keluar dari printer?', 'Cetak satu lembar butuh sekitar 15 detik. Kalau layar menulis foto belum tercetak, ketuk Cetak ulang atau pilih Foto tidak tercetak di atas.'],
  ['Bisa ganti latar dengan AI?', 'Ketuk Edit AI di layar Pilih frame, kalau tombolnya ada. AI memakai wajahmu dan menggambar badan serta bajunya baru. Tiap foto butuh 20 sampai 60 detik.'],
];

/** Saves a request and resolves once the server holds it. Throws when it could not be sent. */
async function send(source: HelpSource, category: HelpCategory, detail = ''): Promise<HelpRequest> {
  const sales = source.sales();
  if (!sales) throw new Error('Booth belum tersambung ke server.');
  const { ops, boothId } = sales;
  const help = ops.askForHelp({
    boothId,
    branchId: ops.branchOf(boothId),
    category,
    screen: source.screen(),
    orderId: source.orderId(),
    detail: [detail, source.detail()].filter(Boolean).join(' · '),
  });
  await ops.saved();
  return help;
}

/** Wires the Bantuan Petugas button. Returns `ask`, which the booth calls when it hits an error. */
export function mountBoothHelp(button: HTMLButtonElement, source: HelpSource): { ask(category: HelpCategory, detail: string): void } {
  let dialog: DialogHandle | null = null;
  let stop = () => {};

  const close = () => {
    stop();
    dialog?.close();
    dialog = null;
  };

  /** The dialog's body for a sent request, redrawn as staff take it and close it. */
  const follow = (body: HTMLElement, id: string) => {
    const sales = source.sales();
    const draw = () => {
      const help = sales?.ops.state.helps.find((entry) => entry.id === id);
      const staff = help?.staffId ? sales?.ops.state.staff.find((person) => person.id === help.staffId)?.name : null;
      const [title, line] =
        help?.status === 'handling'
          ? ['Sedang ditangani', `${staff ?? 'Petugas'} sedang menuju ke booth.`]
          : help?.status === 'done'
            ? ['Sudah selesai', 'Petugas menandai bantuan ini selesai. Silakan lanjutkan.']
            : ['Permintaan terkirim', 'Petugas segera datang. Fotomu dan pembayaranmu tetap aman.'];
      const mark = el('span', 'booth-help-mark');
      mark.append(icon(help && help.status !== 'waiting' ? 'ok' : 'clock'));
      body.replaceChildren(mark, el('strong', 'booth-help-title', title), el('p', 'booth-help-line', line));
    };
    draw();
    if (sales) stop = sales.ops.store.subscribe(draw);
  };

  const open = () => {
    close();
    const body = el('div', 'booth-help-body');
    const options = el('div', 'booth-help-options');
    for (const category of Object.keys(HELP_CATEGORIES) as HelpCategory[]) {
      const option = el('button', 'booth-help-option');
      option.type = 'button';
      option.append(icon(CATEGORY_ICONS[category]), el('span', '', HELP_CATEGORIES[category]));
      option.addEventListener('click', async () => {
        for (const other of options.querySelectorAll('button')) other.disabled = true;
        try {
          const help = await send(source, category);
          follow(body, help.id);
        } catch (error) {
          console.error(error);
          body.replaceChildren(el('strong', 'booth-help-title', 'Permintaan belum terkirim'), el('p', 'booth-help-line', CALL_NEAREST));
        }
      });
      options.append(option);
    }
    const questions = el('div', 'booth-help-faq');
    questions.append(el('strong', 'booth-help-faq-title', 'Pertanyaan yang sering ditanya'));
    for (const [question, answer] of faq(source.sales()?.ops.state.settings.retentionDays ?? 30)) {
      const item = el('details', 'booth-help-faq-item');
      // One shared name, so opening an answer closes the last one.
      item.name = 'booth-faq';
      item.append(el('summary', '', question), el('p', '', answer));
      questions.append(item);
    }
    body.append(options, questions);
    const done = el('button', 'btn btn-outline booth-back', 'Tutup');
    done.type = 'button';
    done.addEventListener('click', close);
    dialog = openDialog({ title: 'Butuh bantuan?', description: 'Pilih kendalanya dan petugas akan datang, atau baca jawaban di bawah.', body: [body], footer: [done] });
    dialog.root.classList.add('booth-help-dialog');
    // The dialog's own close button and backdrop end the follow-up too.
    for (const closer of dialog.root.querySelectorAll('[data-close]')) closer.addEventListener('click', () => stop());
  };

  button.addEventListener('click', open);
  return {
    ask(category, detail) {
      // An error on page load can come before the records connect: wait up to a minute for them.
      const attempt = (tries: number) => {
        if (!source.sales() && tries < 30) return void setTimeout(() => attempt(tries + 1), 2_000);
        send(source, category, detail).catch((error) => console.error('Help request not sent', error));
      };
      attempt(0);
    },
  };
}
