// ==== Event-Bus für lose Kopplung ====
export const EventBus = {
  _listeners: {},
  
  /**
   * Registriert einen Event-Listener
   * @param {string} event - Event-Name
   * @param {Function} callback - Callback-Funktion
   */
  on(event, callback) {
    if (!this._listeners[event]) {
      this._listeners[event] = [];
    }
    this._listeners[event].push(callback);
  },
  
  /**
   * Entfernt einen Event-Listener
   * @param {string} event - Event-Name
   * @param {Function} callback - Callback-Funktion
   */
  off(event, callback) {
    if (!this._listeners[event]) return;
    this._listeners[event] = this._listeners[event].filter(cb => cb !== callback);
  },
  
  /**
   * Emittiert ein Event
   * @param {string} event - Event-Name
   * @param {*} data - Event-Daten
   */
  emit(event, data = null) {
    if (!this._listeners[event]) return;
    this._listeners[event].forEach(callback => {
      try {
        callback(data);
      } catch (error) {
        console.error(`Error in event listener for ${event}:`, error);
      }
    });
  },
  
  /**
   * Entfernt alle Listener für ein Event
   * @param {string} event - Event-Name
   */
  clear(event) {
    if (event) {
      delete this._listeners[event];
    } else {
      this._listeners = {};
    }
  }
};

// Event-Namen als Konstanten (für bessere IDE-Unterstützung)
export const Events = {
  // Config Events
  CONFIG_PROFILE_CHANGED: 'config:profile:changed',

  // Isochrone Events
  ISOCHRONE_CALCULATED: 'isochrone:calculated',
  ISOCHRONE_CALCULATING: 'isochrone:calculating',

  // Map Events
  MAP_CLICK: 'map:click',
  MAP_CONTEXTMENU: 'map:contextmenu', // { latlng, point }
  MAP_STYLE_READY: 'map:style-ready', // Stil geladen, eigene Quellen und Ebenen angelegt

  // Export Events
  EXPORT_COMPLETED: 'export:completed'
};
