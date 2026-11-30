// Screens that run on their own from a link: the queue TV, the customer screen, the kiosk, a
// ticket's check-in page and a customer's photo page. They load without the camera, the try-on
// models or the staff menus, so a TV or a phone downloads a fraction of the staff app.

import { browserStore, createLocalBackend } from './account/backend';
import { createServerBackend, hasServer } from './account/server-backend';
import { setRoleOverrides } from './ops/access';
import { useBlobServer } from './ops/blobs';
import { openServerRecords } from './ops/server-store';
import { APP_VERSION } from './version';
import { openRecords } from './ops/big-store';
import { renderRemoteGallery } from './ops/delivery';
import { Ops } from './ops/ops';
import { OpsStore } from './ops/store';
import { displayRoute } from './ops/ui/display-route';
import { guardDisplay } from './ops/ui/display-guard';
import { renderDisplay } from './ops/ui/displays';
import { renderGuestCheckIn } from './ops/ui/guest-checkin';

export async function startDisplay(): Promise<boolean> {
  const route = displayRoute(location.hash);
  if (!route) return false;
  if (route.kind === 'gallery' && await renderRemoteGallery(route.id)) return true;
  const onServer = await hasServer();
  // A guest's phone opens its ticket with no sign-in; the booth server answers for that ticket only.
  if (onServer && route.kind === 'checkin') {
    renderGuestCheckIn(route.id);
    return true;
  }
  const backend = onServer ? createServerBackend() : createLocalBackend(browserStore());
  const account = (await backend.current()) ?? (await backend.business());
  if (!account) {
    document.body.textContent = 'Buka aplikasi staf di perangkat ini dan atur pemilik Dusun Bambu dulu.';
    return true;
  }
  // On the booth server a screen reads with the session of whoever set it up, so it needs one sign-in.
  const me = onServer ? await backend.me!().catch(() => null) : null;
  if (onServer && !me) {
    document.body.textContent = 'Masuk sekali di aplikasi staf pada perangkat ini, lalu buka tautan layar ini lagi.';
    return true;
  }
  const records = onServer
    ? await openServerRecords(APP_VERSION, { onFailure: (message) => console.error(message), onVersion: () => location.reload(), onRoles: setRoleOverrides })
    : await openRecords((error) => console.error('Could not save to this device.', error));
  if (onServer) useBlobServer();
  // The kiosk sells and prints for a booth: the one in its link, or the one this device belongs to.
  const boothId = route.kind === 'kiosk' ? (route.boothId ?? localStorage.getItem(`vto:device-point:${account.id}`)) : null;
  const ops = new Ops(new OpsStore(records, account.id, account.business), account, { toast: () => {}, devicePointId: () => boothId });
  ops.sites = await backend.sites();
  ops.accounts = backend;
  if (me) ops.useServer(me);
  guardDisplay(route);
  await renderDisplay(ops, route);
  return true;
}
