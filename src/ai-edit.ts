// Edit AI on Pilih frame, before the sheet prints: the guest or staff pick a new background, the booth
// server sends each shot to the local face-generate server (scripts/face-generate.mjs), whose
// /api/generate draws the faces into the Dusun Bambu photo of the place picked, the same call as
// Photobooth AI, and the edited shots go back into the same sheet layout. The places come from
// Konten booth. A retouch and typed places need a model that edits a whole photo, which the local
// server does not have, so the dialog offers moving to a place only.

import { SCENERY, loadBackground, type Background } from './backgrounds';
import { openDialog, waitScreen } from './dialogs';
import { stepBackScale } from './faces';
import { coverCrop } from './fit';
import type { AiPlace } from './ops/model';
import { detectFaces } from './tracking/face';

type Mode = 'background' | 'retouch' | 'both';

/**
 * The modes the dialog offers. Retouch and Tempat + retouch went through the face-generate server's
 * selfie endpoint, which the booth no longer calls, so moving to a place is the one left and the
 * picker stays hidden while it is.
 */
const MODES: readonly [Mode, string, string][] = [['background', 'Pindah tempat', 'Wajahmu dipakai, badan, baju dan pose digambar baru']];

/** The backdrop photo a place sends along, if it has one: a face-generate server photo, or a built-in scenery. */
const photoOf = (place: AiPlace): Background | undefined =>
  place.photoUrl
    ? { id: place.id, label: place.label, kind: 'image', src: place.photoUrl, thumb: place.photoUrl }
    : SCENERY.find((background) => background.id === place.backgroundId);

/** Where the people go: a venue photo sent as a reference, or a place staff describe in words. */
interface Place {
  /** A background on the face-generate server, sent by its file name. */
  backgroundName?: string;
  reference?: string;
  text?: string;
}

/** Fills the canvas with a picture, cutting what does not fit its shape. */
function drawCover(canvas: HTMLCanvasElement, picture: HTMLImageElement | ImageBitmap): void {
  const crop = coverCrop(picture.width, picture.height, canvas.height / canvas.width);
  canvas.getContext('2d')!.drawImage(picture, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);
}

/** A venue photo as a JPEG data URL, cut to the shot's shape: the model adds the people to it as it is. */
async function referenceOf(background: Background, shot: HTMLCanvasElement): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = 1536;
  canvas.height = Math.round((1536 * shot.height) / shot.width);
  drawCover(canvas, (await loadBackground(background)).image!);
  return canvas.toDataURL('image/jpeg', 0.9);
}

/** True when the booth server knows the local AI server (FACEGEN_URL); false on any other device. */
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

/**
 * The shot as if the camera stood further back: shrunk on a grey margin until its biggest face is
 * small. The model copies head size from what it sees, so a close face would come back too big.
 */
async function stepBack(shot: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const scale = await detectFaces(shot).then(stepBackScale, (error) => {
    console.warn('Edit AI: no face size, sending the shot as it is', error);
    return 1;
  });
  if (scale === 1) return shot;
  const out = document.createElement('canvas');
  // At least 1536 wide, so the shrunken faces keep their detail.
  out.width = Math.max(shot.width, 1536);
  out.height = Math.round((out.width * shot.height) / shot.width);
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, out.width, out.height);
  const w = out.width * scale;
  const h = out.height * scale;
  ctx.drawImage(shot, (out.width - w) / 2, (out.height - h) / 2, w, h);
  return out;
}

/** Sends one shot to the booth server and returns the edit in the shot's own shape. */
async function editShot(shot: HTMLCanvasElement, mode: Mode | 'preset', place: Place, note: string): Promise<HTMLCanvasElement> {
  // A retouch keeps the picture, and a template already has its people placed.
  const sent = mode === 'retouch' || mode === 'preset' ? shot : await stepBack(shot);
  const response = await fetch('/api/ai/edit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: sent.toDataURL('image/jpeg', 0.9), width: shot.width, height: shot.height, mode, backgroundName: place.backgroundName, reference: place.reference, background: place.text, note }),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `Edit AI gagal (${response.status}).`);
  const picture = await createImageBitmap(await response.blob());
  const out = document.createElement('canvas');
  // Keep the model's extra pixels, since the people are small. A template prints at its own size.
  const grow = mode === 'preset' ? 1 : Math.max(1, picture.width / shot.width);
  out.width = Math.round(shot.width * grow);
  out.height = Math.round(shot.height * grow);
  drawCover(out, picture);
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
  for (const place of places) {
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
      art.textContent = '✨';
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
 * Opens the Edit AI dialog for a run's shots. `apply` gets the edited shots when the guest keeps them, and
 * what the reports count: the place id, 'custom' for a typed place, or 'retouch' for a retouch alone.
 */
export function openAiEdit(shots: readonly HTMLCanvasElement[], places: readonly AiPlace[], apply: (edited: HTMLCanvasElement[], aiPlace: string) => void): void {
  let mode: Mode = MODES[0][0];
  let chosen: AiPlace | undefined = places[0];
  let edited: HTMLCanvasElement[] | null = null;
  let used = '';

  const custom = textInput('Atau tulis tempat lain');
  const note = textInput('Catatan tambahan');
  const backgroundField = field('Latar Dusun Bambu', placeGrid(places, chosen, (picked) => {
    chosen = picked;
    custom.value = '';
    changed();
  }));
  const modeField = field('Mau diapakan?', choiceGrid(MODES, mode, (value) => {
    mode = value;
    backgroundField.hidden = custom.hidden = value === 'retouch';
    changed();
  }));
  for (const input of [custom, note]) input.addEventListener('input', () => changed());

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
  status.textContent = `${shots.length} foto akan diproses server AI lokal. Tiap foto butuh sekitar 1 menit.`;

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-outline';
  cancel.textContent = 'Batal';
  cancel.dataset.close = '';
  const run = document.createElement('button');
  run.type = 'button';
  run.className = 'btn btn-primary';
  run.textContent = 'Proses dengan AI';

  /**
   * A new mode, place or note after a result asks the AI again: Pakai hasil ini would otherwise keep
   * a photo made with the earlier choice. The shots go back to the originals until then.
   */
  function changed(): void {
    if (!edited) return;
    edited = null;
    showShots(shots);
    run.textContent = 'Proses dengan AI';
    status.textContent = 'Pilihan berubah. Ketuk Proses dengan AI untuk membuat hasil baru.';
  }

  // The photo on one side and the choices on the other, so a booth screen shows it all at once.
  const view = document.createElement('div');
  view.className = 'ai-view';
  view.append(strip, status);
  const texts = document.createElement('div');
  texts.className = 'ai-texts';
  texts.append(custom, note);
  const controls = document.createElement('div');
  controls.className = 'ai-controls';
  if (MODES.length > 1) controls.append(modeField);
  controls.append(backgroundField, texts);

  const dialog = openDialog({
    title: 'Edit AI',
    description: 'Ganti latar semua foto di lembar ini. Hasilnya dipakai di lembar yang akan dicetak.',
    body: [view, controls],
    footer: [cancel, run],
  });
  dialog.root.querySelector('.dialog')!.classList.add('ai-dialog');

  run.addEventListener('click', async () => {
    if (edited) {
      apply(edited, used);
      dialog.close();
      return;
    }
    run.disabled = true;
    const results: HTMLCanvasElement[] = [];
    let wait: ReturnType<typeof waitScreen> | null = null;
    try {
      const typed = custom.value.trim();
      const photo = chosen && photoOf(chosen);
      if (mode !== 'retouch' && !typed && !chosen) throw new Error('Pilih latar atau tulis tempatnya.');
      const place: Place = mode === 'retouch' ? {} : typed ? { text: typed } : chosen!.photoUrl ? { backgroundName: chosen!.id } : photo ? { reference: await referenceOf(photo, shots[0]) } : { text: chosen!.prompt };
      used = mode === 'retouch' ? 'retouch' : typed ? 'custom' : chosen!.id;
      // Each shot takes the local GPU about a minute.
      wait = waitScreen('Silakan tunggu', 'AI sedang mengedit fotomu. Jangan tutup halaman ini.', 40_000);
      for (const [index, shot] of shots.entries()) {
        const text = `Memproses foto ${index + 1} dari ${shots.length}…`;
        status.textContent = text;
        wait.step(index, shots.length, text);
        results.push(await editShot(shot, mode, place, note.value.trim()));
        showShots([...results, ...shots.slice(results.length)]);
      }
      edited = results;
      status.textContent = 'Selesai. Cek hasilnya, lalu pakai di lembar fotomu.';
      run.textContent = 'Pakai hasil ini';
    } catch (error) {
      status.textContent = (error as Error).message;
    } finally {
      wait?.close();
    }
    run.disabled = false;
  });
}
