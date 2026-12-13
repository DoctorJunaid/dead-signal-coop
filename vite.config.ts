import { defineConfig } from 'vite';

export default defineConfig({
  assetsInclude: ['**/*.hdr', '**/*.glb', '**/*.wasm'],
  build: {
    target: 'esnext',
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'three',
              test: /node_modules\/three/,
            },
            {
              name: 'rapier',
              test: /node_modules\/@dimforge\/rapier3d-compat/,
            },
            {
              name: 'trystero',
              test: /node_modules\/trystero/,
            },
          ],
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
});
