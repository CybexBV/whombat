/**
 * What the assistant reads of a setting's answer. Some addresses open something by themselves: a shared link's carries
 * the key to what it shares (after `#`), Tailscale's sign-in link adds the box to whichever tailnet opens it, and a
 * sign-in's device code signs the box in to the account of whoever types it, as Whombat Link's code while it starts
 * links the box to whoever types it. The assistant reads every other fact of
 * them but never the address or the code, so its turn, which a channel may see, never holds one: the person opens them
 * where they are, on the page.
 */

/** Ops whose answers hold such addresses (Tailscale's status is part of `reach.get` too), and the key it is under. */
const HIDDEN: readonly [ops: RegExp, key: string][] = [
  [/^shares\./, 'url'],
  [/^(host\.tailscale(\..+)?|reach\.get)$/, 'loginUrl'],
  [/^signins\./, 'userCode'],
  [/^(reach\.get|link\..+)$/, 'pending'],
  [/^signins\./, 'verificationUri'],
];

/** A copy without every `key` key, at any depth. */
function without(value: unknown, key: string): unknown {
  if (Array.isArray(value)) return value.map((v) => without(v, key));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([k]) => k !== key)
      .map(([k, v]) => [k, without(v, key)]),
  );
}

/** The answer as the assistant reads it. */
export function outputForAssistant(op: string, output: unknown): unknown {
  return HIDDEN.reduce((out, [ops, key]) => (ops.test(op) ? without(out, key) : out), output);
}
