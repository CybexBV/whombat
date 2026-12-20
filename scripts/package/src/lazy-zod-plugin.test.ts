import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWorkspaceBarrelIndexes, rewriteBarrelImports } from '../../lib/debarrel';
import { isInlineSchemaPropTarget, isLazyZodTarget, transformLazyZod } from '../../lib/lazy-zod-plugin';
import { REPO_ROOT } from './build';

describe('transformLazyZod', () => {
  it('wraps exported and local Zod builders while skipping unsafe or non-call expressions', () => {
    const src = [
      "import { z } from 'zod';",
      'const Helper = z.string().min(1);',
      'export const User = z.object({ name: Helper, tag: z.string().regex(/^[a-z;{}]+$/) });',
      'export const Extended = User.extend({ active: z.boolean() });',
      'const Alias = z.object;',
      'export const Rec: z.ZodType<unknown> = z.lazy(() => User);',
      'export const WithMeta = z.string().meta({ id: "x" });',
      'export const Plain = { ok: true };',
    ].join('\n');

    const res = transformLazyZod(src);
    expect(res.count).toBe(3);
    expect(res.code).toContain('const Helper = /* @__PURE__ */ __wbLazy(() => (z.string().min(1)));');
    expect(res.code).toContain('export const User = /* @__PURE__ */ __wbLazy(() => (z.object(');
    expect(res.code).toContain('export const Extended = /* @__PURE__ */ __wbLazy(() => (User.extend(');
    expect(res.code).toContain('const Alias = z.object;');
    expect(res.code).toContain('export const Rec: z.ZodType<unknown> = z.lazy(() => User);');
    expect(res.code).toContain('export const WithMeta = z.string().meta({ id: "x" });');
  });

  it('wraps inline endpoint schema properties only when wrapInlineProps is enabled', () => {
    const src = [
      "import { z } from 'zod';",
      'export const endpoints = {',
      '  create: {',
      '    body: z.object({ name: z.string() }),',
      '    response: z.object({ ok: z.boolean() }),',
      '  },',
      '};',
    ].join('\n');

    expect(transformLazyZod(src, '@whombat/core/lazy-zod', { wrapInlineProps: false }).count).toBe(0);
    const wrapped = transformLazyZod(src, '@whombat/core/lazy-zod', { wrapInlineProps: true });
    expect(wrapped.count).toBe(2);
    expect(wrapped.code).toContain('body: /* @__PURE__ */ __wbLazy(() => (z.object({ name: z.string() })))');
    expect(wrapped.code).toContain(
      'response: /* @__PURE__ */ __wbLazy(() => (z.object({ ok: z.boolean() })))',
    );
  });

  it('targets workspace and SDK schema files while excluding tests and lazy-zod.ts', () => {
    expect(isLazyZodTarget('/repo/packages/core/src/contracts/mcp.ts')).toBe(true);
    expect(isInlineSchemaPropTarget('/repo/packages/core/src/contracts/mcp.ts')).toBe(true);
    expect(isLazyZodTarget('/repo/node_modules/@agentclientprotocol/sdk/dist/schema/zod.gen.js')).toBe(true);
    expect(isLazyZodTarget('/repo/packages/core/src/lazy-zod.ts')).toBe(false);
    expect(isLazyZodTarget('/repo/packages/core/src/contracts/mcp.test.ts')).toBe(false);
  });
});

describe('workspace debarrelling', () => {
  it('rewrites named value imports to leaf modules and emits import type for type-only remainders', () => {
    const indexes = buildWorkspaceBarrelIndexes(REPO_ROOT);
    const sample = [
      'import {',
      '  DIGGER_LINE_MAX,',
      '  type DiggerClientMessage,',
      '  FINANCE_TURN_META,',
      '  MCP_SERVER_NAME,',
      '} from "@whombat/core";',
    ].join('\n');

    const rewritten = rewriteBarrelImports(sample, indexes);
    expect(rewritten).not.toBeNull();
    expect(rewritten).toContain(join('packages', 'core', 'src', 'contracts', 'digger.ts'));
    expect(rewritten).toContain(join('packages', 'core', 'src', 'contracts', 'mcp-constants.ts'));
    expect(rewritten).toContain('import type { DiggerClientMessage } from "@whombat/core";');
  });
});
