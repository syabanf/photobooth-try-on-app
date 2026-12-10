// Print sizes, printer choice for a booth, and paper counting.

import type { PaperSize, Printer } from './model';

export const PAPER: Record<PaperSize, { label: string; widthMm: number; heightMm: number }> = {
  '2R': { label: '2R · 6,4 × 8,9 cm', widthMm: 64, heightMm: 89 },
  '3R': { label: '3R · 8,9 × 12,7 cm', widthMm: 89, heightMm: 127 },
  '4R': { label: '4R · 10,2 × 15,2 cm', widthMm: 102, heightMm: 152 },
  '5R': { label: '5R · 12,7 × 17,8 cm', widthMm: 127, heightMm: 178 },
  '6R': { label: '6R · 15,2 × 20,3 cm', widthMm: 152, heightMm: 203 },
  '8R': { label: '8R · 20,3 × 25,4 cm', widthMm: 203, heightMm: 254 },
  A4: { label: 'A4 · 21 × 29,7 cm', widthMm: 210, heightMm: 297 },
  A3: { label: 'A3 · 29,7 × 42 cm', widthMm: 297, heightMm: 420 },
  panoramic: { label: 'Panorama · 10,2 × 30,5 cm', widthMm: 102, heightMm: 305 },
  custom: { label: 'Kustom', widthMm: 100, heightMm: 150 },
};

export const PAPER_SIZES = Object.keys(PAPER) as PaperSize[];

export type PaperState = 'ok' | 'low' | 'empty';

export function paperState(printer: Pick<Printer, 'paperLeft' | 'lowThreshold'>): PaperState {
  if (printer.paperLeft <= 0) return 'empty';
  return printer.paperLeft <= printer.lowThreshold ? 'low' : 'ok';
}

/**
 * The printer for a job: it serves the booth (printers can be shared between booths), takes the
 * size, is working, and has paper. Among those, the one with the most paper goes first so the
 * load spreads out.
 */
export function pickPrinter(printers: readonly Printer[], boothId: string, size: PaperSize): Printer | null {
  const ready = printers.filter(
    (printer) => printer.boothIds.includes(boothId) && printer.sizes.includes(size) && printer.status === 'ok' && printer.paperLeft > 0,
  );
  return ready.sort((a, b) => b.paperLeft - a.paperLeft)[0] ?? null;
}

/** Why no printer can take a job, for the operator. */
export function noPrinterReason(printers: readonly Printer[], boothId: string, size: PaperSize): string {
  const mine = printers.filter((printer) => printer.boothIds.includes(boothId));
  if (mine.length === 0) return 'Belum ada printer untuk booth ini.';
  const sized = mine.filter((printer) => printer.sizes.includes(size));
  if (sized.length === 0) return `Tidak ada printer di sini yang menerima ukuran ${size}.`;
  if (sized.every((printer) => printer.status !== 'ok')) return `${sized[0].name}: ${sized[0].error || (sized[0].status === 'offline' ? 'offline' : 'bermasalah')}.`;
  return `Kertas ${sized[0].name} habis.`;
}

/** Counts paper down after a job. DNP printers overwrite this with their own reading. */
export function afterPrint(printer: Printer, sheets: number, date?: string): Printer {
  const next = { ...printer, paperLeft: Math.max(0, printer.paperLeft - sheets) };
  return date ? { ...next, printed: tally(printer.printed, date, sheets) } : next;
}

/** Adds to one day's (or hour's) count, keeping the `keep` most recent keys. */
export function tally(counts: Record<string, number> | undefined, key: string, add: number, keep = 120): Record<string, number> {
  const next = { ...counts, [key]: (counts?.[key] ?? 0) + add };
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => b.localeCompare(a)).slice(0, keep));
}

/** The OS printer a booth record names: the same USB serial first, else the same queue name. */
export function findPrinter<T extends { serial: string; queue: string }>(found: readonly T[], target: { serial?: string; queue?: string }): T | null {
  const serial = target.serial?.trim().toUpperCase();
  return (serial && found.find((entry) => entry.serial.toUpperCase() === serial)) || (target.queue && found.find((entry) => entry.queue === target.queue)) || null;
}
