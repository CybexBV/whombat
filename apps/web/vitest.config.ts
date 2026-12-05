import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vitest/config';
import { withModuleCache, withSharedWorkers } from '../../scripts/vitest-project.js';

const PDF_MODULE = fileURLToPath(new URL('./src/features/messaging/pdf.ts', import.meta.url));

/** pdf.js needs a real browser (canvas + worker); tests fall back to the text read from the document. */
const pdfStub: Plugin = {
  name: 'whombat-pdf-stub',
  enforce: 'pre',
  load(id) {
    if ((id.split('?')[0] ?? id) !== PDF_MODULE) return null;
    return [
      'export async function openPdf() { throw new Error("No PDF drawing in tests."); }',
      'export async function drawPage() { throw new Error("No PDF drawing in tests."); }',
    ].join('\n');
  },
};

export default defineConfig(
  withSharedWorkers(
    import.meta.url,
    withModuleCache({
      plugins: [pdfStub, react()],
      test: {
        globalSetup: ['../../scripts/vitest-temp-root.ts'],
        name: '@whombat/web',
        environment: 'jsdom',
        include: ['src/**/*.test.{ts,tsx}'],
        setupFiles: ['./src/test/setup.ts'],
        css: { modules: { classNameStrategy: 'non-scoped' } },
        // Headroom above the raised `asyncUtilTimeout` (src/test/setup.ts) so a slow CI runner has room to
        // finish a test that itself waits on a couple of sequential async state changes, without masking a
        // truly hung test (still finite, still fails).
        testTimeout: 15000,
      },
    }),
    {
      // `pages-runtime.js` patches the whole jsdom `window` and installs a document-wide `MutationObserver`.
      extraIsolated: ['src/features/messaging/pagesRuntime.test.ts'],
    },
  ),
);
