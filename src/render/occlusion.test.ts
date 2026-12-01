import { describe, expect, it } from 'vitest';
import { SEGMENT, type SegmentMask } from '../tracking/segmenter';
import { buildBackgroundMask } from './occlusion';

describe('buildBackgroundMask', () => {
  it('keeps only background pixels, so the person stays uncovered', () => {
    const mask: SegmentMask = {
      data: Uint8Array.from([SEGMENT.BACKGROUND, SEGMENT.HAIR, SEGMENT.CLOTHES, SEGMENT.BACKGROUND]),
      width: 2,
      height: 2,
    };
    const target = { data: new Uint8ClampedArray(16), width: 2, height: 2 } as ImageData;
    buildBackgroundMask(mask, target);
    expect([3, 7, 11, 15].map((i) => target.data[i])).toEqual([255, 0, 0, 255]);
  });
});
