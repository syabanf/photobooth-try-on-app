import { describe, expect, it, vi } from 'vitest';
import { LAYOUTS, boothSheet, runBoothSession, shotsFor, type BoothHooks } from './photobooth';

describe('layout master', () => {
  it('has the twelve layouts with their pose counts', () => {
    expect(LAYOUTS.map((layout) => `${layout.id}${shotsFor(layout.id)}`).join(' ')).toBe('A3 B3 C4 D4 E4 F4 G3 H3 I2 J2 K2 L1');
  });

  it('prints a strip twice, side by side, with the same shots on each', () => {
    const sheet = boothSheet('C');
    expect(sheet.width).toBe(1200);
    expect(sheet.cells).toHaveLength(8);
    expect(sheet.cells.map((cell) => cell.shot)).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
    expect(sheet.cells[4].x).toBe(sheet.cells[0].x + 600);
  });

  it('keeps every photo and caption inside the sheet, apart from each other', () => {
    for (const { id } of LAYOUTS) {
      const sheet = boothSheet(id);
      const boxes = [...sheet.cells, ...sheet.captions];
      for (const box of boxes) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(sheet.width);
        expect(box.y + box.h).toBeLessThanOrEqual(sheet.height);
      }
      boxes.forEach((a, i) =>
        boxes.slice(i + 1).forEach((b) => {
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlap, `layout ${id}`).toBe(false);
        }),
      );
    }
  });
});

describe('runBoothSession', () => {
  function hooks(cancelAfter = Infinity): BoothHooks & { counts: (number | null)[] } {
    let captures = 0;
    const counts: (number | null)[] = [];
    return {
      counts,
      capture: () => {
        captures += 1;
        return { width: 4, height: 3 } as HTMLCanvasElement;
      },
      countdown: (s) => counts.push(s),
      flash: () => undefined,
      shot: () => undefined,
      cancelled: () => captures >= cancelAfter,
    };
  }

  it('counts down before every shot and returns them all', async () => {
    vi.useFakeTimers();
    const h = hooks();
    const run = runBoothSession(2, 3, h);
    await vi.runAllTimersAsync();
    const shots = await run;
    expect(shots).toHaveLength(2);
    expect(h.counts).toEqual([3, 2, 1, null, 3, 2, 1, null]);
    vi.useRealTimers();
  });

  it('stops and returns null once cancelled', async () => {
    vi.useFakeTimers();
    const run = runBoothSession(4, 1, hooks(1));
    await vi.runAllTimersAsync();
    expect(await run).toBeNull();
    vi.useRealTimers();
  });
});
