/**
 * The pair a To do row offers, planned from the places before the page's objects are read (`todo.ts` fills them in):
 * a ready invoice draft and its one waiting payment, a payment and its one invoice, and a booked invoice's or receipt's
 * row and the payment it points to.
 */
import type { FinanceItemAsk, FinanceProposal } from '@whombat/core';
import type { TodoPlace } from '@whombat/core/finance';
import { counterpartyIdOfRef, type OpenItemRow } from './booking/facts';
import { draftSettledBy, type PairDossier, type TodoPairs } from './todo-pairs';

/** What a row's pair of a payment and its invoice is made of, before the page's objects are read. */
export interface PairPlan {
  bankLineId: string;
  dossierId: string | null;
  proposal: { id: string; version: number } | null;
  item: { itemRef: string; side: 'receivable' | 'payable'; open: number } | null;
}

/**
 * The pair a row offers: on a ready invoice draft, its one waiting payment; on a payment, its one invoice, booked
 * already or with a ready draft that leaves exactly what the payment settles. A draft whose item has money open in the
 * books already (a credit note on an invoice, a second copy), or that another draft takes from too (a credit note's or
 * a payment's draft waiting on the same invoice), leaves more or less than its own amount: no pair.
 */
export function planPair(
  place: TodoPlace,
  ctx: {
    pairs: TodoPairs;
    readyDraftOf: ReadonlyMap<string, string>;
    allOpenItems: readonly Pick<OpenItemRow, 'administrationId' | 'itemRef' | 'open'>[];
    itemAsks: ReadonlyMap<string, FinanceItemAsk>;
    onePaymentRow: boolean;
  },
  dossierOf: ReadonlyMap<string, Pick<PairDossier, 'kind' | 'counterpartyId'>>,
  draftOf: ReadonlyMap<string, FinanceProposal>,
  draftsOnItem: ReadonlyMap<string, number>,
): PairPlan | null {
  const openInBooks = (draft: FinanceProposal) =>
    draft.lines.some(
      (l) =>
        l.itemRef !== null &&
        ((draftsOnItem.get(`${draft.administrationId}:${l.itemRef}`) ?? 0) > 1 ||
          ctx.allOpenItems.some(
            (i) => i.administrationId === draft.administrationId && i.itemRef === l.itemRef && i.open !== 0,
          )),
    );
  const withDraft = (dossierId: string, proposalId: string | undefined): PairPlan | null => {
    const pay = ctx.pairs.paymentOfDossier.get(dossierId);
    const draft = proposalId ? draftOf.get(proposalId) : undefined;
    const dossier = dossierOf.get(dossierId);
    if (!pay || !draft || !dossier || !draftSettledBy(draft, dossier.kind, pay.amount)) return null;
    if (openInBooks(draft)) return null;
    // A draft whose item was put under another party than its document's pays that party: the pair weighed the document's.
    const onItem = draft.lines.find((l) => l.itemRef !== null);
    const itemParty = onItem?.counterpartyId ?? counterpartyIdOfRef(onItem?.itemRef);
    if (dossier.counterpartyId && itemParty !== dossier.counterpartyId) return null;
    return {
      bankLineId: pay.bankLineId,
      dossierId,
      proposal: { id: draft.id, version: draft.version },
      item: null,
    };
  };
  if (place.kind === 'draft' && place.group === 'ready' && place.dossierId && place.proposalId) {
    return place.bankLineId === null ? withDraft(place.dossierId, place.proposalId) : null;
  }
  // A booked invoice asking how it was paid, whose payment it points to fits it and nothing else: booked in one press.
  if (place.kind === 'item') {
    const ask = ctx.onePaymentRow ? ctx.itemAsks.get(place.key) : undefined;
    const lineId = ask?.paidBy?.id;
    const target = lineId ? ctx.pairs.ofLine.get(lineId) : undefined;
    if (!ask || !lineId || target?.kind !== 'item' || target.itemRef !== ask.itemRef) return null;
    if (target.administrationId !== place.administrationId || target.open !== ask.open) return null;
    return {
      bankLineId: lineId,
      dossierId: target.dossierId,
      proposal: null,
      item: { itemRef: target.itemRef, side: target.side, open: target.open },
    };
  }
  if (place.kind !== 'bank_line' || !place.bankLineId) return null;
  const target = ctx.pairs.ofLine.get(place.bankLineId);
  if (target?.kind === 'dossier') return withDraft(target.dossierId, ctx.readyDraftOf.get(target.dossierId));
  if (target?.kind !== 'item') return null;
  return {
    bankLineId: place.bankLineId,
    dossierId: target.dossierId,
    proposal: null,
    item: { itemRef: target.itemRef, side: target.side, open: target.open },
  };
}
