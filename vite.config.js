import { defineConfig } from 'vite';

// Transitous bittet um einen aussagekräftigen User-Agent. Im Browser lässt er sich nicht setzen,
// deshalb leitet der Dev-Server /transitous/* und /api/* mit diesem Header weiter.
const TRANSITOUS_UA = 'miso/0.1 (+https://github.com/vizsim/miso)';

function transitousProxy(rewrite) {
  return {
    target: 'https://api.transitous.org',
    changeOrigin: true,
    headers: { 'User-Agent': TRANSITOUS_UA },
    rewrite
  };
}

export default defineConfig({
  // Relative Pfade, damit der Build auch unter https://<user>.github.io/miso/ läuft.
  base: './',
  server: {
    proxy: {
      '/transitous': transitousProxy((path) => {
        const rest = path.replace(/^\/transitous/, '');
        return rest.startsWith('/api/') ? rest : `/api${rest}`;
      }),
      '/api': transitousProxy()
    }
  },
  build: {
    sourcemap: true,
    // MapLibre allein ist ~1 MB groß; das ist erwartet und kein Grund zur Warnung.
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      output: {
        // Bibliotheken in eigene Chunks: ändert sich nur App-Code, bleiben sie im Browser-Cache.
        // h3-js braucht die Seite nur, wenn der Worker ausfällt → eigener Chunk, nur bei Bedarf geladen.
        codeSplitting: {
          groups: [
            { name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ },
            { name: 'h3', test: /node_modules[\\/]h3-js/ },
            { name: 'vendor', test: /node_modules/ }
          ]
        }
      }
    }
  },
  test: {
    include: ['tests/**/*.test.js']
  }
});
