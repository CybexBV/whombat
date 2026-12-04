/**
 * The exchange rate of a document's booking in another currency (docs/architecture/finance.md, “ECB rates”): the one
 * rate its lines in that currency carry, where it comes from, and the ECB day a draft at the ECB's rate names. Pure.
 */
import type { FinanceProposal, ProposalLine } from '@whombat/core';
import { sameFxRate } from '@whombat/core/finance';
import { formatLocaleNumber } from '@whombat/core/i18n';

export interface DraftRate {
  currency: string;
  /** Units of the books' currency for one of `currency`, as the lines carry it. */
  rate: string;
  /** Where the rate comes from when every line agrees, else null. */
  source: NonNullable<ProposalLine['fxSource']> | null;
  /** The day of the ECB's rate, for a draft at the ECB's rate. */
  date: string | null;
}

/** The rate a booking's lines in another currency carry, or null without them or with more than one rate. */
export function draftRateOf(proposal: Pick<FinanceProposal, 'lines' | 'fxDate'>): DraftRate | null {
  const foreign = proposal.lines.filter((l) => l.sourceCurrency && l.fxRate);
  const first = foreign[0];
  if (!first?.sourceCurrency || !first.fxRate) return null;
  const currency = first.sourceCurrency;
  const rate = first.fxRate;
  if (foreign.some((l) => l.sourceCurrency !== currency || !sameFxRate(l.fxRate, rate))) return null;
  const source = foreign.every((l) => l.fxSource === first.fxSource) ? (first.fxSource ?? null) : null;
  return { currency, rate, source, date: source === 'ecb' ? (proposal.fxDate ?? null) : null };
}

/** A rate as the owner would type it in the page's language: `0,9236168837` where a comma is the decimal sign. */
export function rateInput(rate: string, locale: string): string {
  return formatLocaleNumber(1.5, locale).includes(',') ? rate.replace('.', ',') : rate;
}
