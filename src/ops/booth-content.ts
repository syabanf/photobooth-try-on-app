// What the photobooth offers guests, set by staff on the Konten booth page: which layouts and
// backdrops show, whether Edit AI is on, and the places Edit AI can put people in. Saved in the
// business document; the photobooth reads it without sign-in from /api/public/booth-content.

import { LAYOUTS } from '../photobooth';
import type { AiPlace, BoothContent, BoothSetup } from './model';

/** Sent on window when Konten booth saves, so the photobooth in the same window updates at once. */
export const BOOTH_CONTENT_EVENT = 'vto:booth-content';

const place = (id: string, label: string, backgroundId: string): AiPlace => ({ id, label, backgroundId, prompt: '', active: true });

/** Every Dusun Bambu photo starts as an Edit AI place. The ids match SCENERY in src/backgrounds.ts. */
export const DEFAULT_AI_PLACES: readonly AiPlace[] = [
  place('kabin', 'Kabin bambu', 'dusun-kabin'),
  place('sarang', 'Rumah sarang', 'dusun-sarang'),
  place('danau', 'Danau Purbasari', 'dusun-danau'),
  place('jembatan', 'Jembatan hutan', 'dusun-jembatan'),
  place('taman', 'Taman kolam', 'dusun-taman'),
  place('kabin-malam', 'Kabin malam', 'dusun-kabin-malam'),
  place('restoran', 'Restoran bambu', 'dusun-restoran'),
  place('we', 'WE Playground', 'dusun-we'),
];

/** New booths offer the one-photo sheet alone; staff switch the others on in Konten booth. */
const START_HIDDEN = LAYOUTS.filter((layout) => layout.cells.length > 1).map((layout) => layout.id);

export function defaultBoothContent(): BoothContent {
  return { hiddenLayouts: [...START_HIDDEN], hiddenBackgrounds: [], aiEnabled: true, aiPlaces: DEFAULT_AI_PLACES.map((entry) => ({ ...entry })), booths: {} };
}

/** A saved value with the fields a newer app added filled in. */
export function withBoothDefaults(saved: Partial<BoothContent> | null | undefined): BoothContent {
  return { ...defaultBoothContent(), ...saved };
}

/** A booth's setup: its own when the wizard saved one, otherwise the defaults. */
export function setupOf(content: BoothContent, pointId: string | null): BoothSetup {
  return (pointId && content.booths[pointId]) || { hiddenLayouts: content.hiddenLayouts, hiddenBackgrounds: content.hiddenBackgrounds, aiEnabled: content.aiEnabled, hiddenAiPlaces: [] };
}

/** What one booth shows: its setup applied over the library. A place switched off in the library stays off. */
export function contentFor(content: BoothContent, pointId: string | null): BoothContent {
  const setup = setupOf(content, pointId);
  return {
    ...content,
    hiddenLayouts: setup.hiddenLayouts,
    hiddenBackgrounds: setup.hiddenBackgrounds,
    aiEnabled: setup.aiEnabled,
    aiPlaces: content.aiPlaces.map((place) => ({ ...place, active: place.active && !setup.hiddenAiPlaces.includes(place.id) })),
  };
}

/** The booth this computer runs as, saved by "Pakai di sini" on Booth; guests' screens read it too. */
export const DEVICE_POINT_KEY = 'vto:device-point';

/** The content the booth server holds; the defaults when there is no server or it cannot answer. */
export async function fetchBoothContent(): Promise<BoothContent> {
  try {
    const response = await fetch('/api/public/booth-content', { cache: 'no-store' });
    if (response.ok) return withBoothDefaults(await response.json());
  } catch {
    // Offline or no booth server: the booth shows what a new one does.
  }
  return defaultBoothContent();
}
