// Notifikasi: what needs staff now, newest first. Guests calling for help and the booth's open
// alerts (printer, paper, camera, a booth gone quiet), then the last ones already handled. The bell
// in the top bar counts the open ones and opens this page.

import { HELP_CATEGORIES, HELP_STATUS } from '../../help';
import { ALERT_LABELS, type OpsState } from '../../model';
import type { Ops } from '../../ops';
import type { PageContext } from '../router';
import { badge, dateTime, page, table } from '../kit';
import type { View } from '../../../ui';

interface Item {
  at: number;
  open: boolean;
  kind: string;
  text: string;
  status: string;
  view: View;
}

/** Help calls still waiting or in hand, plus alerts not yet resolved: the bell's number. */
export function openCount(state: OpsState): number {
  return state.helps.filter((help) => help.status !== 'done').length + state.alerts.filter((alert) => !alert.resolvedAt).length;
}

function items(ops: Ops): Item[] {
  const { state } = ops;
  const helps = state.helps.map((help): Item => ({
    at: help.at,
    open: help.status !== 'done',
    kind: 'Panggilan petugas',
    text: `${ops.boothName(help.boothId)}: ${HELP_CATEGORIES[help.category]}${help.screen ? ` (layar ${help.screen})` : ''}`,
    status: HELP_STATUS[help.status],
    view: 'help',
  }));
  const alerts = state.alerts.map((alert): Item => ({
    at: alert.openedAt,
    open: !alert.resolvedAt,
    kind: ALERT_LABELS[alert.kind],
    text: alert.message,
    status: alert.resolvedAt ? 'Selesai' : 'Terbuka',
    view: 'devices',
  }));
  return [...helps, ...alerts].sort((a, b) => Number(b.open) - Number(a.open) || b.at - a.at).slice(0, 100);
}

export function renderInbox({ ops, nav }: PageContext): HTMLElement {
  const view = page('Notifikasi', 'Panggilan petugas dari tamu dan peringatan alat. Yang masih terbuka di atas. Klik baris untuk menanganinya.');
  view.body.append(
    table<Item>(
      [
        { label: 'Waktu', cell: (item) => dateTime(item.at) },
        { label: 'Jenis', cell: (item) => badge(item.kind, item.open ? 'warn' : 'muted') },
        { label: 'Keterangan', cell: (item) => item.text },
        { label: 'Status', cell: (item) => badge(item.status, item.open ? 'warn' : 'ok') },
      ],
      items(ops),
      { empty: 'Belum ada notifikasi.', onRow: (item) => nav(item.view) },
    ),
  );
  return view.root;
}
