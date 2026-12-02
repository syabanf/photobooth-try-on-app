import { describe, expect, it } from 'vitest';
import { usage, usageTrend, type UsageRecord } from './usage-stats';

const records: UsageRecord[] = [
  { kind: 'photobooth', createdAt: 10, layout: 'C', background: 'dusun-danau' },
  { kind: 'photobooth', createdAt: 20, layout: 'C', background: 'none' },
  { kind: 'photobooth', createdAt: 30, layout: 'A', background: 'dusun-danau' },
  { kind: 'ai', createdAt: 31, layout: 'A', background: 'dusun-danau', aiPlace: 'danau' },
  { kind: 'ai', createdAt: 40, layout: 'C', background: 'none', aiPlace: 'retouch' },
  // Saved before the reports recorded choices.
  { kind: 'photobooth', createdAt: 50, layout: 'B' },
  // Outside the period.
  { kind: 'photobooth', createdAt: 500, layout: 'L', background: 'snow' },
  { kind: 'preset', createdAt: 15, layout: null },
];

describe('usage', () => {
  it('counts layouts on photobooth sheets and their Edit AI remakes, busiest first', () => {
    const result = usage(records, 'layout', 0, 100);
    expect(result.rows).toEqual([
      { id: 'C', count: 3, share: 50 },
      { id: 'A', count: 2, share: 33 },
      { id: 'B', count: 1, share: 17 },
    ]);
    expect(result.total).toBe(6);
  });

  it('counts each backdrop once per run, and reports sheets saved before it was recorded', () => {
    const result = usage(records, 'background', 0, 100);
    expect(result.rows.map((row) => [row.id, row.count])).toEqual([
      ['dusun-danau', 2],
      ['none', 1],
    ]);
    expect(result.untracked).toBe(1);
  });

  it('counts Edit AI places, retouch included, inside the period only', () => {
    expect(usage(records, 'ai', 0, 35).rows).toEqual([{ id: 'danau', count: 1, share: 100 }]);
    expect(usage(records, 'ai', 0, 100).total).toBe(2);
  });
});

describe('usageTrend', () => {
  it('counts charted ids per bucket and folds the rest into the last slot', () => {
    const buckets = usageTrend(records, 'layout', [0, 25], 100, ['C']);
    expect(buckets).toEqual([
      { start: 0, end: 25, counts: [2, 0] },
      { start: 25, end: 100, counts: [1, 3] },
    ]);
  });
});
