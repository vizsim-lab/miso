// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('maplibre-gl', async () => {
  const { createMaplibreStub } = await import('./helpers/maplibre-stub.js');
  return { default: createMaplibreStub() };
});

const { OverlapController } = await import('../src/features/isochrones/overlap-controller.js');
const { State } = await import('../src/shared/core/state.js');
const { OverlapRenderer } = await import('../src/features/isochrones/overlap-renderer.js');

const starts = [
  { id: 1, time_limit: 1500, buckets: 5 }, // 5-min-Buckets, 25 min
  { id: 2, time_limit: 3600, buckets: 3 }  // 20-min-Buckets, 60 min
];
const settings = (over) => State.setOptimizationSettings({ includedIsochroneIds: null, linkBudgets: true, globalBudgetMin: null, budgetMinByIsochroneId: {}, ...over });

describe('Zeitbudgets in Minuten', () => {
  afterEach(() => settings({}));

  it('ohne Budget: jeder Start bis zu seinem Zeitlimit', () => {
    settings({});
    expect(OverlapController.getOptimizationSelectionAndBudgets(starts).budgetsSec).toEqual([1500, 3600]);
  });

  it('gekoppeltes Budget gilt für alle, höchstens bis zum eigenen Zeitlimit', () => {
    settings({ globalBudgetMin: 40 });
    expect(OverlapController.getOptimizationSelectionAndBudgets(starts).budgetsSec).toEqual([1500, 2400]);
  });

  it('einzelne Budgets, wenn nicht gekoppelt', () => {
    settings({ linkBudgets: false, globalBudgetMin: 40, budgetMinByIsochroneId: { 1: 10 } });
    expect(OverlapController.getOptimizationSelectionAndBudgets(starts).budgetsSec).toEqual([600, 2400]);
  });

  it('Regler-Bereich: kleinste Bucket-Größe bis größtes Zeitlimit', () => {
    expect(OverlapController._globalBudgetRange(starts)).toEqual({ stepMin: 5, maxMin: 60 });
  });

  it('nur ausgewählte Starts zählen', () => {
    settings({ includedIsochroneIds: [2] });
    const { includedSaved, budgetsSec } = OverlapController.getOptimizationSelectionAndBudgets(starts);
    expect(includedSaved.map(s => s.id)).toEqual([2]);
    expect(budgetsSec).toEqual([3600]);
  });
});

describe('Farben der Einzugsgebiete', () => {
  it('eigene Farben, wenn sie sich unterscheiden', () => {
    expect(OverlapRenderer.catchmentColors([{ color: '#ef4444' }, { color: '#22C55E' }])).toEqual(['#ef4444', '#22c55e']);
  });

  it('Palette, wenn Starts dieselbe Farbe haben', () => {
    const colors = OverlapRenderer.catchmentColors([{ color: '#3388ff' }, { color: '#3388ff' }, { color: '#ef4444' }]);
    expect(new Set(colors).size).toBe(3);
  });
});
