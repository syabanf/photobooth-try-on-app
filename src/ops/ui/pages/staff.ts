// Pengguna: the logins for the staff screens, kept to the basics. Each person has a name, a username
// (their email), a password the admin sets for them, and a role that decides which pages they see.
// Add, change the password, or remove.

import { formDialog } from '../../../dialogs';
import { ROLES } from '../../access';
import type { Role, Staff } from '../../model';
import type { PageContext } from '../router';
import { act, badge, el, notice, page, table } from '../kit';

type Ops = PageContext['ops'];

export function renderStaff({ ops, redraw }: PageContext): HTMLElement {
  const root = page('Pengguna', 'Kelola login orang lain: tambah, ganti kata sandi, atau hapus. Untuk login Anda sendiri, buka Akun saya.');
  root.actions.append(act('Tambah pengguna', 'btn btn-primary', () => editUser(ops, redraw), 'plus'));
  const people = ops.state.staff.filter((person) => person.active);
  root.body.append(
    table(
      [
        { label: 'Nama', cell: (person) => person.name },
        { label: 'Username', cell: (person) => person.email || '—' },
        { label: 'Peran', cell: (person) => ROLES[person.role].label },
        {
          label: 'Login',
          cell: (person) => {
            const member = ops.member(person.id);
            if (!member || member.status === 'invited') return badge('Belum ada kata sandi', 'muted');
            if (member.status === 'disabled') return badge('Mati', 'muted');
            return member.lockedUntil > Date.now() ? badge('Terkunci', 'error') : badge('Bisa masuk', 'ok');
          },
        },
        {
          label: '',
          cell: (person) => {
            const actions = el('div', 'row-actions');
            actions.append(act('Ubah', 'btn btn-outline btn-sm', () => editUser(ops, redraw, person), 'edit'));
            // Nobody removes their own login, so the venue always keeps someone who can sign in.
            if (person.id !== ops.actor()?.id) actions.append(act('Hapus', 'btn btn-ghost btn-sm', () => removeUser(ops, redraw, person), 'trash'));
            for (const button of actions.querySelectorAll('button')) button.addEventListener('click', (event) => event.stopPropagation());
            return actions;
          },
        },
      ],
      people,
      { empty: 'Belum ada pengguna.', onRow: (person) => editUser(ops, redraw, person) },
    ),
  );
  return root.root;
}

function editUser(ops: Ops, redraw: () => void, person?: Staff): void {
  formDialog({
    title: person ? `Ubah ${person.name}` : 'Tambah pengguna',
    submitLabel: 'Simpan',
    fields: [
      { name: 'name', label: 'Nama', value: person?.name ?? '' },
      { name: 'email', label: 'Username', value: person?.email ?? '', type: 'email', placeholder: 'nama@dusunbambu.id', hint: 'Berupa email. Dipakai untuk masuk.' },
      { name: 'password', label: person ? 'Kata sandi baru (kosongkan untuk tetap)' : 'Kata sandi', value: '', type: 'password', hint: 'Minimal 8 karakter.' },
      { name: 'role', label: 'Peran', value: person?.role ?? 'operator', options: (Object.keys(ROLES) as Role[]).map((role) => ({ value: role, label: ROLES[role].label })) },
    ],
    async submit(values) {
      const name = String(values.name).trim();
      const email = String(values.email).trim();
      const password = String(values.password);
      if (!name) throw new Error('Isi nama.');
      if (!person && !password) throw new Error('Isi kata sandi.');
      const id = await ops.saveStaff(
        {
          id: person?.id,
          name,
          email,
          role: values.role as Role,
          branchIds: person?.branchIds ?? [],
          phone: person?.phone ?? '',
          onDuty: person?.onDuty ?? true,
          active: true,
        },
        '',
      );
      if (password) await ops.setMemberPassword(id, password);
      notice(`${name} disimpan.`, 'ok');
      redraw();
    },
  });
}

function removeUser(ops: Ops, redraw: () => void, person: Staff): void {
  formDialog({
    title: `Hapus ${person.name}?`,
    description: 'Orang ini tidak bisa masuk lagi. Catatan yang sudah dibuatnya tetap tersimpan.',
    submitLabel: 'Hapus',
    fields: [],
    async submit() {
      await ops.saveStaff({ ...person, active: false }, '');
      notice(`${person.name} dihapus.`, 'ok');
      redraw();
    },
  });
}
