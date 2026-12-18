// The bill's camera side: the faces the venue cameras caught today, scrolling up on their own, so
// a guest waiting to pay may spot themselves. The faces come from the face-generate server through
// /api/facegen/faces; with no server, or no face yet, a line says so instead.

import { el } from "./ops/ui/kit";

/** How often the list is read again while the bill is open. */
const REFRESH_MS = 60_000;
/** Scroll speed, in screen pixels a second. */
const SPEED = 40;
const MAX_FACES = 60;

export interface FaceReel {
  stage: HTMLElement;
  start(): void;
  stop(): void;
}

interface Face {
  id: string;
  url: string;
}

async function caughtFaces(): Promise<Face[]> {
  const response = await fetch("/api/facegen/faces", {
    credentials: "same-origin",
  });
  if (!response.ok) return [];
  const { faces = [] } = (await response.json()) as { faces?: Face[] };
  return faces.slice(0, MAX_FACES);
}

export function mountFaceReel(): FaceReel {
  const stage = el("div", "face-reel");
  const window_ = el("div", "face-reel-window");
  const track = el("div", "face-reel-track");
  const caption = el(
    "p",
    "face-reel-caption",
    "Wajah yang tertangkap kamera hari ini",
  );
  window_.append(track);
  stage.append(window_, caption);
  let timer = 0;
  let frame = 0;
  /** Counts starts and stops, so a slow read cannot draw after the guest moved on. */
  let turn = 0;
  let shown = "";
  let offset = 0;
  let last = 0;

  function grid(faces: Face[]): HTMLElement {
    const block = el("div", "face-reel-grid");
    for (const face of faces) {
      const image = document.createElement("img");
      image.src = face.url;
      image.alt = "";
      image.decoding = "async";
      block.append(image);
    }
    return block;
  }

  /** Scrolls the faces up; the list is drawn twice, so it wraps without a jump. */
  function scroll(now: number): void {
    const block = track.firstElementChild as HTMLElement | null;
    const height = block?.offsetHeight ?? 0;
    const looping = track.childElementCount === 2;
    if (looping && height) {
      offset = (offset + ((now - (last || now)) / 1000) * SPEED) % height;
      track.style.transform = `translateY(${-offset}px)`;
    }
    last = now;
    frame = requestAnimationFrame(scroll);
  }

  async function load(): Promise<void> {
    const mine = turn;
    const faces = await caughtFaces().catch(() => []);
    if (mine !== turn) return;
    const key = faces.map((face) => face.id).join("\n");
    if (key !== shown) {
      shown = key;
      stage.dataset.empty = String(!faces.length);
      caption.textContent = faces.length
        ? "Wajah yang tertangkap kamera hari ini"
        : "Belum ada wajah tertangkap kamera hari ini";
      track.replaceChildren(...(faces.length ? [grid(faces)] : []));
      track.style.transform = "";
      offset = 0;
      // Faces that fit on screen stand still; more than that scroll, drawn twice to wrap.
      requestAnimationFrame(() => {
        if (mine !== turn || !track.firstElementChild) return;
        if (
          (track.firstElementChild as HTMLElement).offsetHeight >
          window_.clientHeight
        )
          track.append(grid(faces));
      });
    }
    timer = window.setTimeout(() => void load(), REFRESH_MS);
  }

  function stop(): void {
    turn += 1;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  }

  return {
    stage,
    start() {
      stop();
      last = 0;
      frame = requestAnimationFrame(scroll);
      void load();
    },
    stop,
  };
}
