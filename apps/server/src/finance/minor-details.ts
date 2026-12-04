import type { JsonValue } from '@whombat/core';
import { FINANCE_AI_READING_MINOR, FINANCE_RECEIPTS_MINOR } from '@whombat/protocol/session';

/**
 * An error's details as a caller's session minor reads them: a stale change answers with the dossier or draft as it is
 * now, so what came with receipts (a typed receipt's facts, an own-money origin, what a draft waits for) is left out
 * below the receipts minor, and what came with AI reading (a read, a receipt typed with AI's help) below its minor, as
 * in every other answer.
 */
export function detailsForMinor(details: JsonValue, protocolMinor?: number): JsonValue {
  if (protocolMinor === undefined || protocolMinor >= FINANCE_AI_READING_MINOR) return details;
  const beforeReceipts = protocolMinor < FINANCE_RECEIPTS_MINOR;
  const walk = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(walk);
    if (value === null || typeof value !== 'object') return value;
    const out: { [key: string]: JsonValue } = {};
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (key === 'aiRead' || key === 'aiPrefilled') continue;
      if (!beforeReceipts) {
        out[key] = walk(v);
        continue;
      }
      if (key === 'receipt' || key === 'waitsFor' || key === 'bookAfter' || key === 'paidBy') continue;
      const own = v !== null && typeof v === 'object' && !Array.isArray(v) && v.kind === 'item_answer';
      out[key] = key === 'origin' && own ? null : walk(v);
    }
    return out;
  };
  return walk(details);
}
