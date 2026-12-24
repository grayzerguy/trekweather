import { defineConfig, type Plugin } from 'vite';
import { build as esbuild } from 'esbuild';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** בונה את ה-service worker אחרי הבנייה, עם רשימת קובצי האפליקציה שנשמרים לאופליין */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'trekweather-sw',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    async closeBundle() {
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          if (statSync(p).isDirectory()) walk(p);
          else files.push(relative(outDir, p).split('\\').join('/'));
        }
      };
      walk(outDir);
      const precache = files.filter((f) => f !== 'sw.js');
      await esbuild({
        entryPoints: ['src/sw.ts'],
        bundle: true,
        minify: true,
        format: 'iife',
        target: 'es2022',
        outfile: join(outDir, 'sw.js'),
        define: { __PRECACHE__: JSON.stringify(precache), __BUILD__: JSON.stringify(Date.now().toString(36)) },
      });
    },
  };
}

// base יחסי כדי שהאתר יעבוד תחת כל נתיב של GitHub Pages
export default defineConfig({
  base: './',
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 1200 },
  worker: { format: 'es' },
  plugins: [serviceWorker()],
  test: { environment: 'jsdom', include: ['tests/**/*.test.ts'] },
} as any);
