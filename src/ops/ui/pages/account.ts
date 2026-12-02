// Akun saya: the signed-in person's own login. Their name, username and role, a new password, and
// signing out. Managing other people's logins stays on Pengguna.

import { initials } from '../../../account/model';
import { changePassword } from '../../../auth-screen';
import { ROLES, can } from '../../access';
import type { PageContext } from '../router';
import { act, dateTime, el, page } from '../kit';

export function renderAccount({ ops, nav }: PageContext): HTMLElement {
  const me = ops.actor();
  const root = page('Akun saya', 'Login Anda sendiri: ganti kata sandi atau keluar dari perangkat ini. Untuk akun orang lain, buka Pengguna.');
  if (!me) return root.root;
  const login = ops.member(me.id);

  const who = el('div', 'account-who');
  const text = el('div');
  text.append(el('p', 'device-name', me.name), el('p', 'card-desc', `${ROLES[me.role].label} di ${ops.state.branding.brandName || 'Dusun Bambu'}`));
  who.append(el('span', 'avatar avatar--lg', initials(me.name)), text);

  const details = el('dl', 'account-details');
  for (const [label, value] of [
    ['Username', me.email || '—'],
    ['Peran', ROLES[me.role].label],
    ['Terakhir masuk', dateTime(login?.lastSignInAt ?? undefined)],
  ]) details.append(el('dt', '', label), el('dd', '', value));

  const actions = el('div', 'page-actions');
  if (ops.accounts) actions.append(act('Ganti kata sandi', 'btn btn-outline', () => changePassword(ops.accounts!), 'key'));
  actions.append(
    act('Keluar', 'btn btn-primary', async () => {
      await ops.accounts?.signOut();
      // A reload stops the camera and every model, and lands on the sign-in screen.
      location.reload();
    }, 'logout'),
  );
  if (can(me, 'staff.manage')) actions.append(act('Kelola pengguna lain', 'btn btn-ghost', () => nav('staff'), 'users'));

  const card = el('section', 'account-card');
  card.append(who, details, actions);
  root.body.append(card);
  return root.root;
}
