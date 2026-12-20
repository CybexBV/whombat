import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MCP_TOOLS } from './contracts/mcp.js';
import { CATALOG } from './domain/connections-catalog.js';
import {
  MESSAGE_DELETED_TEXT,
  MESSAGE_EDITED_LABEL,
  MESSAGE_TOO_LONG,
  messageDeletedText,
  messageEditedLabel,
  messageTooLong,
} from './domain/message.js';
import { lazyZodSchema, unwrapZodSchema, ZOD_TARGET } from './lazy-zod.js';

describe('lazyZodSchema', () => {
  it('defers schema construction until first property access', () => {
    let built = 0;
    const S = lazyZodSchema(() => {
      built++;
      return z.object({ id: z.string(), count: z.number().int() });
    });
    expect(built).toBe(0);
    expect(S.parse({ id: 'a', count: 2 })).toEqual({ id: 'a', count: 2 });
    expect(built).toBe(1);
    expect(S.safeParse({ id: 'a', count: 'bad' }).success).toBe(false);
    expect(built).toBe(1);
  });

  it('supports instanceof, in, Object.keys, spread, combinators and unwrap', () => {
    const A = lazyZodSchema(() => z.object({ kind: z.literal('a'), id: z.string() }).describe('Alpha'));
    const B = lazyZodSchema(() => z.object({ kind: z.literal('b'), n: z.number() }).describe('Beta'));
    const U = lazyZodSchema(() => z.discriminatedUnion('kind', [A, B]));
    const Parent = lazyZodSchema(() => z.object({ a: A, items: z.array(B).optional() }));

    expect(A instanceof z.ZodType).toBe(true);
    expect('_zod' in A).toBe(true);
    expect(ZOD_TARGET in A).toBe(true);
    expect(Object.keys(A)).toEqual(Object.keys(unwrapZodSchema(A)));
    expect({ ...A }).toEqual({ ...unwrapZodSchema(A) });
    expect(unwrapZodSchema(A)).not.toBe(A);
    expect(unwrapZodSchema(unwrapZodSchema(A))).toBe(unwrapZodSchema(A));

    expect(U.parse({ kind: 'b', n: 7 })).toEqual({ kind: 'b', n: 7 });
    expect(A.extend({ extra: z.boolean() }).parse({ kind: 'a', id: '1', extra: true })).toEqual({
      kind: 'a',
      id: '1',
      extra: true,
    });
    expect(A.pick({ id: true }).parse({ id: 'x' })).toEqual({ id: 'x' });
    expect(A.partial().parse({})).toEqual({});
    expect(A.optional().parse(undefined)).toBeUndefined();
    expect(Parent.parse({ a: { kind: 'a', id: '1' } })).toEqual({ a: { kind: 'a', id: '1' } });
  });

  it('preserves .describe() metadata and pipe/default/optional wrappers in z.toJSONSchema()', () => {
    const RawField = z.string().min(1).describe('User display name');
    const RawPiped = z.string().trim().pipe(z.string().min(2)).describe('Trimmed code');
    const RawChild = z
      .object({ field: RawField, code: RawPiped, flag: z.boolean().default(false) })
      .describe('Child record');
    const RawRoot = z
      .object({
        child: RawChild,
        count: z.number().describe('Item count'),
        items: z.array(RawPiped).optional(),
      })
      .describe('Root');

    const LazyField = lazyZodSchema(() => z.string().min(1).describe('User display name'));
    const LazyPiped = lazyZodSchema(() => z.string().trim().pipe(z.string().min(2)).describe('Trimmed code'));
    const LazyChild = lazyZodSchema(() =>
      z
        .object({ field: LazyField, code: LazyPiped, flag: z.boolean().default(false) })
        .describe('Child record'),
    );
    const LazyRoot = lazyZodSchema(() =>
      z
        .object({
          child: LazyChild,
          count: z.number().describe('Item count'),
          items: z.array(LazyPiped).optional(),
        })
        .describe('Root'),
    );

    expect(z.toJSONSchema(LazyField)).toEqual(z.toJSONSchema(RawField));
    expect(z.toJSONSchema(LazyPiped)).toEqual(z.toJSONSchema(RawPiped));
    expect(z.toJSONSchema(LazyChild)).toEqual(z.toJSONSchema(RawChild));
    expect(z.toJSONSchema(LazyRoot)).toEqual(z.toJSONSchema(RawRoot));
    expect(z.toJSONSchema(unwrapZodSchema(LazyRoot))).toEqual(z.toJSONSchema(RawRoot));
    expect(z.toJSONSchema(LazyRoot, { io: 'input' })).toEqual(z.toJSONSchema(RawRoot, { io: 'input' }));
  });

  it('keeps static English message constants in sync with i18n catalog', () => {
    expect(MESSAGE_TOO_LONG).toBe(messageTooLong('en'));
    expect(MESSAGE_DELETED_TEXT).toBe(messageDeletedText('en'));
    expect(MESSAGE_EDITED_LABEL).toBe(messageEditedLabel('en'));
  });

  it('produces byte-identical JSON Schema for every MCP tool and catalog entry when wrapped lazily', () => {
    for (const [name, tool] of Object.entries(MCP_TOOLS)) {
      const unwrapped = unwrapZodSchema(tool.input);
      const eager = z.toJSONSchema(unwrapped, { unrepresentable: 'any' });
      const lazy = z.toJSONSchema(
        lazyZodSchema(() => unwrapped),
        { unrepresentable: 'any' },
      );
      expect(JSON.stringify(lazy), `MCP tool ${name} JSON Schema mismatch`).toBe(JSON.stringify(eager));
    }
    expect(CATALOG.length).toBeGreaterThan(0);
    for (const entry of CATALOG) {
      for (const tool of entry.tools ?? []) {
        expect(tool.inputSchema).toBeTypeOf('object');
      }
    }
  });
});
