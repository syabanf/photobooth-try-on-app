// Staff assistance. A guest taps Bantuan Petugas, or the booth hits an error, and a request waits
// for staff; one person takes it, marks it handled and closes it. Every function returns a new
// list and leaves its input alone.

import type { HelpCategory, HelpRequest, HelpStatus } from './model';

export const HELP_CATEGORIES: Record<HelpCategory, string> = {
  screen: 'Layar tidak merespons',
  payment: 'Masalah pembayaran',
  photo: 'Masalah foto atau kamera',
  print: 'Foto tidak tercetak',
};

export const HELP_STATUS: Record<HelpStatus, string> = { waiting: 'Menunggu', handling: 'Ditangani', done: 'Selesai' };

export interface NewHelp {
  boothId: string | null;
  branchId: string | null;
  category: HelpCategory;
  screen: string;
  orderId: string | null;
  detail: string;
}

/** The booth's open request of this kind: a second tap or a repeated error never piles up. */
export function openHelp(helps: readonly HelpRequest[], boothId: string | null, category: HelpCategory): HelpRequest | undefined {
  return helps.find((help) => help.boothId === boothId && help.category === category && help.status !== 'done');
}

/** Adds a waiting request, or returns the list as is when the booth already has one open of that kind. */
export function requestHelp(helps: readonly HelpRequest[], input: NewHelp, id: string, now: number): { helps: HelpRequest[]; help: HelpRequest } {
  const open = openHelp(helps, input.boothId, input.category);
  if (open) return { helps: [...helps], help: open };
  const help: HelpRequest = { id, at: now, ...input, status: 'waiting', staffId: null, history: [{ at: now, staffId: null, status: 'waiting' }] };
  return { helps: [help, ...helps], help };
}

const NEXT: Record<HelpStatus, HelpStatus | null> = { waiting: 'handling', handling: 'done', done: null };

/** Moves a request one step: waiting to handling (taken by staffId), handling to done. */
export function advanceHelp(helps: readonly HelpRequest[], id: string, staffId: string, now: number): HelpRequest[] {
  const help = helps.find((entry) => entry.id === id);
  if (!help) throw new Error('Permintaan bantuan tidak ditemukan.');
  const status = NEXT[help.status];
  if (!status) throw new Error('Permintaan ini sudah selesai.');
  if (help.status === 'handling' && help.staffId !== staffId) throw new Error('Permintaan ini sedang ditangani petugas lain.');
  const moved: HelpRequest = { ...help, status, staffId, history: [...help.history, { at: now, staffId, status }] };
  return helps.map((entry) => (entry.id === id ? moved : entry));
}
