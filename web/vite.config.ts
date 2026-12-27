import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 900,
    // three.js in its own chunk: an update of the app does not make the browser download it again
    rollupOptions: { output: { manualChunks: (id: string) => (id.includes('node_modules/three/') ? 'three' : undefined) } },
  },
  server: { proxy: { '/api': 'http://127.0.0.1:8791' } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
