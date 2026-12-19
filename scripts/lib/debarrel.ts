/**
 * Shared build-time barrel import rewriter for workspace packages (`@whombat/core/*`, `@whombat/protocol/*`,
 * `@whombat/control-contracts`, `@whombat/agent-runtime/*`).
 *
 * Rewriting named value imports from large re-export barrels directly to their defining leaf modules lets esbuild and
 * Vite tree-shake unused domain, contract, i18n, and provider modules out of individual entry points (`digger.mjs`,
 * `runner.mjs`, `web-box`, `web-hosted`) without changing source imports or public package exports.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface ExportTarget {
  file: string;
  importedName: string;
}

export interface BarrelIndexes {
  bySpec: ReadonlyMap<string, { barrelFile: string; exports: Map<string, ExportTarget> }>;
  byFile: ReadonlyMap<string, Map<string, ExportTarget>>;
}

export interface RewriteBarrelOptions {
  /** Optional custom target resolver (for virtual leaf modules such as the web boot shims). */
  resolveOverride?: (spec: string, imported: string, resolvedFile: string | null) => ExportTarget | null;
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const IMPORT_STMT_RE = /(^|\n)([ \t]*)(import|export)\s*\{([^}]+)\}\s*from\s*(['"])([^'"]+)\5\s*;?/g;

/** Workspace bare specifiers backed by pure re-export barrels. */
export function workspaceBarrelSpecifiers(repoRoot: string): Readonly<Record<string, string>> {
  return {
    '@whombat/core': resolve(repoRoot, 'packages/core/src/index.ts'),
    '@whombat/core/domain': resolve(repoRoot, 'packages/core/src/domain/index.ts'),
    '@whombat/core/contracts': resolve(repoRoot, 'packages/core/src/contracts/index.ts'),
    '@whombat/core/backup': resolve(repoRoot, 'packages/core/src/backup/index.ts'),
    '@whombat/core/text': resolve(repoRoot, 'packages/core/src/text/index.ts'),
    '@whombat/core/audit': resolve(repoRoot, 'packages/core/src/audit/index.ts'),
    '@whombat/core/i18n': resolve(repoRoot, 'packages/core/src/i18n/index.ts'),
    '@whombat/control-contracts': resolve(repoRoot, 'packages/control-contracts/src/index.ts'),
    '@whombat/protocol': resolve(repoRoot, 'packages/protocol/src/index.ts'),
    '@whombat/protocol/session': resolve(repoRoot, 'packages/protocol/src/session/index.ts'),
    '@whombat/agent-runtime': resolve(repoRoot, 'packages/agent-runtime/src/index.ts'),
    '@whombat/agent-runtime/providers': resolve(repoRoot, 'packages/agent-runtime/src/providers/index.ts'),
  };
}

export function resolveLocalModule(fromFile: string, spec: string): string | null {
  const clean = spec.replace(/\.js$/, '');
  const base = resolve(dirname(fromFile), clean);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}.js`]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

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

  for (const m of src.matchAll(/^export\s+(?!type\b)\{([^}]+)\}(?!\s*from\b)\s*(?:;|$)/gm)) {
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

/** Builds indexed maps for workspace bare specifiers and intra-package barrel files. */
export function buildWorkspaceBarrelIndexes(
  repoRoot: string,
  extraFileBarrels: readonly string[] = [],
): BarrelIndexes {
  const bySpec = new Map<string, { barrelFile: string; exports: Map<string, ExportTarget> }>();
  const byFile = new Map<string, Map<string, ExportTarget>>();
  const cache = new Map<string, Map<string, ExportTarget>>();

  for (const [spec, barrelFile] of Object.entries(workspaceBarrelSpecifiers(repoRoot))) {
    if (existsSync(barrelFile)) {
      const exportsMap = indexBarrelExports(barrelFile, cache);
      bySpec.set(spec, { barrelFile, exports: exportsMap });
      byFile.set(barrelFile, exportsMap);
    }
  }

  const fileBarrels = [
    resolve(repoRoot, 'packages/core/src/domain/connections-catalog.ts'),
    ...extraFileBarrels,
  ];
  for (const barrelFile of fileBarrels) {
    if (!byFile.has(barrelFile) && existsSync(barrelFile)) {
      byFile.set(barrelFile, indexBarrelExports(barrelFile, cache));
    }
  }

  return { bySpec, byFile };
}

/** Fast substring pre-filter so files that cannot match any barrel skip regex scanning. */
export function mayImportBarrel(code: string): boolean {
  return (
    code.includes('@whombat/core') ||
    code.includes('@whombat/control-contracts') ||
    code.includes('@whombat/protocol') ||
    code.includes('@whombat/agent-runtime') ||
    code.includes('connections-catalog') ||
    code.includes('./device/ops') ||
    code.includes('/index.')
  );
}

/** Rewrites named value imports and re-exports from indexed workspace or intra-package barrels directly to their defining leaf files. */
export function rewriteBarrelImports(
  code: string,
  indexes: BarrelIndexes,
  importerFile?: string,
  options: RewriteBarrelOptions = {},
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
      let resolvedFile: string | null = null;

      const specEntry = indexes.bySpec.get(spec);
      if (specEntry) {
        barrelFile = specEntry.barrelFile;
        exportsMap = specEntry.exports;
      } else if (importerFile && spec.startsWith('.')) {
        resolvedFile = resolveLocalModule(importerFile, spec);
        if (resolvedFile) {
          const fileEntry = indexes.byFile.get(resolvedFile);
          if (fileEntry) {
            barrelFile = resolvedFile;
            exportsMap = fileEntry;
          }
        }
      }

      if (!exportsMap && !options.resolveOverride) return full;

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
          options.resolveOverride?.(spec, imported, resolvedFile) ?? exportsMap?.get(imported) ?? null;
        if (!target || target.file === barrelFile || target.file === importerFile) {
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
        const allTypes = remaining.every((r) => r.startsWith('type '));
        const decl = allTypes
          ? `${keyword} type { ${remaining.map((r) => r.slice(5)).join(', ')} }`
          : `${keyword} { ${remaining.join(', ')} }`;
        lines.push(`${indent}${decl} from ${JSON.stringify(spec)};`);
      }
      return `${lead}${lines.join('\n')}`;
    },
  );
  return changed ? out : null;
}
