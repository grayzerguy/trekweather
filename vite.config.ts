import { defineConfig } from 'vite';

// base יחסי כדי שהאתר יעבוד תחת כל נתיב של GitHub Pages
export default defineConfig({
  base: './',
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 1200 },
  worker: { format: 'es' },
  test: { environment: 'jsdom', include: ['tests/**/*.test.ts'] },
} as any);
