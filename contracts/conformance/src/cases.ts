/** The shape of the hand-written schema conformance cases, shared by the files that hold them. */

/** `output`: what a valid value parses to when it differs from `value` (unknown members stripped, CT-14). */
export type Case = { schema: string; name: string; valid: boolean; value: unknown; output?: unknown };

/** A valid base value for `schema` and its targeted mutations. */
export function cases(
  schema: string,
  base: Record<string, unknown>,
  variants: ([string, unknown, boolean] | [string, unknown, boolean, unknown])[],
): Case[] {
  return [
    { schema, name: 'base', valid: true, value: base },
    ...variants.map(([name, value, valid, output]) => ({
      schema,
      name,
      valid,
      value,
      ...(output === undefined ? {} : { output }),
    })),
  ];
}
