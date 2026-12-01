// Splits the person from the room behind them, for photobooth backdrops and studio cut-outs.

import { SEGMENT, type SegmentMask } from '../tracking/segmenter';

/** Marks every background pixel opaque, so a backdrop drawn through it covers the room and not the person. */
export function buildBackgroundMask(mask: SegmentMask, target: ImageData): void {
  const pixels = target.data;
  for (let i = 0; i < mask.data.length; i++) {
    pixels[i * 4 + 3] = mask.data[i] === SEGMENT.BACKGROUND ? 255 : 0;
  }
}

/** The box around every pixel at least this opaque, so a cut-out keeps the person and not the empty frame. */
const SOLID = 32;

function trim(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const { width, height } = canvas;
  const alpha = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[(y * width + x) * 4 + 3] < SOLID) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) throw new Error('Orangnya tidak terlihat di foto ini. Pilih foto lain.');
  const out = document.createElement('canvas');
  out.width = right - left + 1;
  out.height = bottom - top + 1;
  out.getContext('2d')!.drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/**
 * A copy of `photo` with the segmenter's background cut away, the edge softened by a short blur,
 * and cropped to the person.
 */
export function cutOut(photo: HTMLCanvasElement, mask: SegmentMask): HTMLCanvasElement {
  const shape = document.createElement('canvas');
  shape.width = mask.width;
  shape.height = mask.height;
  const pixels = new ImageData(mask.width, mask.height);
  buildBackgroundMask(mask, pixels);
  shape.getContext('2d')!.putImageData(pixels, 0, 0);
  const out = document.createElement('canvas');
  out.width = photo.width;
  out.height = photo.height;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(photo, 0, 0);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.filter = 'blur(2px)';
  ctx.drawImage(shape, 0, 0, out.width, out.height);
  return trim(out);
}
