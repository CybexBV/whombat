/**
 * What the VAT return's panel and dialog share (a box at session minor 72): typed whole euros, and which statement
 * blocks the owner can clear by confirming an account had no movement. Kept apart so the panel and its dialog import
 * it without importing each other.
 */
import type { VatFilingBlock } from '@whombat/core';
import { typedAmount } from './model';

/**
 * Whole euros as the box keeps them (cents), read as the page writes amounts (`1800`, `1.800` in Dutch, `1800.00`): null
 * when empty, `invalid` when it isn't an amount or has cents.
 */
export function wholeEurosInput(text: string, locale: string): number | null | 'invalid' {
  if (text.trim() === '') return null;
  const cents = typedAmount(text, locale);
  return cents === null || cents % 100 !== 0 ? 'invalid' : cents;
}

/** A statements block the owner can clear in the dialog: no statement runs to the period's end. */
export const quietBlock = (b: VatFilingBlock): b is Extract<VatFilingBlock, { kind: 'statements' }> =>
  b.kind === 'statements' && b.confirmable;
