/**
 * The rate a document takes as its page shows it (docs/architecture/finance.md, “ECB rates”), so the owner proposes its
 * booking without typing one: the ECB's with its day (`ecbRate`, offered in Change rate too), a linked credit note's
 * invoice's (`invoiceRate`, its page then naming it a credit note at its invoice's rate), and for a foreign receipt a
 * one-tap suggestion (`suggestedRate`, linked euro bank line first else stored ECB rate, applied only when tapped as
 * the owner's own rate). A ready document whose rate the drafter refuses (`dossierDraft`: it would come to nothing, or
 * be too large to hold) gets neither, but why (`rateRefused`), so the page asks the owner's instead of offering a
 * proposal that drafts nothing.
 */
import type { FinanceDossierAnswer } from '@whombat/core/contracts';
import type { Db, Tx } from '../../db/client';
import { type DossierRow, dossierDraft } from '../booking/dossiers';
import { documentRate } from './dossier-rate';
import { booksCurrencyOf, receiptSuggestedRate } from './rates';

type PageRates = Required<Pick<FinanceDossierAnswer, 'ecbRate' | 'invoiceRate'>> &
  Pick<FinanceDossierAnswer, 'rateRefused' | 'suggestedRate'>;

export async function dossierRates(db: Db | Tx, dossier: DossierRow): Promise<PageRates> {
  if (dossier.kind === 'receipt') {
    let suggestedRate: FinanceDossierAnswer['suggestedRate'] = null;
    if (dossier.adminId && (dossier.status === 'ready' || dossier.status === 'proposed')) {
      const books = await booksCurrencyOf(db, dossier.adminId);
      if (books) {
        const candidate = await receiptSuggestedRate(db, dossier.burrowId, dossier, books);
        if (candidate) {
          if (dossier.status === 'ready') {
            const draft = await dossierDraft(db, dossier.burrowId, dossier, {
              rate: candidate.rate,
              source: 'manual',
            });
            if (draft.ok) suggestedRate = candidate;
          } else {
            suggestedRate = candidate;
          }
        }
      }
    }
    return { ecbRate: null, invoiceRate: null, suggestedRate };
  }
  const rate = await documentRate(db, dossier);
  const currency = dossier.fields.currency;
  if (!rate || !currency) return { ecbRate: null, invoiceRate: null, suggestedRate: null };
  if (dossier.status === 'ready') {
    // The drafter's own checks: what it refuses, a proposal at this rate would draft nothing.
    const draft = await dossierDraft(db, dossier.burrowId, dossier);
    if (!draft.ok && (draft.tooSmall || draft.tooLarge))
      return {
        ecbRate: null,
        invoiceRate: null,
        rateRefused: draft.tooSmall ? 'fx_too_small' : 'fx_too_large',
        suggestedRate: null,
      };
  }
  return {
    ecbRate: rate.source === 'ecb' && rate.date ? { currency, rate: rate.rate, date: rate.date } : null,
    invoiceRate: rate.from === 'invoice' ? { currency, rate: rate.rate } : null,
    suggestedRate: null,
  };
}
