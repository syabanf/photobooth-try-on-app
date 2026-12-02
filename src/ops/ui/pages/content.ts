// Konten booth, one page in tabs: Layout and Latar belakang switch what the photobooth offers guests on
// or off; Preset AI turns Edit AI on or off and keeps the places it can put people in; Akun AI
// (ai-account.ts) holds the OpenAI key. Every change saves at once and reaches the photobooth on its
// next check (within a minute, or at once in this window).

import { aiEditEnabled } from '../../../ai-edit';
import { SCENERY, STUDIO_BACKGROUNDS, NO_BACKGROUND, type Background } from '../../../backgrounds';
import { backgroundPreview, layoutTile } from '../../../booth-panel';
import { formDialog } from '../../../dialogs';
import { LAYOUTS, PAPER_LABELS } from '../../../photobooth';
import { BOOTH_CONTENT_EVENT } from '../../booth-content';
import type { AiPlace, BoothContent } from '../../model';
import type { View } from '../../../ui';
import { mayOpen, type PageContext } from '../router';
import { act, badge, confirmAct, el, notice, page, pills, table } from '../kit';

type Ops = PageContext['ops'];

/** Whether this device's booth server has an OpenAI key, checked once per page load. */
const aiKey = aiEditEnabled();

function save(ops: Ops, message: string, change: (content: BoothContent) => void): void {
  ops.edit('frames.manage', 'booth.content', message, (draft) => change(draft.boothContent));
  window.dispatchEvent(new CustomEvent(BOOTH_CONTENT_EVENT, { detail: ops.state.boothContent }));
}

/** Adds or removes an id from one of the "switched off" lists. */
function toggled(list: string[], id: string, on: boolean): string[] {
  return on ? list.filter((entry) => entry !== id) : [...new Set([...list, id])];
}

const TABS: { value: View; label: string }[] = [
  { value: 'layouts', label: 'Layout' },
  { value: 'backdrops', label: 'Latar belakang' },
  { value: 'ai', label: 'Preset AI' },
  { value: 'aiAccount', label: 'Akun AI' },
];

/** The Konten booth page card with its tab row on top; each tab is its own view, so links and Back work. */
export function contentPage({ ops, nav }: PageContext, current: View, description: string): ReturnType<typeof page> {
  const parts = page('Konten booth', description);
  const tabs = pills(TABS.filter((tab) => mayOpen(ops, tab.value)), current, nav);
  tabs.classList.add('content-tabs');
  parts.root.prepend(tabs);
  return parts;
}

/** Sub-tabs inside a tab, remembered while the app stays open. */
const sub = { layouts: 'strip' as 'strip' | '4r', backdrops: 'places' as 'places' | 'studio' };

function onOff(on: boolean): HTMLElement {
  return badge(on ? 'Tampil' : 'Disembunyikan', on ? 'ok' : 'muted');
}

export function renderLayouts(context: PageContext): HTMLElement {
  const { ops, redraw } = context;
  const hidden = new Set(ops.state.boothContent.hiddenLayouts);
  const part = contentPage(context, 'layouts', `Bawaan untuk booth yang belum diatur lewat wizard Booth: ${LAYOUTS.length - hidden.size} dari ${LAYOUTS.length} layout tampil. Ketuk layout untuk menyalakan atau mematikannya.`);
  const papers = (['strip', '4r'] as const).map((paper) => ({ value: paper, label: `${PAPER_LABELS[paper]} · ${LAYOUTS.filter((def) => def.paper === paper && !hidden.has(def.id)).length} tampil` }));
  part.body.append(pills(papers, sub.layouts, (value) => {
    sub.layouts = value;
    redraw();
  }));
  {
    const grid = el('div', 'layout-grid cms-grid');
    for (const def of LAYOUTS.filter((entry) => entry.paper === sub.layouts)) {
      const on = !hidden.has(def.id);
      const tile = layoutTile(def, on);
      tile.classList.toggle('is-off', !on);
      tile.append(onOff(on));
      tile.setAttribute('aria-pressed', String(on));
      tile.addEventListener('click', () => {
        if (on && hidden.size === LAYOUTS.length - 1) return notice('Sisakan minimal satu layout.', 'warn');
        save(ops, `Layout ${def.id} ${on ? 'disembunyikan' : 'ditampilkan'} di photobooth.`, (content) => {
          content.hiddenLayouts = toggled(content.hiddenLayouts, def.id, !on);
        });
        redraw();
      });
      grid.append(tile);
    }
    part.body.append(grid);
  }
  return part.root;
}

function backgroundTile(ops: Ops, redraw: () => void, background: Background, hidden: ReadonlySet<string>): HTMLElement {
  const on = !hidden.has(background.id);
  const tile = el('button', `bg-tile cms-bg${on ? ' is-active' : ' is-off'}`);
  tile.type = 'button';
  tile.setAttribute('aria-pressed', String(on));
  tile.append(backgroundPreview(background), el('span', '', background.label), onOff(on));
  tile.addEventListener('click', () => {
    save(ops, `Latar ${background.label} ${on ? 'disembunyikan' : 'ditampilkan'} di photobooth.`, (content) => {
      content.hiddenBackgrounds = toggled(content.hiddenBackgrounds, background.id, !on);
    });
    redraw();
  });
  return tile;
}

export function renderBackdrops(context: PageContext): HTMLElement {
  const { ops, redraw } = context;
  const hidden = new Set(ops.state.boothContent.hiddenBackgrounds);
  const part = contentPage(context, 'backdrops', 'Bawaan untuk booth yang belum diatur lewat wizard Booth. Ketuk latar untuk menyalakan atau mematikannya. "Tanpa latar" dan Unggah foto selalu tampil.');
  const groups = { places: SCENERY, studio: STUDIO_BACKGROUNDS.filter((background) => background.id !== NO_BACKGROUND.id) };
  const shown = (list: readonly Background[]) => list.filter((background) => !hidden.has(background.id)).length;
  part.body.append(
    pills([
      { value: 'places' as const, label: `Tempat & pemandangan · ${shown(groups.places)}/${groups.places.length}` },
      { value: 'studio' as const, label: `Studio · ${shown(groups.studio)}/${groups.studio.length}` },
    ], sub.backdrops, (value) => {
      sub.backdrops = value;
      redraw();
    }),
  );
  const grid = el('div', 'bg-grid bg-grid--photos cms-grid');
  grid.append(...groups[sub.backdrops].map((background) => backgroundTile(ops, redraw, background, hidden)));
  part.body.append(grid);
  return part.root;
}


function editPlace(ops: Ops, redraw: () => void, place?: AiPlace): void {
  formDialog({
    title: place ? `Ubah ${place.label}` : 'Tambah tempat Edit AI',
    description: 'Pilih foto Dusun Bambu supaya AI menaruh orangnya di tempat itu, atau tulis tempatnya kalau tidak ada fotonya.',
    submitLabel: 'Simpan',
    fields: [
      { name: 'label', label: 'Nama', value: place?.label ?? '', placeholder: 'mis. Kebun teh' },
      {
        name: 'backgroundId',
        label: 'Foto acuan',
        value: place?.backgroundId ?? '',
        options: [{ value: '', label: 'Tanpa foto, pakai deskripsi' }, ...SCENERY.map((background) => ({ value: background.id, label: background.label }))],
      },
      { name: 'prompt', label: 'Deskripsi tempat', value: place?.prompt ?? '', type: 'textarea', placeholder: 'mis. kebun teh berkabut di pagi hari, Lembang', hint: 'Dipakai kalau tanpa foto. Boleh bahasa Indonesia atau Inggris.' },
    ],
    async submit(values) {
      const label = String(values.label).trim();
      const backgroundId = String(values.backgroundId) || null;
      const prompt = String(values.prompt).trim();
      if (!label) throw new Error('Isi nama tempat.');
      if (!backgroundId && !prompt) throw new Error('Pilih foto acuan atau tulis deskripsinya.');
      save(ops, place ? `Tempat Edit AI ${label} diubah.` : `Tempat Edit AI ${label} ditambahkan.`, (content) => {
        const existing = content.aiPlaces.find((entry) => entry.id === place?.id);
        if (existing) Object.assign(existing, { label, backgroundId, prompt });
        else content.aiPlaces.push({ id: ops.store.id(), label, backgroundId, prompt, active: true });
      });
      redraw();
    },
  });
}

export function renderAiPresets(context: PageContext): HTMLElement {
  const { ops, redraw } = context;
  const content = ops.state.boothContent;
  const part = contentPage(context, 'ai', 'Daftar preset Edit AI untuk semua booth. Tiap booth memilih preset mana yang aktif lewat wizard Booth. Tiap foto yang diproses memakai kredit OpenAI.');
  const key = badge('Mengecek key OpenAI…');
  void aiKey.then((ready) => key.replaceWith(ready ? badge('Key OpenAI terpasang', 'ok') : badge('Key OpenAI tidak terbaca di perangkat ini', 'warn')));
  part.actions.append(
    key,
    act(content.aiEnabled ? 'Matikan Edit AI' : 'Nyalakan Edit AI', content.aiEnabled ? 'btn btn-outline' : 'btn btn-primary', () => {
      save(ops, content.aiEnabled ? 'Edit AI dimatikan.' : 'Edit AI dinyalakan.', (draft) => (draft.aiEnabled = !draft.aiEnabled));
      redraw();
    }, 'sparkles'),
    act('Tambah tempat', 'btn btn-secondary', () => editPlace(ops, redraw), 'plus'),
  );
  if (!content.aiEnabled) part.body.append(el('p', 'callout', 'Edit AI mati: tombolnya tidak muncul di layar hasil photobooth.'));
  part.body.append(
    table(
      [
        {
          label: 'Tempat',
          cell: (place) => {
            const row = el('div', 'cms-place');
            const photo = SCENERY.find((background) => background.id === place.backgroundId);
            row.append(photo ? backgroundPreview(photo) : el('span', 'bg-preview ai-venue-text', '✨'), el('span', '', place.label));
            return row;
          },
        },
        { label: 'Sumber', cell: (place) => (place.backgroundId ? 'Foto acuan' : `Deskripsi: ${place.prompt}`) },
        {
          label: 'Status',
          cell: (place) => {
            const button = el('button', 'cms-switch');
            button.type = 'button';
            button.append(onOff(place.active));
            button.addEventListener('click', (event) => {
              event.stopPropagation();
              save(ops, `Tempat Edit AI ${place.label} ${place.active ? 'disembunyikan' : 'ditampilkan'}.`, (draft) => {
                const entry = draft.aiPlaces.find((item) => item.id === place.id);
                if (entry) entry.active = !entry.active;
              });
              redraw();
            });
            return button;
          },
        },
        {
          label: '',
          cell: (place) => {
            const actions = el('div', 'row-actions');
            actions.append(
              act('Ubah', 'btn btn-outline btn-sm', () => editPlace(ops, redraw, place), 'edit'),
              confirmAct('Hapus', 'btn btn-ghost btn-sm', `Hapus ${place.label}?`, 'Tempat ini hilang dari pilihan Edit AI.', () => {
                save(ops, `Tempat Edit AI ${place.label} dihapus.`, (draft) => {
                  draft.aiPlaces = draft.aiPlaces.filter((item) => item.id !== place.id);
                });
                redraw();
              }, 'trash'),
            );
            for (const button of actions.querySelectorAll('button')) button.addEventListener('click', (event) => event.stopPropagation());
            return actions;
          },
        },
      ],
      content.aiPlaces,
      { empty: 'Belum ada tempat. Tambah satu supaya Edit AI bisa dipakai.', onRow: (place) => editPlace(ops, redraw, place) },
    ),
  );
  return part.root;
}
