// Names for the choices a sheet records: its layout, backdrop and Edit AI place. Shared by Laporan
// and the gallery filters so both call a choice the same thing.

import { NO_BACKGROUND, SCENERY, STUDIO_BACKGROUNDS } from './backgrounds';
import type { AiPlace } from './ops/model';
import { LAYOUTS, PAPER_LABELS } from './photobooth';
import type { UsageKind } from './usage-stats';

/** The choice's name and a short note on what kind of choice it is. */
export function choiceLabel(report: UsageKind, id: string, aiPlaces: readonly AiPlace[]): [string, string] {
  if (report === 'layout') {
    const def = LAYOUTS.find((entry) => entry.id === id);
    return [`Layout ${id}`, def ? `${PAPER_LABELS[def.paper]} · ${def.cells.length} pose` : 'Layout lama'];
  }
  if (report === 'background') {
    if (id === 'upload') return ['Foto unggahan tamu', 'Unggah'];
    if (id === NO_BACKGROUND.id) return [NO_BACKGROUND.label, 'Kamera apa adanya'];
    const scenery = SCENERY.find((entry) => entry.id === id);
    if (scenery) return [scenery.label, id.startsWith('dusun-') ? 'Tempat Dusun Bambu' : 'Pemandangan'];
    return [STUDIO_BACKGROUNDS.find((entry) => entry.id === id)?.label ?? 'Latar dihapus', 'Studio'];
  }
  if (id === 'retouch') return ['Retouch saja', 'Latar tetap'];
  if (id === 'makkah') return ['Foto di Makkah', 'Baju ihram'];
  if (id === 'custom') return ['Tempat yang diketik staf', 'Deskripsi'];
  const place = aiPlaces.find((entry) => entry.id === id);
  return [place?.label ?? 'Tempat dihapus', place?.backgroundId ? 'Foto acuan' : 'Deskripsi'];
}
