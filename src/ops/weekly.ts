// The owner's weekly summary: last week's sales against the week before, what guests chose, the
// printers and booths, and the QR pages. One builder, read on screen, printed, or copied as text.

import { formatRupiah } from './cart';
import type { Digital, Marketing, PrinterRow, Totals, UptimeRow } from './insights';

export interface WeeklyInput {
  business: string;
  from: string;
  to: string;
  now: Totals;
  was: Totals;
  marketing: Marketing;
  printers: readonly PrinterRow[];
  uptime: readonly (UptimeRow & { name: string })[];
  /** Null when the booth server could not answer. */
  digital: Digital | null;
}

export interface WeeklySection {
  title: string;
  rows: [string, string][];
}

const count = (n: number) => n.toLocaleString('id-ID');

/** "+12%" or "-5%" against last week, or "baru" when last week had none. */
function trend(now: number, was: number): string {
  if (!was) return now ? 'baru' : 'sama';
  const change = Math.round(((now - was) / was) * 100);
  return `${change > 0 ? '+' : ''}${change}%`;
}

export function weeklyDigest(input: WeeklyInput): WeeklySection[] {
  const { now, was, marketing } = input;
  const share = (key: string, slices: Marketing['mix']) => `${slices.find((slice) => slice.key === key)?.share ?? 0}%`;
  const sections: WeeklySection[] = [
    {
      title: 'Penjualan',
      rows: [
        ['Pendapatan bersih', `${formatRupiah(now.net)} (${trend(now.net, was.net)})`],
        ['Transaksi lunas', `${count(now.orders)} (${trend(now.orders, was.orders)})`],
        ['Rata-rata per transaksi', formatRupiah(now.average)],
        ['Diskon dan refund', formatRupiah(now.discount + now.refunds)],
      ],
    },
    {
      title: 'Pilihan tamu',
      rows: [
        ['Memilih cetak', `${marketing.printRate}%`],
        ['Lewat booth atau kiosk', share('booth', marketing.channels)],
        ['Pakai voucher atau promo', share('promo', marketing.promo)],
        ['Email tamu di transaksi', count(marketing.emails)],
      ],
    },
  ];
  if (input.digital) {
    sections.push({
      title: 'Foto digital',
      rows: [
        ['Halaman QR dibuat', count(input.digital.published)],
        ['Dibuka tamu', `${input.digital.openRate}%`],
        ['Foto diunduh', count(input.digital.downloads)],
        ['Email baru (setuju promo)', count(input.digital.contacts)],
      ],
    });
  }
  if (input.printers.length) {
    sections.push({
      title: 'Printer',
      rows: input.printers.map((row) => [
        row.name,
        `${count(row.sheets)} lembar, ${count(row.failed)} gagal, ${row.daysLeft === null ? 'sisa kertas ' + count(row.paperLeft) : `kertas habis dalam ${count(row.daysLeft)} hari`}`,
      ]),
    });
  }
  const seen = input.uptime.filter((row) => row.days > 0);
  if (seen.length) {
    sections.push({ title: 'Booth online', rows: seen.map((row) => [row.name, `${row.uptime}% online, ${count(row.gaps)} jam putus`]) });
  }
  return sections;
}

/** The same summary as plain text, for a chat message or an email body. */
export function digestText(input: Pick<WeeklyInput, 'business' | 'from' | 'to'>, sections: readonly WeeklySection[]): string {
  const head = `Ringkasan mingguan ${input.business}, ${input.from} s.d. ${input.to}`;
  return [head, ...sections.map((section) => [`\n${section.title}`, ...section.rows.map(([label, value]) => `- ${label}: ${value}`)].join('\n'))].join('\n');
}
