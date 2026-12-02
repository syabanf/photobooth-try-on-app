// The booth wizard: one popup that adds or changes a booth in five steps. Data booth, the layouts it
// offers, its backdrops, whether it may use Edit AI, and which Edit AI places it offers. Saves the
// booth through the account layer and its setup into Konten booth, so the photobooth on that booth's
// computer shows exactly what was picked here.

import type { AccountBackend } from '../../account/backend';
import { suggestPointCode, type Point, type Sites } from '../../account/model';
import { NO_BACKGROUND, SCENERY, STUDIO_BACKGROUNDS, type Background } from '../../backgrounds';
import { backgroundPreview, layoutTile } from '../../booth-panel';
import { confirmDialog, openDialog } from '../../dialogs';
import { LAYOUTS, PAPER_LABELS } from '../../photobooth';
import { can } from '../access';
import { BOOTH_CONTENT_EVENT, setupOf } from '../booth-content';
import type { BoothSetup } from '../model';
import type { Ops } from '../ops';
import { el, notice } from './kit';

const STEPS = ['Data booth', 'Layout', 'Latar', 'Pakai AI?', 'Preset AI'] as const;
const BACKDROPS: readonly Background[] = [...SCENERY, ...STUDIO_BACKGROUNDS.filter((background) => background.id !== NO_BACKGROUND.id)];

interface WizardOptions {
  ops: Ops;
  backend: AccountBackend;
  sites: Sites;
  point?: Point;
  locationId?: string;
  /** Called after a save or delete, so the booth list redraws. */
  onDone(): Promise<void> | void;
}

/** Flips one id in a "switched off" list. */
const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id]);

function input(label: string, control: HTMLElement, hint = ''): HTMLElement {
  const field = el('label', 'field');
  field.append(el('span', 'field-label', label), control);
  if (hint) field.append(el('span', 'field-hint', hint));
  return field;
}

export function openBoothWizard({ ops, backend, sites, point, locationId, onDone }: WizardOptions): void {
  // People who may not change Konten booth still add and edit the booth itself.
  const steps = can(ops.actor(), 'frames.manage') ? STEPS.length : 1;
  const taken = sites.points.filter((other) => other.id !== point?.id).map((other) => other.code);
  const suggest = (id: string) => suggestPointCode(sites.locations.find((location) => location.id === id)?.name ?? '', taken);
  const data = { name: point?.name ?? '', locationId: point?.locationId ?? locationId ?? sites.locations[0]?.id ?? '', code: point?.code ?? '', active: point?.active ?? true };
  if (!data.code) data.code = suggest(data.locationId);
  const setup: BoothSetup = structuredClone(setupOf(ops.state.boothContent, point?.id ?? null));
  let step = 0;

  const indicator = el('ol', 'wizard-steps');
  const body = el('div', 'wizard-body');
  const back = el('button', 'btn btn-outline', 'Kembali');
  back.type = 'button';
  const next = el('button', 'btn btn-primary');
  next.type = 'button';
  const remove = el('button', 'btn btn-ghost btn-danger', 'Hapus booth');
  remove.type = 'button';
  remove.hidden = !point;

  const dialog = openDialog({
    title: point ? `Ubah ${point.name}` : 'Tambah booth',
    description: 'Atur booth dan apa yang ditawarkannya ke tamu. Pengaturan ini hanya berlaku di booth ini.',
    body: [indicator, body],
    footer: [remove, back, next],
  });
  dialog.root.querySelector('.dialog')!.classList.add('dialog--wizard');

  function stepData(): HTMLElement[] {
    const name = el('input', 'input');
    name.value = data.name;
    name.placeholder = 'Contoh: Booth Saung';
    name.addEventListener('input', () => (data.name = name.value));
    const location = el('select', 'input select');
    for (const entry of sites.locations) location.add(new Option(`${entry.name} · ${entry.city}`, entry.id, false, entry.id === data.locationId));
    const code = el('input', 'input');
    code.value = data.code;
    // The code follows the location until someone types their own.
    let suggested = point ? '' : data.code;
    location.addEventListener('change', () => {
      data.locationId = location.value;
      if (code.value === suggested) code.value = data.code = suggested = suggest(location.value);
    });
    code.addEventListener('input', () => (data.code = code.value));
    const active = el('input', 'switch');
    active.type = 'checkbox';
    active.checked = data.active;
    active.addEventListener('change', () => (data.active = active.checked));
    const activeField = input('Aktif', active, 'Booth yang dijeda tetap tercantum tapi tidak bisa dipilih di perangkat.');
    activeField.classList.add('field--switch');
    return [input('Nama booth', name), input('Lokasi', location), input('Kode', code, 'Ditempel di unit agar staf bisa membedakan setiap booth.'), activeField];
  }

  function stepLayouts(): HTMLElement[] {
    const parts: HTMLElement[] = [el('p', 'card-desc', `${LAYOUTS.length - setup.hiddenLayouts.length} dari ${LAYOUTS.length} layout aktif. Ketuk untuk menyalakan atau mematikan.`)];
    for (const paper of ['strip', '4r'] as const) {
      const grid = el('div', 'layout-grid cms-grid wizard-grid');
      for (const def of LAYOUTS.filter((entry) => entry.paper === paper)) {
        const on = !setup.hiddenLayouts.includes(def.id);
        const tile = layoutTile(def, on);
        tile.classList.toggle('is-off', !on);
        tile.addEventListener('click', () => {
          if (on && setup.hiddenLayouts.length === LAYOUTS.length - 1) return notice('Sisakan minimal satu layout.', 'warn');
          setup.hiddenLayouts = flip(setup.hiddenLayouts, def.id);
          draw();
        });
        grid.append(tile);
      }
      parts.push(el('p', 'kicker', PAPER_LABELS[paper]), grid);
    }
    return parts;
  }

  function stepBackdrops(): HTMLElement[] {
    const grid = el('div', 'bg-grid bg-grid--photos cms-grid wizard-grid');
    for (const background of BACKDROPS) {
      const on = !setup.hiddenBackgrounds.includes(background.id);
      const tile = el('button', `bg-tile${on ? ' is-active' : ' is-off'}`);
      tile.type = 'button';
      tile.append(backgroundPreview(background), el('span', '', background.label));
      tile.addEventListener('click', () => {
        setup.hiddenBackgrounds = flip(setup.hiddenBackgrounds, background.id);
        draw();
      });
      grid.append(tile);
    }
    const shown = BACKDROPS.length - setup.hiddenBackgrounds.length;
    return [el('p', 'card-desc', `${shown} dari ${BACKDROPS.length} latar aktif. "Tanpa latar" dan Unggah foto selalu tersedia.`), grid];
  }

  function stepAi(): HTMLElement[] {
    const grid = el('div', 'choice-grid');
    for (const [value, title, meta] of [
      [true, 'Ya, pakai Edit AI', 'Tombol Edit AI muncul setelah foto'],
      [false, 'Tidak', 'Booth ini hanya mencetak foto apa adanya'],
    ] as const) {
      const button = el('button', `choice${setup.aiEnabled === value ? ' is-active' : ''}`);
      button.type = 'button';
      button.append(el('span', 'choice-title', title), el('span', 'choice-meta', meta));
      button.addEventListener('click', () => {
        setup.aiEnabled = value;
        draw();
      });
      grid.append(button);
    }
    return [el('p', 'card-desc', 'Edit AI mengganti latar atau me-retouch foto lewat OpenAI. Tiap foto yang diproses memakai kredit.'), grid];
  }

  function stepPlaces(): HTMLElement[] {
    const library = ops.state.boothContent.aiPlaces.filter((place) => place.active);
    if (library.length === 0) return [el('p', 'callout', 'Belum ada preset AI yang aktif. Tambahkan di Konten booth, tab Preset AI.')];
    const list = el('div', 'wizard-checks');
    for (const place of library) {
      const row = el('label', 'check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = !setup.hiddenAiPlaces.includes(place.id);
      box.addEventListener('change', () => {
        setup.hiddenAiPlaces = flip(setup.hiddenAiPlaces, place.id);
        draw();
      });
      const photo = SCENERY.find((background) => background.id === place.backgroundId);
      row.append(box, photo ? backgroundPreview(photo) : el('span', 'bg-preview ai-venue-text', '✨'), el('span', '', place.label));
      list.append(row);
    }
    const on = library.filter((place) => !setup.hiddenAiPlaces.includes(place.id)).length;
    return [el('p', 'card-desc', `${on} dari ${library.length} preset aktif di booth ini.`), list];
  }

  /** The last step to show: Preset AI only when the booth uses AI. */
  const lastStep = () => (steps === 1 ? 0 : setup.aiEnabled ? 4 : 3);

  function draw(): void {
    indicator.replaceChildren(
      ...STEPS.slice(0, lastStep() + 1).map((label, index) => {
        const item = el('li', index === step ? 'is-active' : index < step ? 'is-done' : '');
        item.append(el('span', 'wizard-number', String(index + 1)), el('span', '', label));
        return item;
      }),
    );
    indicator.hidden = steps === 1;
    body.replaceChildren(...[stepData, stepLayouts, stepBackdrops, stepAi, stepPlaces][step]());
    back.hidden = step === 0;
    remove.hidden = !point || step !== 0;
    next.textContent = step === lastStep() ? (point ? 'Simpan' : 'Simpan booth') : 'Lanjut';
  }

  async function save(): Promise<void> {
    if (!data.name.trim()) throw new Error('Isi nama booth.');
    if (!data.locationId) throw new Error('Tambahkan lokasi dulu di halaman Booth.');
    const saved = await backend.savePoint({ id: point?.id, name: data.name.trim(), locationId: data.locationId, code: data.code.trim(), active: data.active });
    if (steps > 1) {
      ops.edit('frames.manage', 'booth.content', `Pengaturan ${saved.name} disimpan.`, (draft) => {
        draft.boothContent.booths = { ...draft.boothContent.booths, [saved.id]: setup };
      });
      window.dispatchEvent(new CustomEvent(BOOTH_CONTENT_EVENT, { detail: ops.state.boothContent }));
    }
    notice(`${saved.name} disimpan.`, 'ok');
  }

  back.addEventListener('click', () => {
    step -= 1;
    draw();
  });
  next.addEventListener('click', async () => {
    if (step === 0 && !data.name.trim()) return notice('Isi nama booth.', 'warn');
    if (step < lastStep()) {
      step += 1;
      return draw();
    }
    next.disabled = true;
    try {
      await save();
      dialog.close();
      await onDone();
    } catch (error) {
      notice((error as Error).message, 'error');
    } finally {
      next.disabled = false;
    }
  });
  remove.addEventListener('click', () => {
    dialog.close();
    confirmDialog({
      title: `Hapus ${point!.name}?`,
      message: 'Hasil foto yang sudah tersimpan dari booth ini tetap ada di galeri.',
      confirmLabel: 'Hapus booth',
      async run() {
        await backend.deletePoint(point!.id);
        await onDone();
      },
    });
  });
  draw();
}
