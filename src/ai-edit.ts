// Edit AI after a photobooth run: the staff pick a new background, a retouch, or both, the booth
// server sends each shot to OpenAI (scripts/ai-edit.mjs), and the edited shots go back into the
// same sheet layout. The OpenAI key stays on the booth server. The places come from Konten booth;
// a place with a Dusun Bambu photo sends it along as a second image, so the people land in the real place.

import { SCENERY, loadBackground, type Background } from './backgrounds';
import { openDialog, waitScreen } from './dialogs';
import type { AiPlace } from './ops/model';

type Mode = 'background' | 'retouch' | 'both';

/**
 * The Makkah tile closes the place list. It sends its own instruction (scripts/ai-edit.mjs): only
 * the faces stay, everyone wears ihram in front of the Ka'bah.
 */
const MAKKAH: AiPlace = { id: 'makkah', label: 'Foto di Makkah', backgroundId: null, prompt: '', active: true };

const MODES: readonly [Mode, string, string][] = [
  ['both', 'Tempat + retouch', 'Berdiri di tempat itu, wajah dihaluskan'],
  ['background', 'Pindah tempat', 'Wajah tetap, pose disesuaikan dengan tempatnya'],
  ['retouch', 'Retouch', 'Latar tetap, wajah dirapikan'],
];

/** The backdrop photo a place sends along, if it has one. */
const photoOf = (place: AiPlace): Background | undefined => SCENERY.find((background) => background.id === place.backgroundId);

/** Where the people go: a venue photo sent as a reference, or a place staff describe in words. */
interface Place {
  reference?: string;
  text?: string;
}

/** A venue photo as a JPEG data URL, at most 1536 px on its long side. */
async function referenceOf(background: Background): Promise<string> {
  const image = (await loadBackground(background)).image!;
  const scale = Math.min(1, 1536 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.88);
}

/** True when the booth server has an OpenAI key; false on any other device or without one. */
export async function aiEditEnabled(): Promise<boolean> {
  try {
    const response = await fetch('/api/ai/status', { cache: 'no-store' });
    return response.ok && Boolean((await response.json()).enabled);
  } catch {
    return false;
  }
}

/** Redraws a Preset AI template the booth filled with pasted faces, so the guests stand in it. */
export const redrawPreset = (draft: HTMLCanvasElement, prompt: string): Promise<HTMLCanvasElement> => editShot(draft, 'preset', {}, prompt);

/** Sends one shot to the booth server and returns the edit, drawn back at the shot's own size. */
async function editShot(shot: HTMLCanvasElement, mode: Mode | 'makkah' | 'preset', place: Place, note: string): Promise<HTMLCanvasElement> {
  const response = await fetch('/api/ai/edit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: shot.toDataURL('image/jpeg', 0.9), width: shot.width, height: shot.height, mode, reference: place.reference, background: place.text, note }),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `Edit AI gagal (${response.status}).`);
  const picture = await createImageBitmap(await response.blob());
  // The model answers at a fixed size; cover-fit it back so the sheet layout stays the same.
  const out = document.createElement('canvas');
  out.width = shot.width;
  out.height = shot.height;
  const scale = Math.max(out.width / picture.width, out.height / picture.height);
  const w = picture.width * scale;
  const h = picture.height * scale;
  out.getContext('2d')!.drawImage(picture, (out.width - w) / 2, (out.height - h) / 2, w, h);
  picture.close();
  return out;
}

function choiceGrid<T>(items: readonly [T, string, string?][], current: T, pick: (value: T) => void): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'choice-grid';
  for (const [value, title, meta] of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `choice${value === current ? ' is-active' : ''}`;
    button.innerHTML = '<span class="choice-title"></span><span class="choice-meta"></span>';
    button.querySelector('.choice-title')!.textContent = title;
    button.querySelector('.choice-meta')!.textContent = meta ?? '';
    button.addEventListener('click', () => {
      for (const other of grid.children) other.classList.toggle('is-active', other === button);
      pick(value);
    });
    grid.append(button);
  }
  return grid;
}

/** The places as picture tiles; picking one clears the typed place. */
function placeGrid(places: readonly AiPlace[], current: AiPlace | undefined, pick: (place: AiPlace) => void): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'ai-venues';
  for (const place of [...places, MAKKAH]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `ai-venue${place === current ? ' is-active' : ''}`;
    const photo = photoOf(place);
    // A described place has no photo; its tile shows a soft panel with a sparkle instead.
    const art = document.createElement(photo?.thumb ? 'img' : 'span');
    if (art instanceof HTMLImageElement) {
      art.src = photo!.thumb!;
      art.alt = '';
    } else {
      art.className = 'ai-venue-text';
      art.textContent = place === MAKKAH ? '🕋' : '✨';
    }
    const label = document.createElement('span');
    label.textContent = place.label;
    button.append(art, label);
    button.addEventListener('click', () => {
      for (const other of grid.children) other.classList.toggle('is-active', other === button);
      pick(place);
    });
    grid.append(button);
  }
  return grid;
}

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const caption = document.createElement('span');
  caption.className = 'field-label';
  caption.textContent = label;
  wrap.append(caption, control);
  return wrap;
}

function textInput(placeholder: string): HTMLInputElement {
  const input = document.createElement('input');
  input.className = 'input';
  input.maxLength = 300;
  input.placeholder = placeholder;
  return input;
}

/**
 * Opens the Edit AI dialog for a run's shots. `apply` gets the edited shots when staff keep them, and
 * what the reports count: the place id, 'custom' for a typed place, or 'retouch' for a retouch alone.
 */
export function openAiEdit(shots: readonly HTMLCanvasElement[], places: readonly AiPlace[], apply: (edited: HTMLCanvasElement[], aiPlace: string) => Promise<void>): void {
  let mode: Mode = 'both';
  let chosen: AiPlace | undefined = places[0];
  let edited: HTMLCanvasElement[] | null = null;
  let used = '';

  const custom = textInput('Atau tulis tempat lain, mis. "kebun teh berkabut"');
  const note = textInput('Opsional, mis. "tambahkan cahaya matahari sore"');
  const backgroundField = field('Latar Dusun Bambu', placeGrid(places, chosen, (picked) => {
    chosen = picked;
    custom.value = '';
  }));
  backgroundField.append(custom);
  const modeField = field('Mau diapakan?', choiceGrid(MODES, mode, (value) => {
    mode = value;
    backgroundField.hidden = value === 'retouch';
  }));

  const strip = document.createElement('div');
  strip.className = 'ai-strip';
  const showShots = (list: readonly HTMLCanvasElement[]) =>
    strip.replaceChildren(...list.map((shot) => {
      const img = document.createElement('img');
      img.src = shot.toDataURL('image/jpeg', 0.6);
      img.alt = '';
      return img;
    }));
  showShots(shots);

  const status = document.createElement('p');
  status.className = 'tip';
  status.textContent = `${shots.length} foto akan dikirim ke OpenAI. Tiap foto butuh sekitar 20 sampai 60 detik.`;

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-outline';
  cancel.textContent = 'Batal';
  cancel.dataset.close = '';
  const run = document.createElement('button');
  run.type = 'button';
  run.className = 'btn btn-primary';
  run.textContent = 'Proses dengan AI';

  const dialog = openDialog({
    title: 'Edit AI',
    description: 'Ganti latar atau rapikan wajah di semua foto lembar ini. Hasilnya tersimpan sebagai lembar baru di galeri.',
    body: [modeField, backgroundField, field('Catatan tambahan', note), strip, status],
    footer: [cancel, run],
  });

  run.addEventListener('click', async () => {
    if (edited) {
      run.disabled = true;
      status.textContent = 'Menyimpan lembar baru…';
      try {
        await apply(edited, used);
        dialog.close();
      } catch (error) {
        status.textContent = (error as Error).message;
        run.disabled = false;
      }
      return;
    }
    run.disabled = true;
    const results: HTMLCanvasElement[] = [];
    let wait: ReturnType<typeof waitScreen> | null = null;
    try {
      const typed = custom.value.trim();
      const photo = chosen && photoOf(chosen);
      if (mode !== 'retouch' && !typed && !chosen) throw new Error('Pilih latar atau tulis tempatnya.');
      // Makkah keeps only the faces, so it runs as its own edit whatever the mode says.
      const makkah = mode !== 'retouch' && !typed && chosen === MAKKAH;
      const place: Place = mode === 'retouch' || makkah ? {} : typed ? { text: typed } : photo ? { reference: await referenceOf(photo) } : { text: chosen!.prompt };
      used = mode === 'retouch' ? 'retouch' : typed ? 'custom' : chosen!.id;
      // Each shot takes OpenAI 20 to 60 seconds.
      wait = waitScreen('Silakan tunggu', 'AI sedang mengedit fotomu. Jangan tutup halaman ini.', 40_000);
      for (const [index, shot] of shots.entries()) {
        const text = `Memproses foto ${index + 1} dari ${shots.length}…`;
        status.textContent = text;
        wait.step(index, shots.length, text);
        results.push(await editShot(shot, makkah ? 'makkah' : mode, place, note.value.trim()));
        showShots([...results, ...shots.slice(results.length)]);
      }
      edited = results;
      status.textContent = 'Selesai. Cek hasilnya, lalu pakai untuk membuat lembar baru.';
      run.textContent = 'Pakai hasil ini';
    } catch (error) {
      status.textContent = (error as Error).message;
    } finally {
      wait?.close();
    }
    run.disabled = false;
  });
}
