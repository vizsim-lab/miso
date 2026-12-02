// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { CONFIG } from '../src/core/config.js';
import { IsochroneParams } from '../src/features/isochrones/isochrone-params.js';

function setUI({ time, bucketSize }) {
  document.body.innerHTML = `
    <input id="config-isochrone-time" type="number" value="${time}" />
    <select id="config-isochrone-bucket-size">
      <option value="5">5 min</option>
      <option value="10">10 min</option>
      <option value="20">20 min</option>
    </select>`;
  document.getElementById('config-isochrone-bucket-size').value = bucketSize;
}

describe('IsochroneParams', () => {
  beforeEach(() => setUI({ time: 30, bucketSize: '5' }));

  it('nimmt die erlaubten Bucket-Größen aus dem Auswahlfeld', () => {
    expect(IsochroneParams.allowedBucketSizes()).toEqual([5, 10, 20]);
  });

  it('fällt bei unbekannter Bucket-Größe auf die erste erlaubte zurück', () => {
    const sel = document.getElementById('config-isochrone-bucket-size');
    sel.innerHTML += '<option value="7">7</option>';
    sel.value = '7';
    sel.querySelector('option[value="7"]').remove();
    expect(IsochroneParams.getBucketSizeMin()).toBe(5);
  });

  it('rundet das Zeitlimit auf ein Vielfaches der Bucket-Größe (20 min → 60 min / 3 Buckets)', () => {
    setUI({ time: 55, bucketSize: '20' });
    IsochroneParams.syncTimeToBucketSize();
    const input = document.getElementById('config-isochrone-time');
    expect(input.value).toBe('60');
    expect(input.step).toBe('20');
    expect(CONFIG.ISOCHRONE_TIME_LIMIT).toBe(3600);
    expect(CONFIG.ISOCHRONE_BUCKETS).toBe(3);
  });

  it('begrenzt das Zeitlimit auf 120 min', () => {
    setUI({ time: 500, bucketSize: '10' });
    expect(IsochroneParams.getFromUI()).toEqual({ timeLimitSec: 7200, buckets: 12 });
  });
});
