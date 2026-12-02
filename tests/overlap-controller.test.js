// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl', async () => {
  const { createMaplibreStub } = await import('./helpers/maplibre-stub.js');
  return { default: createMaplibreStub() };
});

const { OverlapController } = await import('../src/features/isochrones/overlap-controller.js');

describe('OverlapController.getMixedBucketSizeMessage', () => {
  it('meldet nichts bei gleicher Bucket-Größe, auch wenn die Zeitlimits verschieden sind', () => {
    const msg = OverlapController.getMixedBucketSizeMessage([
      { time_limit: 1500, buckets: 5 },
      { time_limit: 1800, buckets: 6 }
    ]);
    expect(msg).toBeNull();
  });

  it('weist auf verschiedene Bucket-Größen hin', () => {
    const msg = OverlapController.getMixedBucketSizeMessage([
      { time_limit: 1800, buckets: 6 },
      { time_limit: 3600, buckets: 3 }
    ]);
    expect(msg).toMatch(/Unterschiedliche Bucket-Größen \(5 \/ 20 min\)/);
  });
});
