// Draws the business pages into #opsView and redraws the open one whenever the store changes,
// waiting while someone is typing in it so a redraw never steals their cursor.

import type { OpsView, View } from '../../ui';
import type { Ops } from '../ops';
import { renderCameras } from './pages/cameras';
import { renderAccount } from './pages/account';
import { renderUsage } from './pages/usage';
import { renderAiAccount } from './pages/ai-account';
import { renderAiPresets, renderBackdrops, renderLayouts } from './pages/content';
import { renderBranding } from './pages/branding';
import { renderDevices } from './pages/devices';
import { renderFaces } from './pages/faces';
import { renderHistory } from './pages/history';
import { renderRoles } from './pages/roles';
import { renderSignIns } from './pages/signins';
import { renderFrames } from './pages/frames';
import { renderPayments } from './pages/payments';
import { renderPos } from './pages/pos';
import { renderQueue } from './pages/queue';
import { renderHelp } from './pages/help';
import { renderCctvFaces } from './pages/cctv-faces';
import { renderPrice } from './pages/price';
import { renderGuide } from './pages/guide';
import { guideBox } from './guide';
import { renderReports } from './pages/reports';
import { renderSales } from './pages/sales';
import { renderSettings } from './pages/settings';
import { renderSetup } from './pages/setup';
import { renderStaff } from './pages/staff';
import { renderVouchers } from './pages/vouchers';
import { el } from './kit';
import { can, type Permission } from '../access';

export interface PageContext {
  ops: Ops;
  nav(view: View): void;
  /** Redraws the page, for local state such as the active tab. */
  redraw(): void;
}

type Render = (context: PageContext) => HTMLElement;

/** Each page and the permission it needs; null for pages everyone signed in may open. */
const PAGES: Record<OpsView, { render: Render; permission: Permission | null }> = {
  setup: { render: renderSetup, permission: 'settings.manage' },
  usage: { render: renderUsage, permission: 'reports.view' },
  layouts: { render: renderLayouts, permission: 'frames.manage' },
  backdrops: { render: renderBackdrops, permission: 'frames.manage' },
  ai: { render: renderAiPresets, permission: 'frames.manage' },
  aiAccount: { render: renderAiAccount, permission: 'settings.manage' },
  account: { render: renderAccount, permission: null },
  cameras: { render: renderCameras, permission: 'devices.manage' },
  faces: { render: renderFaces, permission: 'queue.run' },
  cctvFaces: { render: renderCctvFaces, permission: 'settings.manage' },
  price: { render: renderPrice, permission: 'settings.manage' },
  guide: { render: renderGuide, permission: null },
  roles: { render: renderRoles, permission: 'staff.manage' },
  signins: { render: renderSignIns, permission: 'staff.manage' },
  history: { render: renderHistory, permission: 'reports.view' },
  pos: { render: renderPos, permission: 'pos.sell' },
  queue: { render: renderQueue, permission: 'queue.run' },
  sales: { render: renderSales, permission: 'history.view' },
  payments: { render: renderPayments, permission: 'history.view' },
  reports: { render: renderReports, permission: 'reports.view' },
  vouchers: { render: renderVouchers, permission: 'vouchers.manage' },
  frames: { render: renderFrames, permission: 'frames.manage' },
  branding: { render: renderBranding, permission: 'branding.manage' },
  devices: { render: renderDevices, permission: 'devices.manage' },
  help: { render: renderHelp, permission: 'booth.run' },
  staff: { render: renderStaff, permission: 'staff.manage' },
  settings: { render: renderSettings, permission: 'settings.manage' },
};

/** Pages outside the business router that still need a permission. */
const OTHER_PAGES: Partial<Record<View, Permission>> = { dashboard: 'reports.view', gate: 'queue.run', sites: 'settings.manage' };

/** Whether this person may open a page, so the menus can leave it out. */
export function mayOpen(ops: Ops, view: View): boolean {
  const permission = (PAGES as Partial<Record<View, { permission: Permission | null }>>)[view]?.permission ?? OTHER_PAGES[view];
  return !permission || can(ops.actor(), permission);
}

export interface OpsRouter {
  show(view: OpsView): void;
  hide(): void;
}

export function mountOpsRouter(ops: Ops, nav: (view: View) => void): OpsRouter {
  const container = document.querySelector<HTMLElement>('#opsView')!;
  let current: OpsView | null = null;
  let pending = false;

  const context: PageContext = { ops, nav, redraw: () => draw() };

  function draw(): void {
    pending = false;
    if (!current) return;
    const scroll = container.closest('.main')?.scrollTop ?? 0;
    const page = PAGES[current];
    if (page.permission && !can(ops.actor(), page.permission)) {
      const locked = el('div', 'card page-card empty');
      locked.append(el('p', 'empty-title', 'Tidak tersedia untuk peran Anda'), el('p', 'empty-desc', `${ops.actor()?.name ?? 'Pengguna ini'} tidak punya izin membuka halaman ini. Ganti pengguna di halaman Pengguna atau minta bantuan pemilik.`));
      container.replaceChildren(locked);
      return;
    }
    const rendered = page.render(context);
    const box = guideBox(current);
    if (box) rendered.querySelector('.page-head')?.after(box);
    container.replaceChildren(rendered);
    const main = container.closest('.main');
    if (main) main.scrollTop = scroll;
  }

  const typing = () => {
    const active = document.activeElement;
    return !!active && container.contains(active) && active.matches('input:not([type=checkbox]):not([type=radio]), textarea, select');
  };

  // Dialogs live outside the container, so a redraw under one is harmless; only typing holds it.
  ops.store.subscribe(() => {
    if (!current || container.hidden) return;
    if (typing()) pending = true;
    else draw();
  });
  // Catch up once the person stops typing.
  container.addEventListener('focusout', () => setTimeout(() => pending && !typing() && draw()));

  return {
    show(view) {
      current = view;
      draw();
    },
    hide() {
      current = null;
    },
  };
}
