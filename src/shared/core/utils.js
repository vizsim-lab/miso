// ==== Utility-Funktionen ====

const toastState = { timer: null, text: '' }; // aktuelle Meldung (#toast)

export const Utils = {
  /**
   * Validiert und normalisiert eine Zahl
   * @param {number|string} value - Der zu validierende Wert
   * @param {number} min - Minimalwert
   * @param {number} max - Maximalwert
   * @param {number} defaultValue - Standardwert bei ungültiger Eingabe
   * @returns {number} - Validierter Wert
   */
  validateNumber(value, min = 0, max = Infinity, defaultValue = 0) {
    const num = typeof value === 'string' ? parseFloat(value) : value;
    if (isNaN(num) || !isFinite(num)) return defaultValue;
    return Math.max(min, Math.min(max, num));
  },

  /**
   * Holt ein DOM-Element mit Fehlerbehandlung
   * @param {string} selector - CSS-Selektor
   * @param {string} errorMsg - Fehlermeldung falls Element nicht gefunden
   * @returns {HTMLElement|null} - Element oder null
   */
  getElement(selector, errorMsg = null) {
    const element = document.querySelector(selector);
    if (!element && errorMsg) {
      console.warn(`Element nicht gefunden: ${selector} - ${errorMsg}`);
    }
    return element;
  },

  /**
   * Holt mehrere DOM-Elemente mit Fehlerbehandlung
   * @param {string} selector - CSS-Selektor
   * @returns {NodeList} - NodeList der Elemente
   */
  getElements(selector) {
    return document.querySelectorAll(selector);
  },

  /**
   * Prüft ob ein Wert existiert und nicht null/undefined ist
   * @param {*} value - Zu prüfender Wert
   * @param {string} name - Name für Fehlermeldung
   * @returns {boolean} - true wenn gültig
   */
  assertExists(value, name = 'Value') {
    if (value === null || value === undefined) {
      console.error(`${name} ist null oder undefined`);
      return false;
    }
    return true;
  },

  /**
   * Loggt Fehler konsistent
   * @param {string} context - Kontext (z.B. "Route-Fehler")
   * @param {Error|string} error - Fehlerobjekt oder -meldung
   */
  logError(context, error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[${context}] ${message}`, error);
  },

  /**
   * Meldung unten über der Karte (#toast). Eine neue Meldung ersetzt die alte.
   * @param {string} message - leer = Meldung ausblenden
   * @param {{ type?: 'info'|'error', duration?: number }} options - duration in ms, 0 = bleibt stehen
   */
  showMessage(message, { type = 'info', duration = 4000 } = {}) {
    const el = document.getElementById('toast');
    if (!el) return;
    clearTimeout(toastState.timer);
    toastState.text = message || '';
    if (!message) {
      el.hidden = true;
      return;
    }
    el.textContent = message;
    el.dataset.type = type;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.hidden = false;
    if (!el.dataset.wired) {
      el.dataset.wired = '1';
      el.addEventListener('click', () => this.hideMessage());
    }
    if (duration > 0) toastState.timer = setTimeout(() => this.hideMessage(message), duration);
  },

  /** Meldung ausblenden – mit Text nur, wenn genau diese Meldung noch steht. */
  hideMessage(onlyIfText = null) {
    if (onlyIfText != null && onlyIfText !== toastState.text) return;
    this.showMessage('');
  },

  /** Fehlermeldung für den Nutzer (bleibt 8 s stehen, Klick blendet sie aus). */
  showError(message, options = {}) {
    this.showMessage(message, { type: 'error', duration: 8000, ...options });
  },

  /** Hinweis für den Nutzer; leer = ausblenden. */
  showInfo(message, options = {}) {
    this.showMessage(message, { type: 'info', ...options });
  }
};

