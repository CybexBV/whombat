/**
 * Vite build plugin that defers top-level exported Zod v4 schema declarations in workspace contracts via
 * `scripts/lib/lazy-zod-plugin.ts` so unused schemas tree-shake and retained schemas defer V8 allocation until first use.
 */
import type { Plugin } from 'vite';
import {
  isInlineSchemaPropTarget,
  isLazyZodTarget,
  transformLazyZod,
} from '../../scripts/lib/lazy-zod-plugin';

export function lazyZod(): Plugin {
  return {
    name: 'whombat-lazy-zod',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!isLazyZodTarget(id)) return null;
      const result = transformLazyZod(code, '@whombat/core/lazy-zod', {
        wrapInlineProps: isInlineSchemaPropTarget(id),
      });
      if (result.count === 0) return null;
      return { code: result.code, map: null };
    },
  };
}
