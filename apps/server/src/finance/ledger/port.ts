/**
 * The ledger of record behind an administration (docs/decisions/finance.md): where an approved booking is posted and a
 * posted one reversed. Whombat's own journal is the only one (`whombat.ts`); an administration names its ledger in
 * `ledgerOfRecord`, so another can be added behind the same two calls without changing what calls them. Reports read
 * Whombat's journal (`finance_lines`) whatever the ledger.
 *
 * Both calls run inside the command's transaction and write a `finance_postings` row keyed by the caller's
 * idempotency key: the same key again answers what the first call did (`replay`) and writes nothing.
 */
import type { LedgerOfRecord, ProposalLine } from '@whombat/core';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';

/** A booking to post, exactly as approved. */
export interface PostRequest {
  administrationId: string;
  proposalId: string;
  proposalVersion: number;
  kind: string;
  /** The bank line the booking books, when it books one: its money on a VAT account waits for a VAT code. */
  bankLineId?: string | null;
  /** The dossier it books, when it books one: a sale's VAT may be rounded per line of its invoice. */
  dossierId?: string | null;
  entryDate: string;
  description: string;
  lines: readonly ProposalLine[];
  idempotencyKey: string;
  /** The import that brought the booking (an opening balance), kept on the entry. */
  importId?: string | null;
}

export interface PostResult {
  postingId: string;
  entryId: string;
  entryNumber: number;
  /** The key was used before: nothing new was written. */
  replay: boolean;
}

export interface ReverseRequest {
  administrationId: string;
  entryId: string;
  /** The reversal's own day (the original's month may be closed). */
  entryDate: string;
  reason: string;
  idempotencyKey: string;
}

export interface ReverseResult {
  postingId: string;
  /** The reversal. */
  entryId: string;
  entryNumber: number;
  reversedEntryId: string;
  replay: boolean;
}

export interface LedgerPort {
  readonly kind: LedgerOfRecord['kind'];
  post(tx: Tx, ctx: ApplyContext, request: PostRequest): Promise<PostResult>;
  reverse(tx: Tx, ctx: ApplyContext, request: ReverseRequest): Promise<ReverseResult>;
}
