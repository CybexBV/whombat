import { z } from 'zod';
import { unwrapZodSchema } from '../../lazy-zod.js';
import type { JsonObject } from '../common.js';
import type { ConnectionToolDef } from './shared.js';

/**
 * Builds a connection tool definition whose JSON Schema is materialized lazily on the first read of `inputSchema`,
 * avoiding eager `z.toJSONSchema()` work and Zod construction at startup.
 */
export function lazyToolDef(
  meta: Omit<ConnectionToolDef, 'inputSchema'>,
  schema: z.ZodType,
): ConnectionToolDef {
  let cached: JsonObject | undefined;
  const def = { ...meta } as ConnectionToolDef;
  Object.defineProperty(def, 'inputSchema', {
    enumerable: true,
    configurable: true,
    get() {
      if (cached === undefined) {
        cached = z.toJSONSchema(unwrapZodSchema(schema)) as JsonObject;
      }
      return cached;
    },
  });
  return def;
}
