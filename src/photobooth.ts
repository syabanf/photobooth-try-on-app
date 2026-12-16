// Photobooth: a timed run of shots composed onto a printed sheet. The layouts follow the photobooth
// master: A to D are 6x2 strips printed two to a 4x6 sheet, E to L are 4R (6x4) prints.

import { coverCrop, type Rect } from './fit';
import { token } from './theme';

export type BoothLayout = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L';

/** A space for words on the sheet: the caption, the date, or both. */
export interface CaptionSlot extends Rect {
  show: 'both' | 'title' | 'date';
}

export interface BoothSheet {
  width: number;
  height: number;
  /** Every photo window, with the shot it shows: a strip sheet repeats its shots on the second strip. */
  cells: (Rect & { shot: number })[];
  captions: CaptionSlot[];
}

export interface LayoutDef {
  id: BoothLayout;
  paper: 'strip' | '4r';
  /** One strip, or the whole 4R sheet, in pixels at 300 dpi. */
  width: number;
  height: number;
  cells: Rect[];
  captions: CaptionSlot[];
}

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const c = (x: number, y: number, w: number, h: number, show: CaptionSlot['show'] = 'both'): CaptionSlot => ({ x, y, w, h, show });
/** A 2x6 strip is 600 wide; photos sit inside a 40 px border. */
const stack = (top: number, count: number, height: number, gap: number) => Array.from({ length: count }, (_, i) => r(40, top + i * (height + gap), 520, height));

export const LAYOUTS: readonly LayoutDef[] = [
  { id: 'A', paper: 'strip', width: 600, height: 1800, cells: stack(40, 3, 390, 30), captions: [c(40, 1300, 520, 460)] },
  { id: 'B', paper: 'strip', width: 600, height: 1800, cells: stack(220, 3, 390, 30), captions: [c(40, 40, 520, 150, 'date'), c(40, 1480, 520, 280, 'title')] },
  { id: 'C', paper: 'strip', width: 600, height: 1800, cells: stack(40, 4, 330, 24), captions: [c(40, 1460, 520, 300)] },
  { id: 'D', paper: 'strip', width: 600, height: 1800, cells: stack(230, 4, 320, 24), captions: [c(40, 40, 520, 170, 'title'), c(40, 1600, 520, 160, 'date')] },
  { id: 'E', paper: '4r', width: 1800, height: 1200, cells: [r(50, 50, 1040, 620), r(50, 700, 547, 450), r(627, 700, 546, 450), r(1203, 700, 547, 450)], captions: [c(1120, 50, 630, 620)] },
  { id: 'F', paper: '4r', width: 1800, height: 1200, cells: [r(50, 50, 835, 460), r(915, 50, 835, 460), r(50, 540, 835, 460), r(915, 540, 835, 460)], captions: [c(50, 1020, 1700, 130)] },
  { id: 'G', paper: '4r', width: 1800, height: 1200, cells: [r(50, 50, 835, 535), r(915, 50, 835, 535), r(50, 615, 835, 535)], captions: [c(915, 615, 835, 535)] },
  { id: 'H', paper: '4r', width: 1800, height: 1200, cells: [r(50, 50, 835, 535), r(50, 615, 835, 535), r(915, 615, 835, 535)], captions: [c(915, 50, 835, 535)] },
  { id: 'I', paper: '4r', width: 1800, height: 1200, cells: [r(50, 50, 835, 535), r(50, 615, 835, 535)], captions: [c(915, 50, 835, 1100)] },
  { id: 'J', paper: '4r', width: 1800, height: 1200, cells: [r(50, 300, 835, 600), r(915, 300, 835, 600)], captions: [c(50, 50, 1700, 220, 'title'), c(50, 930, 1700, 220, 'date')] },
  { id: 'K', paper: '4r', width: 1200, height: 1800, cells: [r(50, 50, 1100, 730), r(50, 810, 1100, 730)], captions: [c(50, 1570, 1100, 180)] },
  { id: 'L', paper: '4r', width: 1800, height: 1200, cells: [r(50, 50, 1700, 930)], captions: [c(50, 1010, 1700, 140)] },
];

export const PAPER_LABELS: Record<LayoutDef['paper'], string> = { strip: 'Strip 6x2', '4r': '4R 6x4' };

export function layoutDef(id: BoothLayout): LayoutDef {
  return LAYOUTS.find((layout) => layout.id === id) ?? LAYOUTS[2];
}

/** Poses in a run: the photo windows on one strip, or on the 4R sheet. */
export function shotsFor(layout: BoothLayout): number {
  return layoutDef(layout).cells.length;
}

/** Where each photo and caption land on the printed sheet. Strips print twice, side by side on 4x6. */
export function boothSheet(layout: BoothLayout): BoothSheet {
  const def = layoutDef(layout);
  const copies = def.paper === 'strip' ? 2 : 1;
  const cells: BoothSheet['cells'] = [];
  const captions: CaptionSlot[] = [];
  for (let copy = 0; copy < copies; copy++) {
    const dx = copy * def.width;
    def.cells.forEach((cell, shot) => cells.push({ ...cell, x: cell.x + dx, shot }));
    for (const caption of def.captions) captions.push({ ...caption, x: caption.x + dx });
  }
  return { width: def.width * copies, height: def.height, cells, captions };
}

export interface BoothFrame {
  id: string;
  label: string;
  /** CSS custom properties from the theme, resolved when the sheet is drawn. */
  paper: string;
  ink: string;
}

export const FRAMES: readonly BoothFrame[] = [
  { id: 'paper', label: 'Kertas', paper: '--card', ink: '--ink' },
  { id: 'ink', label: 'Gelap', paper: '--ink', ink: '--on-ink' },
  { id: 'accent', label: 'Biru', paper: '--primary', ink: '--on-ink' },
  { id: 'canvas', label: 'Kanvas', paper: '--surface', ink: '--ink' },
];

/** The WE Family Playground mark printed on every sheet, loaded once; null when it cannot load. */
let weLogo: Promise<HTMLImageElement | null> | null = null;
function loadWeLogo(): Promise<HTMLImageElement | null> {
  weLogo ??= new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = '/we/we-logo-mark.png';
  });
  return weLogo;
}

/** Draws the shots onto one sheet with the WE logo, a caption and the date, ready to save or print. */
export async function composeBooth(
  shots: readonly HTMLCanvasElement[],
  layout: BoothLayout,
  frame: BoothFrame,
  caption: string,
  date: Date,
): Promise<HTMLCanvasElement> {
  const sheet = boothSheet(layout);
  const canvas = document.createElement('canvas');
  canvas.width = sheet.width;
  canvas.height = sheet.height;
  const ctx = canvas.getContext('2d')!;
  const paper = token(frame.paper);
  const ink = token(frame.ink);

  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, sheet.width, sheet.height);

  for (const cell of sheet.cells) {
    const shot = shots[cell.shot];
    if (!shot) continue;
    const crop = coverCrop(shot.width, shot.height, cell.h / cell.w);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(cell.x, cell.y, cell.w, cell.h, 12);
    ctx.clip();
    ctx.drawImage(shot, crop.x, crop.y, crop.w, crop.h, cell.x, cell.y, cell.w, cell.h);
    ctx.restore();
  }

  await document.fonts.load('700 40px "Poppins"').catch(() => undefined);
  const title = caption.trim() || 'Dusun Bambu';
  const day = date.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  const logo = await loadWeLogo();
  for (const slot of sheet.captions) {
    // The logo goes with the caption: above it in a tall space, to its left in a wide one.
    const words = logo && slot.show !== 'date' ? placeLogo(ctx, slot, logo) : slot;
    drawCaption(ctx, words, title, day, ink, frame.paper === '--accent' ? ink : token('--accent'));
  }
  return canvas;
}

/** Draws the logo in a caption slot and returns the space left for the words. */
function placeLogo(ctx: CanvasRenderingContext2D, slot: CaptionSlot, logo: HTMLImageElement): CaptionSlot {
  const aspect = logo.naturalWidth / logo.naturalHeight;
  if (slot.h > slot.w * 0.3) {
    const h = Math.min(slot.h * 0.32, (slot.w * 0.55) / aspect);
    const top = slot.y + slot.h * 0.06;
    ctx.drawImage(logo, slot.x + (slot.w - h * aspect) / 2, top, h * aspect, h);
    return { ...slot, y: top + h, h: slot.y + slot.h - (top + h) };
  }
  const h = slot.h * 0.75;
  const gap = h * 0.25;
  ctx.drawImage(logo, slot.x + gap, slot.y + (slot.h - h) / 2, h * aspect, h);
  return { ...slot, x: slot.x + h * aspect + gap * 2, w: slot.w - h * aspect - gap * 2 };
}

/** The caption and date centred in a slot, sized to fit its width and height. */
function drawCaption(ctx: CanvasRenderingContext2D, slot: CaptionSlot, title: string, day: string, ink: string, period: string): void {
  const centreX = slot.x + slot.w / 2;
  const lines = slot.show === 'both' ? 2 : 1;
  let size = Math.min(72, slot.h / (lines === 2 ? 2.2 : 1.6));
  ctx.textBaseline = 'middle';
  if (slot.show !== 'date') {
    ctx.font = `700 ${size}px "Poppins", system-ui, sans-serif`;
    while (size > 14 && ctx.measureText(`${title}.`).width > slot.w * 0.9) {
      size -= 2;
      ctx.font = `700 ${size}px "Poppins", system-ui, sans-serif`;
    }
    const y = slot.show === 'both' ? slot.y + slot.h / 2 - size * 0.45 : slot.y + slot.h / 2;
    const titleWidth = ctx.measureText(title).width;
    const startX = centreX - (titleWidth + ctx.measureText('.').width) / 2;
    ctx.textAlign = 'left';
    ctx.fillStyle = ink;
    ctx.fillText(title, startX, y);
    // The house headline ends with an accent period; on an accent sheet it falls back to ink.
    ctx.fillStyle = period;
    ctx.fillText('.', startX + titleWidth, y);
  }
  if (slot.show !== 'title') {
    const small = Math.max(14, Math.round((slot.show === 'date' ? Math.min(48, slot.h / 2.4) : size * 0.5)));
    ctx.font = `500 ${small}px "Poppins", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = ink;
    ctx.fillText(day, centreX, slot.show === 'both' ? slot.y + slot.h / 2 + size * 0.6 : slot.y + slot.h / 2);
    ctx.globalAlpha = 1;
  }
}

export interface BoothHooks {
  capture(): HTMLCanvasElement;
  countdown(seconds: number | null): void;
  flash(): void;
  shot(index: number, total: number, canvas: HTMLCanvasElement): void;
  cancelled(): boolean;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Counts down before every shot, then returns the captures, or null if the run was cancelled. */
export async function runBoothSession(
  total: number,
  countdownSeconds: number,
  hooks: BoothHooks,
): Promise<HTMLCanvasElement[] | null> {
  const shots: HTMLCanvasElement[] = [];
  for (let i = 0; i < total; i++) {
    for (let s = countdownSeconds; s > 0; s--) {
      if (hooks.cancelled()) return null;
      hooks.countdown(s);
      await wait(1000);
    }
    if (hooks.cancelled()) return null;
    hooks.countdown(null);
    hooks.flash();
    const shot = hooks.capture();
    shots.push(shot);
    hooks.shot(i, total, shot);
    await wait(700);
  }
  return shots;
}
