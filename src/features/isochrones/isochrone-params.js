// ==== Isochrone-Parameter Helper ====

import { CONFIG } from '../../core/config.js';
import { Utils } from '../../shared/core/utils.js';

export const IsochroneParams = {
  /**
   * Erlaubte Bucket-Größen (Min.) = die Optionen des Auswahlfelds, damit Code und UI nicht auseinanderlaufen.
   * @param {string} selectId - ID des <select> (Hauptpanel oder Bearbeiten-Dialog)
   * @returns {number[]}
   */
  allowedBucketSizes(selectId = 'config-isochrone-bucket-size') {
    const el = document.getElementById(selectId);
    const sizes = el ? Array.from(el.options || []).map(o => parseInt(o.value, 10)).filter(v => v > 0) : [];
    return sizes.length ? sizes : [5, 10, 20];
  },

  getBucketSizeMin() {
    const el = document.getElementById('config-isochrone-bucket-size');
    const v = el ? parseInt(el.value, 10) : 5;
    const allowed = this.allowedBucketSizes();
    const size = allowed.includes(v) ? v : allowed[0];
    if (CONFIG) CONFIG.ISOCHRONE_BUCKET_SIZE_MIN = size;
    return size;
  },

  syncTimeToBucketSize() {
    const timeInput = Utils.getElement('#config-isochrone-time');
    const bucketSizeMin = this.getBucketSizeMin();
    if (!timeInput) return bucketSizeMin;
    timeInput.min = bucketSizeMin;
    timeInput.step = bucketSizeMin;
    const max = 120;
    timeInput.max = max;
    let timeMin = parseInt(timeInput.value, 10) || bucketSizeMin;
    const rounded = Math.round(timeMin / bucketSizeMin) * bucketSizeMin;
    timeMin = Math.max(bucketSizeMin, Math.min(max, rounded));
    timeInput.value = timeMin;
    CONFIG.ISOCHRONE_TIME_LIMIT = timeMin * 60;
    CONFIG.ISOCHRONE_BUCKETS = Math.round(timeMin / bucketSizeMin);
    return bucketSizeMin;
  },

  getFromUI() {
    const timeEl = document.getElementById('config-isochrone-time');
    const bucketSizeMin = this.getBucketSizeMin();
    let timeMin = parseInt(timeEl?.value || '10', 10) || 10;
    timeMin = Math.round(timeMin / bucketSizeMin) * bucketSizeMin;
    timeMin = Math.max(bucketSizeMin, Math.min(120, timeMin));
    CONFIG.ISOCHRONE_BUCKET_SIZE_MIN = bucketSizeMin;
    CONFIG.ISOCHRONE_TIME_LIMIT = timeMin * 60;
    CONFIG.ISOCHRONE_BUCKETS = Math.round(timeMin / bucketSizeMin);
    return { timeLimitSec: CONFIG.ISOCHRONE_TIME_LIMIT, buckets: CONFIG.ISOCHRONE_BUCKETS };
  }
};

