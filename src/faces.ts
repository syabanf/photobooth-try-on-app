// Face crops for AI presets: the box around a detected face, with room for hair and chin, cut from
// the camera picture the way the screen shows it.

/** A face landmark, in the 0..1 coordinates MediaPipe reports. */
export interface LandmarkLike {
  x: number;
  y: number;
}

/** The face outline, in polygon order: the landmarks around the forehead, cheeks and chin. */
export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
] as const;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Portrait crops: 4 wide by 5 tall, like a headshot. */
export const FACE_ASPECT = 4 / 5;

/**
 * The headshot box in camera pixels: the face outline grown to take in hair, ears and a little
 * neck, shaped 4:5, and kept inside the picture.
 */
export function faceBox(landmarks: readonly LandmarkLike[], width: number, height: number): Box {
  const xs = FACE_OVAL.map((index) => landmarks[index].x * width);
  const ys = FACE_OVAL.map((index) => landmarks[index].y * height);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const faceWidth = right - left;
  const faceHeight = bottom - top;

  // Centre a little above the face's middle, so hair fits above and the chin keeps some neck.
  const cx = (left + right) / 2;
  const cy = top + faceHeight * 0.42;
  let boxHeight = Math.max(faceHeight * 1.9, (faceWidth * 1.75) / FACE_ASPECT);
  let boxWidth = boxHeight * FACE_ASPECT;
  // A face near the edge, or very close to the lens, gets a smaller box rather than a stretched one.
  const fit = Math.min(1, width / boxWidth, height / boxHeight);
  boxWidth *= fit;
  boxHeight *= fit;
  const x = Math.min(Math.max(0, cx - boxWidth / 2), width - boxWidth);
  const y = Math.min(Math.max(0, cy - boxHeight / 2), height - boxHeight);
  return { x, y, width: boxWidth, height: boxHeight };
}

/** How tall the biggest face may be, as a share of the picture, before Edit AI copies it too big. */
const FACE_SHARE = 0.18;

/** How much to shrink a shot so its biggest face, forehead to chin, reads as seen from a distance. */
export function stepBackScale(faces: readonly (readonly LandmarkLike[])[]): number {
  const biggest = Math.max(0, ...faces.map((face) => face[152].y - face[10].y));
  return biggest > FACE_SHARE ? Math.max(0.3, FACE_SHARE / biggest) : 1;
}

/** Cuts the headshot out of the camera picture at `size` pixels tall, mirrored like the screen. */
export function cropFace(video: HTMLVideoElement, landmarks: readonly LandmarkLike[], size = 640): HTMLCanvasElement {
  const width = video.videoWidth;
  const height = video.videoHeight;
  const box = faceBox(landmarks, width, height);
  const canvas = document.createElement('canvas');
  canvas.height = size;
  canvas.width = Math.round(size * FACE_ASPECT);
  const ctx = canvas.getContext('2d')!;
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, box.x, box.y, box.width, box.height, 0, 0, canvas.width, canvas.height);
  return canvas;
}
