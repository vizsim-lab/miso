import { describe, expect, it } from 'vitest';
import { getTimeBucketLabel } from '../src/features/isochrones/time-labels.js';

describe('getTimeBucketLabel', () => {
  it('beschriftet 5-Minuten-Buckets', () => {
    expect(getTimeBucketLabel(0, 1800, 6)).toBe('0–5 min');
    expect(getTimeBucketLabel(5, 1800, 6)).toBe('25–30 min');
  });

  it('rundet krumme Bucket-Grenzen auf ganze Minuten', () => {
    // 600 s in 4 Buckets = 150 s pro Bucket → 2,5–5 min
    expect(getTimeBucketLabel(1, 600, 4)).toBe('3–5 min');
  });
});
