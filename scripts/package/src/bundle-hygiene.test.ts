/**
 * Regression guards for runtime bundle hygiene: ASCII-only V8 script output, WASM debug-name stripping,
 * launcher semi-space flags, and strict dependency isolation across split runtime entries.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import type * as esbuild from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertPureAscii, escapeNonAsciiToAscii } from './ascii-escape';
import { addOnePasswordSdk, bundleRuntimeApp, LAUNCHERS, launcher, REPO_ROOT } from './build';
import { stripWasmNameSection, validateWasm } from './wasm-strip';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'whombat-hygiene-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function collectInputs(meta: esbuild.Metafile, entryOutputKey: string, includeDynamic: boolean): Set<string> {
  const visited = new Set<string>();
  const inputs = new Set<string>();
  const queue = [entryOutputKey];
  while (queue.length > 0) {
    const key = queue.pop() as string;
    if (visited.has(key)) continue;
    visited.add(key);
    const out = meta.outputs[key];
    if (!out) continue;
    for (const input of Object.keys(out.inputs)) inputs.add(input);
    for (const imp of out.imports) {
      if (imp.external) continue;
      if (!includeDynamic && imp.kind !== 'import-statement') continue;
      queue.push(imp.path);
    }
  }
  return inputs;
}

describe('ASCII RegExp escaper', () => {
  it('escapes BMP and astral RegExp characters without altering non-u, u, or v regex semantics', () => {
    const sample = 'const a=/…{2,}/,b=/\\…/,c=/\\\\…/,d=/😀+/u,e=/[😀-🙏]/u,f=/😀/,g=/[😀-🙏]/v,h=/[’‘]/;\n';
    const escaped = escapeNonAsciiToAscii(sample);
    assertPureAscii('sample', escaped);
    expect(Buffer.byteLength(escaped, 'utf8')).toBe(escaped.length);
    const run = new Function(`${escaped} return { a, b, c, d, e, f, g, h };`) as () => Record<string, RegExp>;
    const re = run();
    expect(re.a?.test('……')).toBe(true);
    expect(re.a?.test('…')).toBe(false);
    expect(re.b?.test('…')).toBe(true);
    expect(re.b?.test('\\u2026')).toBe(false);
    expect(re.c?.test('\\…')).toBe(true);
    expect(re.d?.exec('😀😀')?.[0]).toBe('😀😀');
    expect(re.e?.test('😁')).toBe(true);
    expect(re.f?.test('😀')).toBe(true);
    expect(re.g?.test('😁')).toBe(true);
    expect(re.h?.test('’')).toBe(true);
  });
});

describe('WASM custom name section stripper', () => {
  it('removes the custom name section from @1password/sdk-core WASM while keeping it valid', () => {
    const nm = join(dir, 'node_modules');
    addOnePasswordSdk(nm);
    const stripped = readFileSync(join(nm, '@1password', 'sdk-core', 'nodejs', 'core_bg.wasm'));
    expect(validateWasm(stripped)).toBe(true);
    // Stripping a second time is an idempotent no-op (use Buffer.equals to avoid deep-diffing 12 MB).
    expect(Buffer.from(stripWasmNameSection(stripped)).equals(stripped)).toBe(true);
    // Rejects invalid inputs cleanly.
    expect(() => stripWasmNameSection(new Uint8Array([1, 2, 3]))).toThrow();
  });
});

describe('scan-artifacts.sh Brotli decompression', () => {
  it('scans inside .br-only assets and rejects forbidden strings while passing clean .br assets', () => {
    const guardFile = join(dir, 'forbid.txt');
    writeFileSync(guardFile, '# repository-wide\nregex:SECRET_PLANTED_TOKEN_991\n', 'utf8');

    const cleanDir = join(dir, 'clean', 'assets');
    mkdirSync(cleanDir, { recursive: true });
    writeFileSync(join(cleanDir, 'app.js.br'), brotliCompressSync(Buffer.from('export const ok = true;\n')));

    const dirtyDir = join(dir, 'dirty', 'assets');
    mkdirSync(dirtyDir, { recursive: true });
    writeFileSync(
      join(dirtyDir, 'chunk.js.br'),
      brotliCompressSync(Buffer.from('export const leaked = "SECRET_PLANTED_TOKEN_991";\n')),
    );

    const script = join(REPO_ROOT, 'scripts', 'scan-artifacts.sh');
    const cleanRes = spawnSync('bash', [script, join(dir, 'clean')], {
      encoding: 'utf8',
      env: { ...process.env, SCAN_FORBID_FILE: guardFile, WHOMBAT_GUARDS_REQUIRED: '1' },
    });
    expect(cleanRes.status, cleanRes.stderr).toBe(0);

    const dirtyRes = spawnSync('bash', [script, join(dir, 'dirty')], {
      encoding: 'utf8',
      env: { ...process.env, SCAN_FORBID_FILE: guardFile, WHOMBAT_GUARDS_REQUIRED: '1' },
    });
    expect(dirtyRes.status).toBe(1);
    expect(dirtyRes.stdout).toContain('assets/chunk.js');
  });
});

describe('runtime launcher V8 flags', () => {
  it('passes --max-semi-space-size directly to Node and never sets NODE_OPTIONS', () => {
    for (const [bin, app] of Object.entries(LAUNCHERS) as [keyof typeof LAUNCHERS, string][]) {
      const script = launcher(bin, app);
      const expected = bin === 'whombat-server' ? '--max-semi-space-size=8' : '--max-semi-space-size=4';
      expect(script).toContain(expected);
      expect(script).not.toContain('NODE_OPTIONS');
    }
  });
});

describe('runtime bundle dependency isolation and ASCII enforcement', () => {
  it('keeps leaked heavy dependencies out of entry graphs and emits 100% ASCII syntax-valid bundles', async () => {
    const appDir = join(dir, 'app');
    const build = { version: '0.0.0', gitSha: 'test', buildTime: new Date(0).toISOString() };
    const { split, digger } = await bundleRuntimeApp(appDir, build, 'error');

    const keyOf = (meta: esbuild.Metafile, suffix: string) => {
      const match = Object.keys(meta.outputs).find((k) => k.endsWith(`/${suffix}`));
      expect(match, `missing output ending with /${suffix}`).toBeDefined();
      return match as string;
    };

    const serverAll = [...collectInputs(split.metafile, keyOf(split.metafile, 'server.mjs'), true)];
    const serverStatic = [...collectInputs(split.metafile, keyOf(split.metafile, 'server.mjs'), false)];
    const cliAll = [...collectInputs(split.metafile, keyOf(split.metafile, 'cli.mjs'), true)];
    const agentNetAll = [...collectInputs(split.metafile, keyOf(split.metafile, 'agent-net.mjs'), true)];
    const skillScanAll = [
      ...collectInputs(split.metafile, keyOf(split.metafile, 'skill-scan-worker.mjs'), true),
    ];
    const diggerAll = [...collectInputs(digger.metafile, keyOf(digger.metafile, 'digger.mjs'), true)];

    const has = (list: string[], needle: string) => list.some((p) => p.includes(needle));

    // Zero reachability from server.mjs (neither static nor dynamic chunks).
    for (const forbidden of [
      'pdfjs-dist',
      'pngjs',
      'jpeg-js',
      '@agentclientprotocol/sdk',
      '@chainsafe/as-chacha20poly1305',
      '@chainsafe/as-sha256',
    ]) {
      expect(has(serverAll, forbidden), `server.mjs must not bundle ${forbidden}`).toBe(false);
    }

    // Zero static startup reachability from server.mjs (only lazy dynamic chunks when invoked).
    for (const lazyOnly of [
      'packages/fixtures/',
      '/ssh2/',
      'packages/home-api/',
      '/imapflow/',
      '/mailparser/',
      '/nodemailer/',
      '/iconv-lite/',
      '/encoding-japanese/',
    ]) {
      expect(has(serverStatic, lazyOnly), `server.mjs must not statically load ${lazyOnly}`).toBe(false);
    }

    // CLI never pulls Drizzle ORM or table schemas.
    expect(has(cliAll, 'drizzle-orm'), 'cli.mjs must not bundle drizzle-orm').toBe(false);
    expect(has(cliAll, 'apps/server/src/db/schema/'), 'cli.mjs must not bundle server DB schemas').toBe(
      false,
    );

    // Zero-dependency agent-net and slim skill-scan-worker never pull Zod.
    expect(has(agentNetAll, '/zod/'), 'agent-net.mjs must not bundle zod').toBe(false);
    expect(has(skillScanAll, '/zod/'), 'skill-scan-worker.mjs must not bundle zod').toBe(false);

    // Digger stays standalone (zero chunk imports) and excludes core i18n, MCP/runner contracts, and connection catalogs.
    const diggerOut = digger.metafile.outputs[keyOf(digger.metafile, 'digger.mjs')];
    expect(diggerOut?.imports.filter((i) => !i.external)).toEqual([]);
    for (const forbidden of [
      'packages/core/src/i18n/catalog.ts',
      'packages/core/src/contracts/mcp.ts',
      'packages/core/src/contracts/runner.ts',
      'packages/core/src/domain/connections-catalog.ts',
    ]) {
      expect(has(diggerAll, forbidden), `digger.mjs must not bundle ${forbidden}`).toBe(false);
    }

    // Every emitted .mjs bundle and chunk is 100% pure ASCII and passes `node --check`.
    const allMjs = [...Object.keys(split.metafile.outputs), ...Object.keys(digger.metafile.outputs)].filter(
      (p) => p.endsWith('.mjs'),
    );
    expect(allMjs.length).toBeGreaterThanOrEqual(10);
    for (const rel of allMjs) {
      const abs = resolve(REPO_ROOT, rel);
      const src = readFileSync(abs, 'utf8');
      expect(Buffer.byteLength(src, 'utf8'), `${rel} must be 100% ASCII`).toBe(src.length);
      const check = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
      expect(check.status, `node --check failed for ${rel}: ${check.stderr}`).toBe(0);
    }
  }, 120_000);
});
