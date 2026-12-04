/**
 * The `ecb_rate` ready note (docs/architecture/finance.md, “ECB rates”): a document's draft at the ECB's reference rate
 * says which rate and which day, so To do shows them before *Book* or *Book all*. Read from the draft itself: the rate
 * its lines hold and the day it keeps (`fxDate`), never the rates the box stores now. Pure.
 */
import type { DraftReadyNote } from '@whombat/core';
import type { LookDraft } from './look-types';

export function ecbRateNotes(draft: Pick<LookDraft, 'dossierId' | 'lines' | 'fxDate'>): DraftReadyNote[] {
  if (!draft.dossierId || !draft.fxDate) return [];
  const line = draft.lines.find((l) => l.fxSource === 'ecb' && l.sourceCurrency && l.fxRate);
  if (!line?.sourceCurrency || !line.fxRate) return [];
  return [{ code: 'ecb_rate', currency: line.sourceCurrency, rate: line.fxRate, date: draft.fxDate }];
}
