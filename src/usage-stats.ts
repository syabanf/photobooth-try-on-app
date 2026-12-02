// The usage reports: which layouts, backdrops and Edit AI places guests pick. Counted from the sheets
// saved on this device. Pure, so it is tested alone.

import type { ShotKind } from './gallery';

export type UsageKind = 'layout' | 'background' | 'ai';

export interface UsageRecord {
  kind: ShotKind;
  createdAt: number;
  layout?: string | null;
  background?: string | null;
  aiPlace?: string | null;
}

export interface UsageRow {
  id: string;
  count: number;
  /** Whole percent of the counted sheets. */
  share: number;
}

export interface Usage {
  rows: UsageRow[];
  /** Sheets that count toward this report. */
  total: number;
  /** Sheets of the right kind saved before this report recorded the choice. */
  untracked: number;
}

/** Which sheets each report reads, and what it reads from them. */
const REPORTS: Record<UsageKind, { kinds: ShotKind[]; pick: (record: UsageRecord) => string | null | undefined }> = {
  // Both photobooth sheets and their Edit AI remakes print on a layout.
  layout: { kinds: ['photobooth', 'ai'], pick: (record) => record.layout },
  // The backdrop is chosen once per run, so the Edit AI remake of a run does not count again.
  background: { kinds: ['photobooth'], pick: (record) => record.background },
  ai: { kinds: ['ai'], pick: (record) => record.aiPlace },
};

export function usage(records: readonly UsageRecord[], report: UsageKind, from: number, to: number): Usage {
  const { kinds, pick } = REPORTS[report];
  const counts = new Map<string, number>();
  let untracked = 0;
  for (const record of records) {
    if (!kinds.includes(record.kind) || record.createdAt < from || record.createdAt >= to) continue;
    const id = pick(record);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    else untracked += 1;
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const rows = [...counts]
    .map(([id, count]) => ({ id, count, share: Math.round((count / total) * 100) }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return { rows, total, untracked };
}

export interface UsageBucket {
  /** Start of the bucket, inclusive. The next bucket's start (or the period's end) closes it. */
  start: number;
  end: number;
  /** Sheets per id in `ids` order, then one last count for every other id. */
  counts: number[];
}

/** Splits the period into buckets and counts each charted id per bucket, the rest folded into "other". */
export function usageTrend(records: readonly UsageRecord[], report: UsageKind, starts: readonly number[], end: number, ids: readonly string[]): UsageBucket[] {
  const { kinds, pick } = REPORTS[report];
  const buckets = starts.map((start, index) => ({ start, end: starts[index + 1] ?? end, counts: new Array<number>(ids.length + 1).fill(0) }));
  for (const record of records) {
    const id = kinds.includes(record.kind) ? pick(record) : null;
    if (!id) continue;
    const bucket = buckets.find((entry) => record.createdAt >= entry.start && record.createdAt < entry.end);
    if (!bucket) continue;
    const slot = ids.indexOf(id);
    bucket.counts[slot === -1 ? ids.length : slot] += 1;
  }
  return buckets;
}
