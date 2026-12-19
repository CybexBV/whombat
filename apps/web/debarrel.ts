/**
 * Vite build plugin that rewrites named value imports from workspace contract/protocol barrels
 * (`@whombat/core/*`, `@whombat/protocol/*`) to their defining leaf modules.
 *
 * Without this, importing a single leaf schema (such as `ErrorCode` or `Topic`) through a large barrel causes
 * pre-tree-shaking boot discovery (`bootModules`) and strict execution order (`strictExecutionOrder`) to retain and
 * eagerly initialize unrelated contract/domain modules (including MCP tool catalogs) during initial page load.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Virtual leaf module for three tiny one-line string schemas imported by `packages/protocol/src/session/messages.ts`
 * from large contract files (`realtime.ts`, `home.ts`, `finance-uploads.ts`). Resolving these three symbols to a
 * standalone leaf module keeps 70+ unrelated domain/finance/realtime modules out of initial session boot.
 * `apps/web/src/app/debarrel.test.ts` asserts exact schema parity against `@whombat/core/contracts`.
 */
export const LEAF_SCHEMAS_ID = '\0whombat-leaf-schemas';

export const LEAF_CONTRACT_SYMBOLS = new Set(['Topic', 'ThingParam', 'FinanceUploadId']);

export const LEAF_CONTROL_OPS_ID = '\0whombat-leaf-ticket-response';
const CONTROL_DEVICE_OPS_FILE = resolve(REPO_ROOT, 'packages/control-contracts/src/device/ops.ts');

export const LEAF_SCHEMAS_CODE = `
import { z } from 'zod';
import { idSchema } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/core/src/ids.ts'))};
import { lazyZodSchema } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/core/src/lazy-zod.ts'))};

export const Topic = /* @__PURE__ */ lazyZodSchema(() =>
  z.string().regex(/^(burrow|conv|run|me|canvas|hosts-metrics|hosts|homebox|house):[A-Za-z0-9_-]{1,80}$/),
);
export const ThingParam = /* @__PURE__ */ lazyZodSchema(() => z.string().min(3).max(220));
export const FinanceUploadId = /* @__PURE__ */ lazyZodSchema(() => idSchema('fup'));
`;

export const LEAF_CONTROL_OPS_CODE = `
import { z } from 'zod';
import { CompactJws } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/protocol/src/relay.ts'))};
import { TicketChannel } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/protocol/src/admission.ts'))};
import { EpochSeconds } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/release/src/index.ts'))};
import { RelayWorkerId, ServiceUrl } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/control-contracts/src/common.ts'))};
import { DeviceLinkStatus } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/control-contracts/src/device/link.ts'))};
import { lazyZodSchema } from ${JSON.stringify(resolve(REPO_ROOT, 'packages/core/src/lazy-zod.ts'))};

export const RelayAssignment = /* @__PURE__ */ lazyZodSchema(() =>
  z.object({
    worker: RelayWorkerId,
    url: ServiceUrl,
    reassignAfter: EpochSeconds,
  }),
);

export const TicketResponse = /* @__PURE__ */ lazyZodSchema(() =>
  z.object({
    ticket: CompactJws,
    expiresAt: EpochSeconds,
    relay: RelayAssignment,
    channel: TicketChannel,
    link: DeviceLinkStatus.optional(),
  }),
);
`;

const WORKSPACE_BARRELS: Readonly<Record<string, string>> = {
  '@whombat/core': resolve(REPO_ROOT, 'packages/core/src/index.ts'),
  '@whombat/core/domain': resolve(REPO_ROOT, 'packages/core/src/domain/index.ts'),
  '@whombat/core/contracts': resolve(REPO_ROOT, 'packages/core/src/contracts/index.ts'),
  '@whombat/core/backup': resolve(REPO_ROOT, 'packages/core/src/backup/index.ts'),
  '@whombat/core/text': resolve(REPO_ROOT, 'packages/core/src/text/index.ts'),
  '@whombat/core/audit': resolve(REPO_ROOT, 'packages/core/src/audit/index.ts'),
  '@whombat/core/i18n': resolve(REPO_ROOT, 'packages/core/src/i18n/index.ts'),
  '@whombat/control-contracts': resolve(REPO_ROOT, 'packages/control-contracts/src/index.ts'),
  '@whombat/protocol': resolve(REPO_ROOT, 'packages/protocol/src/index.ts'),
  '@whombat/protocol/session': resolve(REPO_ROOT, 'packages/protocol/src/session/index.ts'),
};

/** Intra-package barrel files whose re-exported leaf symbols should bypass the barrel during Vite build. */
const FILE_BARRELS: readonly string[] = [
  ...Object.values(WORKSPACE_BARRELS),
  resolve(REPO_ROOT, 'packages/core/src/domain/connections-catalog.ts'),
];

export interface ExportTarget {
  file: string;
  importedName: string;
}

function resolveLocalModule(fromFile: string, spec: string): string | null {
  const clean = spec.replace(/\.js$/, '');
  const base = resolve(dirname(fromFile), clean);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}.js`]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Builds an export name -> defining leaf module map for a TypeScript barrel file. */
export function indexBarrelExports(
  file: string,
  cache = new Map<string, Map<string, ExportTarget>>(),
  visiting = new Set<string>(),
): Map<string, ExportTarget> {
  const cached = cache.get(file);
  if (cached) return cached;
  if (visiting.has(file)) return new Map();
  visiting.add(file);

  const map = new Map<string, ExportTarget>();
  const src = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  for (const m of src.matchAll(
    /^export\s+(?:async\s+)?(?:function|const|let|var|class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm,
  )) {
    const name = m[1] as string;
    map.set(name, { file, importedName: name });
  }

  for (const m of src.matchAll(/^export\s+(?!type\b)\{([^}]+)\}\s*(?:;|$)/gm)) {
    for (const raw of (m[1] as string).split(',')) {
      const part = raw.trim();
      if (!part || part.startsWith('type ')) continue;
      const asMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(part);
      const exported = asMatch ? (asMatch[2] as string) : part;
      if (IDENT_RE.test(exported)) map.set(exported, { file, importedName: exported });
    }
  }

  for (const m of src.matchAll(/^export\s+(?!type\b)\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
    const spec = m[2] as string;
    if (!spec.startsWith('.')) continue;
    const target = resolveLocalModule(file, spec);
    if (!target) continue;
    const sub = indexBarrelExports(target, cache, visiting);
    for (const raw of (m[1] as string).split(',')) {
      const part = raw.trim();
      if (!part || part.startsWith('type ')) continue;
      const asMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(part);
      const orig = asMatch ? (asMatch[1] as string) : part;
      const exported = asMatch ? (asMatch[2] as string) : part;
      if (!IDENT_RE.test(orig) || !IDENT_RE.test(exported)) continue;
      const leaf = sub.get(orig);
      if (leaf) map.set(exported, leaf);
    }
  }

  for (const m of src.matchAll(/^export\s+\*\s+from\s*['"]([^'"]+)['"]/gm)) {
    const spec = m[1] as string;
    if (!spec.startsWith('.')) continue;
    const target = resolveLocalModule(file, spec);
    if (!target) continue;
    const sub = indexBarrelExports(target, cache, visiting);
    for (const [name, targetInfo] of sub) {
      if (!map.has(name)) map.set(name, targetInfo);
    }
  }

  visiting.delete(file);
  cache.set(file, map);
  return map;
}

const IMPORT_STMT_RE = /(^|\n)([ \t]*)(import|export)\s*\{([^}]+)\}\s*from\s*(['"])([^'"]+)\5\s*;?/g;

export interface BarrelIndexes {
  bySpec: ReadonlyMap<string, { barrelFile: string; exports: Map<string, ExportTarget> }>;
  byFile: ReadonlyMap<string, Map<string, ExportTarget>>;
}

/** Rewrites named value imports and re-exports from indexed workspace or intra-package barrels directly to their defining leaf files. */
export function rewriteBarrelImports(
  code: string,
  indexes: BarrelIndexes,
  importerFile?: string,
): string | null {
  let changed = false;
  const out = code.replace(
    IMPORT_STMT_RE,
    (
      full,
      lead: string,
      indent: string,
      keyword: 'import' | 'export',
      specList: string,
      _quote: string,
      spec: string,
    ) => {
      let barrelFile: string | null = null;
      let exportsMap: Map<string, ExportTarget> | undefined;
      const specEntry = indexes.bySpec.get(spec);
      if (specEntry) {
        barrelFile = specEntry.barrelFile;
        exportsMap = specEntry.exports;
      } else if (importerFile && spec.startsWith('.')) {
        const resolved = resolveLocalModule(importerFile, spec);
        if (resolved === CONTROL_DEVICE_OPS_FILE) {
          barrelFile = resolved;
          exportsMap = new Map([
            ['TicketResponse', { file: LEAF_CONTROL_OPS_ID, importedName: 'TicketResponse' }],
            ['RelayAssignment', { file: LEAF_CONTROL_OPS_ID, importedName: 'RelayAssignment' }],
          ]);
        } else if (resolved) {
          const fileEntry = indexes.byFile.get(resolved);
          if (fileEntry) {
            barrelFile = resolved;
            exportsMap = fileEntry;
          }
        }
      }
      if (!barrelFile || !exportsMap) return full;

      const byFile = new Map<string, string[]>();
      const remaining: string[] = [];

      for (const raw of specList.split(',')) {
        const part = raw.trim();
        if (!part) continue;
        if (part.startsWith('type ')) {
          remaining.push(part);
          continue;
        }
        const asMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(part);
        const imported = asMatch ? (asMatch[1] as string) : part;
        const local = asMatch ? (asMatch[2] as string) : part;
        if (!IDENT_RE.test(imported) || !IDENT_RE.test(local)) {
          remaining.push(part);
          continue;
        }
        const target =
          spec === '@whombat/core/contracts' && LEAF_CONTRACT_SYMBOLS.has(imported)
            ? { file: LEAF_SCHEMAS_ID, importedName: imported }
            : spec === '@whombat/control-contracts' &&
                (imported === 'TicketResponse' || imported === 'RelayAssignment')
              ? { file: LEAF_CONTROL_OPS_ID, importedName: imported }
              : exportsMap.get(imported);
        if (!target || target.file === barrelFile) {
          remaining.push(part);
          continue;
        }
        const clause = target.importedName === local ? local : `${target.importedName} as ${local}`;
        const list = byFile.get(target.file) ?? [];
        list.push(clause);
        byFile.set(target.file, list);
      }

      if (byFile.size === 0) return full;
      changed = true;

      const lines: string[] = [];
      for (const [file, clauses] of byFile) {
        lines.push(`${indent}${keyword} { ${clauses.join(', ')} } from ${JSON.stringify(file)};`);
      }
      if (remaining.length > 0) {
        lines.push(`${indent}${keyword} { ${remaining.join(', ')} } from ${JSON.stringify(spec)};`);
      }
      return `${lead}${lines.join('\n')}`;
    },
  );
  return changed ? out : null;
}

const SOURCE_FILE_RE = /\.(?:ts|tsx|mts|js|mjs)$/;

export function debarrelWorkspaceContracts(): Plugin {
  const bySpec = new Map<string, { barrelFile: string; exports: Map<string, ExportTarget> }>();
  const byFile = new Map<string, Map<string, ExportTarget>>();
  const indexes: BarrelIndexes = { bySpec, byFile };
  return {
    name: 'whombat-debarrel-contracts',
    apply: 'build',
    resolveId(id) {
      if (id === LEAF_SCHEMAS_ID || id === LEAF_CONTROL_OPS_ID) return id;
      return null;
    },
    load(id) {
      if (id === LEAF_SCHEMAS_ID) return LEAF_SCHEMAS_CODE;
      if (id === LEAF_CONTROL_OPS_ID) return LEAF_CONTROL_OPS_CODE;
      return null;
    },
    buildStart() {
      bySpec.clear();
      byFile.clear();
      const cache = new Map<string, Map<string, ExportTarget>>();
      for (const [spec, barrelFile] of Object.entries(WORKSPACE_BARRELS)) {
        if (existsSync(barrelFile)) {
          const exportsMap = indexBarrelExports(barrelFile, cache);
          bySpec.set(spec, { barrelFile, exports: exportsMap });
          byFile.set(barrelFile, exportsMap);
        }
      }
      for (const barrelFile of FILE_BARRELS) {
        if (!byFile.has(barrelFile) && existsSync(barrelFile)) {
          byFile.set(barrelFile, indexBarrelExports(barrelFile, cache));
        }
      }
    },
    transform(code, id) {
      const clean = id.split('?')[0] ?? id;
      if (clean.includes('node_modules') || !SOURCE_FILE_RE.test(clean)) return null;
      if (
        !code.includes('@whombat/core') &&
        !code.includes('@whombat/control-contracts') &&
        !code.includes('@whombat/protocol') &&
        !code.includes('connections-catalog') &&
        !code.includes('./device/ops') &&
        !code.includes('/index.')
      )
        return null;
      const rewritten = rewriteBarrelImports(code, indexes, clean);
      return rewritten ? { code: rewritten, map: null } : null;
    },
  };
}
