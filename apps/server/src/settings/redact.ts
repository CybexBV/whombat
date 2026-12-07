/**
 * What the assistant reads of a setting's answer. A shared link's address carries the key that opens what it shares
 * (after `#`), so the assistant reads every other fact of a link but never its address: a link stays where the person
 * made it, and the assistant's turn, which a channel may see, never holds one.
 */

/** Ops whose answers hold shared links' addresses. */
const LINK_OPS = /^shares\./;

/** A copy without every `url` key, at any depth. */
function withoutUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUrls);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([k]) => k !== 'url')
      .map(([k, v]) => [k, withoutUrls(v)]),
  );
}

/** The answer as the assistant reads it. */
export function outputForAssistant(op: string, output: unknown): unknown {
  return LINK_OPS.test(op) ? withoutUrls(output) : output;
}
