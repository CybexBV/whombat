/**
 * One account's lines from a statement file and from the bank link never hold one movement twice (`mixed-sources.ts`):
 * the link files a line by its Brussels day, a file by the day the bank wrote, so one transfer can sit a day apart in
 * the two. Until both carry the bank's own reference, what can't be told apart is refused.
 */
import type { FinanceDate } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { brusselsDay } from '../bank-link/schedule';
import { fileAgainstLink, type MixedLine, meetUnclear } from './mixed-sources';

const d = (day: string) => day as FinanceDate;
const at = (
  day: string,
  amount: number,
  bankRef: string | null = null,
  counterpartyIban: string | null = null,
) => ({ day: d(day), amount, bankRef, counterpartyIban }) satisfies MixedLine;

describe('a statement file against the bank link’s days', () => {
  // A transfer at 23:05 UTC on 24 November: the link has it on the 25th (Brussels), a file on the 24th.
  const transfer = '2026-11-24T23:05:00.000Z';
  const linkDay = brusselsDay(transfer);
  const cover = { from: d('2026-11-25'), to: d('2026-11-30') };

  it('puts the 23:05 UTC transfer on the next day in Brussels', () => {
    expect(linkDay).toBe('2026-11-25');
  });

  it('refuses a file ending the day before the link’s first day with a line that may be the link’s', () => {
    const file = { fromDate: d('2026-11-01'), toDate: d('2026-11-24'), lines: [at('2026-11-24', -5000)] };
    expect(fileAgainstLink(file, cover, [at(linkDay, -5000)])).toBe(true);
    // Another amount, or another counterparty, is another movement.
    expect(fileAgainstLink(file, cover, [at(linkDay, -5001)])).toBe(false);
    expect(
      fileAgainstLink({ ...file, lines: [at('2026-11-24', -5000, null, 'NL91ABNA0417164300')] }, cover, [
        at(linkDay, -5000, null, 'NL02ABNA0123456789'),
      ]),
    ).toBe(false);
    // Both with the bank's own reference: told apart whatever their day.
    expect(
      fileAgainstLink({ ...file, lines: [at('2026-11-24', -5000, 'B1')] }, cover, [at(linkDay, -5000, 'B2')]),
    ).toBe(false);
  });

  it('refuses a file over the link’s days while a line there has no bank reference, on either side', () => {
    const over = { fromDate: d('2026-11-20'), toDate: d('2026-11-26'), lines: [at('2026-11-24', -5000)] };
    expect(fileAgainstLink(over, cover, [at(linkDay, -5000)])).toBe(true);
    // The file's days end the day before the link's transfer: the transfer still sits on the shared days' edge.
    const edge = { fromDate: d('2026-11-25'), toDate: d('2026-11-28'), lines: [at('2026-11-26', 300, 'B5')] };
    expect(
      fileAgainstLink(edge, { from: d('2026-11-26'), to: d('2026-11-30') }, [at('2026-11-29', -5000)]),
    ).toBe(true);
    // Days the link covers without lines count too: the file's own line on them is unclear.
    expect(fileAgainstLink({ ...over, lines: [at('2026-11-26', 100)] }, cover, [])).toBe(true);
    // Every line on the shared days with the bank's reference: allowed.
    expect(
      fileAgainstLink({ ...over, lines: [at('2026-11-26', 100, 'B9')] }, cover, [
        at('2026-11-25', -5000, 'B1'),
      ]),
    ).toBe(false);
  });

  it('refuses a file that starts the day after the link’s last day with a line that may be the link’s', () => {
    const after = { fromDate: d('2026-12-01'), toDate: d('2026-12-31'), lines: [at('2026-12-01', 700)] };
    expect(fileAgainstLink(after, cover, [at('2026-11-30', 700)])).toBe(true);
    expect(fileAgainstLink(after, cover, [at('2026-11-29', 700)])).toBe(false);
  });

  it('weighs the link’s first day against a file’s last the same way', () => {
    expect(meetUnclear([at('2026-11-24', -5000)], [at(linkDay, -5000)])).toBe(true);
    expect(meetUnclear([at('2026-11-24', -5000, 'B1')], [at(linkDay, -5000, 'B1')])).toBe(false);
  });
});
