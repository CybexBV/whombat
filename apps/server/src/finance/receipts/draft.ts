/**
 * What a typed receipt changes in its booking draft, which is otherwise drafted as any document's: the account for
 * what was bought wins over the shop's learned account (*Other* keeps that), and a receipt of a closed month is drafted
 * on the first day of the next open month. The typed facts count only while the dossier is a receipt, and its day is
 * the dossier's own (a field edit moves it).
 */
import type { BookingCounterparty } from '@whombat/core/finance';
import { openReceiptDay } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { type BookingChart, postingBounds } from '../booking/facts';
import type { DossierRow } from '../documents/views';
import { receiptCostAccount } from './accounts';

export interface ReceiptDraftFacts {
  entryDate: string;
  counterparty: BookingCounterparty | null;
  fallbackAccountCode: string | null;
}

/** The receipt's draft facts, or null for a dossier that isn't a typed receipt. */
export async function receiptDraftFacts(
  db: Db | Tx,
  chart: BookingChart,
  dossier: Pick<DossierRow, 'receipt' | 'kind' | 'fields'>,
  counterparty: BookingCounterparty | null,
): Promise<ReceiptDraftFacts | null> {
  const receipt = dossier.kind === 'receipt' ? dossier.receipt : null;
  if (!receipt) return null;
  const adminId = chart.administration.id;
  const bounds = (await postingBounds(db, [adminId])).get(adminId);
  const entryDate = openReceiptDay(
    dossier.fields.issueDate ?? receipt.date,
    bounds?.closedMonths ?? new Set(),
  );
  const account = receiptCostAccount(chart.accounts, receipt, entryDate);
  if (!account) return { entryDate, counterparty, fallbackAccountCode: null };
  return counterparty
    ? {
        entryDate,
        counterparty: { ...counterparty, defaultAccountCode: account.code },
        fallbackAccountCode: null,
      }
    : { entryDate, counterparty: null, fallbackAccountCode: account.code };
}
