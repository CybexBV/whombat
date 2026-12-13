/**
 * `whats-new.txt` at the web root: What's new as the app shows it (`docs/changelog.md` without its note for those who
 * keep it). The box serves it with `no-cache`, so a page left open across an update reads the new version's notes
 * without loading again; `vite dev` answers it too.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { WHATS_NEW_FILE, whatsNewMarkdown } from './src/features/whatsNew/markdown';

const CHANGELOG = fileURLToPath(new URL('../../docs/changelog.md', import.meta.url));

const text = () => whatsNewMarkdown(readFileSync(CHANGELOG, 'utf8'));

export function whatsNewFile(): Plugin {
  return {
    name: 'whombat-whats-new-file',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: WHATS_NEW_FILE.slice(1), source: text() });
    },
    configureServer(server) {
      server.middlewares.use(WHATS_NEW_FILE, (_req, res) => {
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        res.setHeader('cache-control', 'no-cache');
        res.end(text());
      });
    },
  };
}
