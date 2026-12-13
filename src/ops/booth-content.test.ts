import { describe, expect, it } from 'vitest';
import { SCENERY } from '../backgrounds';
import { LAYOUTS } from '../photobooth';
import { DEFAULT_AI_PLACES, withBoothDefaults } from './booth-content';

describe('booth content', () => {
  it('offers the one-photo layout and every backdrop when nothing was saved', () => {
    const content = withBoothDefaults(null);
    expect(LAYOUTS.filter((layout) => !content.hiddenLayouts.includes(layout.id)).map((layout) => layout.id)).toEqual(['L']);
    expect(content.hiddenBackgrounds).toEqual([]);
    expect(content.aiEnabled).toBe(true);
    expect(content.aiPlaces.length).toBe(DEFAULT_AI_PLACES.length);
  });

  it('keeps what staff saved and fills in newer fields', () => {
    const content = withBoothDefaults({ hiddenLayouts: ['B'], aiEnabled: false });
    expect(content.hiddenLayouts).toEqual(['B']);
    expect(content.aiEnabled).toBe(false);
    expect(content.hiddenBackgrounds).toEqual([]);
  });

  it('points every default place at a backdrop photo that exists', () => {
    const ids = new Set(SCENERY.map((background) => background.id));
    for (const place of DEFAULT_AI_PLACES) expect(ids.has(place.backgroundId!)).toBe(true);
  });
});

describe('per-booth setup', () => {
  it('applies a booth its own choices and leaves other booths on the defaults', async () => {
    const { contentFor } = await import('./booth-content');
    const content = withBoothDefaults({
      hiddenLayouts: ['A'],
      booths: { saung: { hiddenLayouts: ['B', 'C'], hiddenBackgrounds: ['snow'], aiEnabled: false, hiddenAiPlaces: ['danau'] } },
    });
    const saung = contentFor(content, 'saung');
    expect(saung.hiddenLayouts).toEqual(['B', 'C']);
    expect(saung.aiEnabled).toBe(false);
    expect(saung.aiPlaces.find((place) => place.id === 'danau')!.active).toBe(false);
    expect(saung.aiPlaces.find((place) => place.id === 'kabin')!.active).toBe(true);
    expect(contentFor(content, 'other').hiddenLayouts).toEqual(['A']);
    expect(contentFor(content, null).hiddenLayouts).toEqual(['A']);
  });
});
