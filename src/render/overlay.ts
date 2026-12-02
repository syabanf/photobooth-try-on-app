import { readMirror } from '../camera-source';

/** Resizes a canvas only when the size changes, since any assignment clears it. */
export function sizeCanvas(canvas: HTMLCanvasElement, width: number, height: number): void {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

/** The canvas over the camera, where the photobooth draws its backdrop. */
export class Overlay {
  readonly ctx: CanvasRenderingContext2D;

  constructor(readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unsupported');
    this.ctx = ctx;
    ctx.imageSmoothingQuality = 'high';
  }

  resize(width: number, height: number): void {
    sizeCanvas(this.canvas, width, height);
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}

/** What the viewer sees, mirrored when the screen is: the video, plus the backdrop overlay when there is one. */
export function captureFrame(video: HTMLVideoElement, overlay: HTMLCanvasElement | null): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = video.videoWidth;
  out.height = video.videoHeight;
  const ctx = out.getContext('2d')!;
  // Restore afterwards: callers draw on this canvas in screen orientation.
  ctx.save();
  if (readMirror()) {
    ctx.translate(out.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0);
  if (overlay) ctx.drawImage(overlay, 0, 0, out.width, out.height);
  ctx.restore();
  return out;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Gambar gagal disimpan.'))), type, quality);
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
