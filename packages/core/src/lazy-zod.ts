import { globalRegistry } from 'zod';

/** Symbol used to unwrap a lazy Zod schema proxy to its materialized target schema. */
export const ZOD_TARGET: unique symbol = Symbol.for('whombat.zodTarget') as never;

/** Returns the underlying materialized Zod schema if `schema` is a lazy proxy, otherwise `schema` as-is. */
export function unwrapZodSchema<T>(schema: T): T {
  if (schema && typeof schema === 'object' && ZOD_TARGET in schema) {
    return (schema as Record<symbol, T>)[ZOD_TARGET] as T;
  }
  return schema;
}

/**
 * Defers constructing a Zod schema until its first property access, keeping unused schemas out of startup CPU and V8
 * old_space while remaining transparent to `instanceof`, `in`, `Object.keys`, Zod v4 internals, and `z.toJSONSchema`.
 */
export function lazyZodSchema<T extends object>(factory: () => T): T {
  let inner: T | undefined;
  const materialize = (): T => {
    if (inner !== undefined) return inner;
    const target = factory();
    inner = target;
    // Mirror direct globalRegistry metadata from target onto the proxy without touching _idmap so z.toJSONSchema()
    // preserves .describe()/.meta() on proxied schemas referenced inside composite objects.
    const map = (globalRegistry as unknown as { _map?: WeakMap<object, unknown> })._map;
    if (map) {
      const direct = map.get(target);
      if (direct !== undefined) map.set(proxy, direct);
    }
    // Zod v4's built-in processJSONSchema closures capture `target` and look up `ctx.seen.get(target)` while
    // `processSchema` keys `ctx.seen` on `proxy`. Aliasing `target -> ctx.seen.get(proxy)` for the duration of the
    // call keeps `seen.ref` updates intact without leaving duplicate entries in `ctx.seen`.
    const internals = (
      target as {
        _zod?: {
          processJSONSchema?: (
            ctx: { seen?: Map<object, unknown> },
            json: unknown,
            params: unknown,
          ) => unknown;
        };
      }
    )._zod;
    if (internals && typeof internals.processJSONSchema === 'function') {
      const orig = internals.processJSONSchema;
      internals.processJSONSchema = (ctx, json, params) => {
        const seen = ctx?.seen;
        const aliased = Boolean(seen?.has(proxy) && !seen.has(target));
        if (aliased && seen) seen.set(target, seen.get(proxy));
        try {
          return orig(ctx, json, params);
        } finally {
          if (aliased && seen) seen.delete(target);
        }
      };
    }
    return target;
  };
  let bound: Map<PropertyKey, unknown> | undefined;
  const proxy = new Proxy(Object.create(null) as T, {
    get(_t, prop) {
      if (prop === ZOD_TARGET) return materialize();
      const target = materialize();
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      bound ??= new Map();
      let fn = bound.get(prop);
      if (fn === undefined) {
        fn = (value as (...args: unknown[]) => unknown).bind(target);
        bound.set(prop, fn);
      }
      return fn;
    },
    set(_t, prop, value) {
      return Reflect.set(materialize(), prop, value);
    },
    has(_t, prop) {
      if (prop === ZOD_TARGET) return true;
      return Reflect.has(materialize(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(materialize());
    },
    getOwnPropertyDescriptor(_t, prop) {
      const desc = Reflect.getOwnPropertyDescriptor(materialize(), prop);
      if (desc && !desc.configurable) return { ...desc, configurable: true };
      return desc;
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(materialize());
    },
  });
  return proxy;
}
