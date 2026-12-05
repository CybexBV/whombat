import type { DraftLookReason, JsonValue } from '@whombat/core';
import { isCostAnswer } from '@whombat/core/finance';
import {
  FINANCE_AI_READING_MINOR,
  FINANCE_AI_SHARED_MAIL_MINOR,
  FINANCE_BUSINESS_STOP_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_REMATCH_MINOR,
} from '@whombat/protocol/session';
import { filterLookReasonsForMinor } from './views';

/** The keys only an app that knows receipts reads, wherever they sit in the details. */
const RECEIPTS_ONLY = new Set(['receipt', 'typeFirst', 'waitsFor', 'bookAfter', 'paidBy', 'holder']);

/**
 * An error's details as a caller's session minor reads them: a stale change answers with the dossier or draft as it is
 * now, and a line a receipt holds is refused naming that receipt, so what came with receipts (a typed receipt's facts,
 * whether it is typed first, an own-money origin, what a draft waits for, the receipt holding a line) is left out below
 * the receipts minor, a cost answer's origin (*Receipt lost*, *No receipt for this kind*) below the double check's,
 * what came with AI reading (a read, a receipt typed with AI's help) below its minor, a business's stop day below minor
 * 91, `beforeStart` / `suggestedRate` below minor 93, and whether the owner asked for a read (`aiRead.askedByOwner`)
 * below minor 94, as in every other answer. A draft's look reasons read as the caller's minor reads them anywhere else:
 * an app from before a business could stop sees Whombat's draft in it as one that no longer fits, once.
 */
export function detailsForMinor(details: JsonValue, protocolMinor?: number): JsonValue {
  if (protocolMinor === undefined || protocolMinor >= FINANCE_AI_SHARED_MAIL_MINOR) return details;
  const knowsRatesBeforeStart = protocolMinor >= FINANCE_RATES_BEFORE_START_MINOR;
  const knowsReceipts = protocolMinor >= FINANCE_RECEIPTS_MINOR;
  const knowsCostAnswers = protocolMinor >= FINANCE_REMATCH_MINOR;
  const knowsAi = protocolMinor >= FINANCE_AI_READING_MINOR;
  const knowsStop = protocolMinor >= FINANCE_BUSINESS_STOP_MINOR;
  const unknownOrigin = (v: JsonValue): boolean => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    if (v.kind === 'item_answer') return !knowsReceipts;
    return !knowsCostAnswers && v.kind === 'answer' && typeof v.answer === 'string' && isCostAnswer(v.answer);
  };
  const walk = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(walk);
    if (value === null || typeof value !== 'object') return value;
    const out: { [key: string]: JsonValue } = {};
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (!knowsRatesBeforeStart && (key === 'beforeStart' || key === 'suggestedRate')) continue;
      if (!knowsAi && (key === 'aiRead' || key === 'aiPrefilled')) continue;
      // Whether the owner asked for a read themselves; only a read carries it.
      if (key === 'askedByOwner') continue;
      if (!knowsReceipts && RECEIPTS_ONLY.has(key)) continue;
      // A business's stop day; the day KOR ended in a draft's reason has the same name and stays.
      if (!knowsStop && key === 'endedOn' && 'legalName' in value) continue;
      if (key === 'lookReasons' && Array.isArray(v)) {
        out[key] = filterLookReasonsForMinor(
          v as unknown as DraftLookReason[],
          protocolMinor,
        ) as unknown as JsonValue;
        continue;
      }
      out[key] = key === 'origin' && unknownOrigin(v) ? null : walk(v);
    }
    return out;
  };
  return walk(details);
}
