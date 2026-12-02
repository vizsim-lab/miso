// @vitest-environment jsdom
// Sichtbare Meldungen statt alert()/Konsole.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Utils } from '../src/shared/core/utils.js';

const toast = () => document.getElementById('toast');

beforeEach(() => {
  document.body.innerHTML = '<div id="toast" class="toast" hidden></div>';
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('Meldungen', () => {
  it('Hinweis verschwindet nach 4 s, Fehler nach 8 s', () => {
    Utils.showInfo('Hallo');
    expect([toast().hidden, toast().textContent, toast().dataset.type]).toEqual([false, 'Hallo', 'info']);
    vi.advanceTimersByTime(4000);
    expect(toast().hidden).toBe(true);

    Utils.showError('Kaputt');
    expect([toast().dataset.type, toast().getAttribute('role')]).toEqual(['error', 'alert']);
    vi.advanceTimersByTime(7000);
    expect(toast().hidden).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(toast().hidden).toBe(true);
  });

  it('neue Meldung ersetzt die alte; hideMessage(text) blendet nur genau diese aus', () => {
    Utils.showInfo('läuft …', { duration: 0 });
    Utils.showError('Fehler');
    Utils.hideMessage('läuft …');
    expect(toast().textContent).toBe('Fehler');
    expect(toast().hidden).toBe(false);
    Utils.hideMessage();
    expect(toast().hidden).toBe(true);
  });

  it('bleibt bei duration 0 stehen, Klick blendet aus; leerer Text blendet aus', () => {
    Utils.showInfo('steht', { duration: 0 });
    vi.advanceTimersByTime(60000);
    expect(toast().hidden).toBe(false);
    toast().click();
    expect(toast().hidden).toBe(true);
    Utils.showInfo('x');
    Utils.showInfo('');
    expect(toast().hidden).toBe(true);
  });
});
