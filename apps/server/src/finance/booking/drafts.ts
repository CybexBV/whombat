/**
 * Storing a draft booking proposal (docs/architecture/finance.md). Every part that proposes a booking (a ready
 * dossier, a bank line, a payroll run, an opening balance, the person, the assistant) stores it here, so the rule
 * "one draft per dossier or bank line at a time" holds in one place: a newer draft for the same dossier or bank line
 * supersedes the older one. Approving and posting is the ledger's (`ledger/approve.ts`).
 */
import { type DraftOrigin, newId, type ProposalKind, type ProposalLine } from '@whombat/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeProposals, type VatSetUnder } from '../../db/schema/index';
import type { ProposalRow } from '../views';

export interface DraftProposalInput {
  burrowId: string;
  adminId: string;
  kind: ProposalKind;
  entryDate: string;
  description: string;
  lines: ProposalLine[];
  madeBy: ProposalRow['madeBy'];
  /** Why Finance built this bank-line draft; null on other drafts (dossiers, payroll, opening, memorials). */
  origin?: DraftOrigin | null;
  /**
   * Who last set the draft's lines. When omitted, a `manual` draft takes `madeBy`, any other origin built by Finance
   * starts as `'rule'`, and a draft without an origin takes `madeBy`.
   */
  linesBy?: ProposalRow['madeBy'] | null;
  dossierId?: string | null;
  bankLineId?: string | null;
  counterpartyId?: string | null;
  invoiceNumber?: string | null;
  /** The day of the ECB rate its lines in another currency were converted at. */
  fxDate?: string | null;
  /** Where that rate came from: the ECB's, its invoice's, or a person's. */
  fxFrom?: ProposalRow['fxFrom'];
  /** The scheme and day a document draft's VAT was set under (`buildDossierDraft`); null on other drafts. */
  vatSetUnder?: VatSetUnder | null;
}

export type DraftAuthorship = Pick<ProposalRow, 'origin' | 'edited' | 'linesBy' | 'madeBy'>;

/** Who initially set a stored draft's lines: Finance's rule for what Finance builds, the maker for a manual draft. */
export function initialLinesBy(
  input: Pick<DraftProposalInput, 'origin' | 'madeBy' | 'linesBy'>,
): ProposalRow['madeBy'] | null {
  if (input.linesBy !== undefined) return input.linesBy;
  if (input.origin) return input.origin.kind === 'manual' ? input.madeBy : 'rule';
  return input.madeBy;
}

/**
 * Whether a draft is the owner's hand work: a draft with origin `manual` or `edited` whose lines were last set by the
 * owner (`linesBy`) and whose last change of any kind was the owner's (`madeBy`). A draft from before origins were kept
 * (`origin === null`) is never hand work, nor is a draft Finance built whose date alone was moved, nor one the
 * assistant changed (even after a rollback where an older runtime left `linesBy` as the owner's).
 */
export function isHandWork(draft: DraftAuthorship): boolean {
  return (
    draft.origin !== null &&
    (draft.origin.kind === 'manual' || draft.edited) &&
    draft.linesBy === 'person' &&
    draft.madeBy === 'person'
  );
}

/**
 * Whether a draft is `manual` hand work: made by hand on a bank line by the owner, with the owner still the last to set
 * its lines and the last to change it. Only this stays exempt from approval's direction check on an open item.
 */
export function isManualHandWork(draft: DraftAuthorship): boolean {
  return draft.origin?.kind === 'manual' && isHandWork(draft);
}

/**
 * Whether a draft is still as Finance built it: not `edited` and still at version 1. Every save bumps the version, an
 * older runtime's too, so a draft changed after a rollback is never taken for an unedited answer or fallback.
 */
export function isUnedited(draft: Pick<ProposalRow, 'edited' | 'version'>): boolean {
  return !draft.edited && draft.version === 1;
}

function sameProposalLine(a: ProposalLine, b: ProposalLine): boolean {
  return (
    a.accountCode === b.accountCode &&
    a.debit === b.debit &&
    a.credit === b.credit &&
    a.description === b.description &&
    a.vatCode === b.vatCode &&
    a.vatRate === b.vatRate &&
    a.vatBase === b.vatBase &&
    a.sourceCurrency === b.sourceCurrency &&
    a.sourceAmount === b.sourceAmount &&
    a.fxRate === b.fxRate &&
    a.fxSource === b.fxSource &&
    a.counterpartyId === b.counterpartyId &&
    a.itemRef === b.itemRef &&
    a.documentId === b.documentId &&
    a.bankLineId === b.bankLineId &&
    Boolean(a.placeholder) === Boolean(b.placeholder)
  );
}

/** Whether two stored line lists book the exact same lines. */
export function sameProposalLines(a: readonly ProposalLine[], b: readonly ProposalLine[]): boolean {
  return a.length === b.length && a.every((line, i) => sameProposalLine(line, b[i] as ProposalLine));
}

/** The VAT the lines carry, in any order: each coded line's code, rate and base. */
const vatOfLines = (lines: readonly ProposalLine[]): string =>
  lines
    .flatMap((l) => (l.vatCode === null ? [] : [`${l.vatCode}|${l.vatRate ?? ''}|${l.vatBase ?? ''}`]))
    .sort()
    .join('\n');

/**
 * Whether a save changed the VAT of a draft's lines (a code, rate or base, or a VAT line added or taken out): the
 * owner's own choice about its VAT. Moving its day, its words or its account is not.
 */
export function vatOfLinesChanged(before: readonly ProposalLine[], after: readonly ProposalLine[]): boolean {
  return vatOfLines(before) !== vatOfLines(after);
}

/** What says which day Whombat's rules dated a draft on (`ruleDayOf`). */
export type RuleDating = Pick<ProposalRow, 'entryDate' | 'madeBy' | 'edited' | 'ruleDay'>;

/**
 * The day Whombat's rules dated a draft on: kept on the draft once someone changed it (`updateProposal`), else its own
 * day while it is the rules' unchanged draft. Null for a draft the rules didn't date.
 */
export function ruleDayOf(draft: RuleDating): string | null {
  return draft.ruleDay ?? (draft.madeBy === 'rule' && !draft.edited ? draft.entryDate : null);
}

/** Whether a draft still has the day the rules gave it: new words or lines leave it so, a day someone picked doesn't. */
export const ruleDated = (draft: RuleDating): boolean => ruleDayOf(draft) === draft.entryDate;

/**
 * How a save through `updateProposal` updates `edited` and `linesBy`, compared before and after as stored. Changing
 * what the draft books (lines, booking date, counterparty or invoice number) sets `edited`; `linesBy` changes only when
 * the lines themselves change. A description change alone leaves both as they were.
 */
export function nextDraftAuthorship(
  before: Pick<
    ProposalRow,
    'entryDate' | 'counterpartyId' | 'invoiceNumber' | 'lines' | 'edited' | 'linesBy'
  >,
  after: Pick<ProposalRow, 'entryDate' | 'counterpartyId' | 'invoiceNumber' | 'lines'>,
  changer: 'person' | 'assistant',
): {
  edited: boolean;
  linesBy: ProposalRow['madeBy'] | null;
  linesChanged: boolean;
  bookingChanged: boolean;
} {
  const linesChanged = !sameProposalLines(before.lines, after.lines);
  const bookingChanged =
    linesChanged ||
    after.entryDate !== before.entryDate ||
    after.counterpartyId !== before.counterpartyId ||
    after.invoiceNumber !== before.invoiceNumber;
  return {
    edited: before.edited || bookingChanged,
    linesBy: linesChanged ? changer : before.linesBy,
    linesChanged,
    bookingChanged,
  };
}

/** Drops `itemRef` on every line whose account is not a receivables or payables account (`itemAccountCodes`). */
export function stripNonItemRefs(
  lines: readonly ProposalLine[],
  itemAccountCodes: ReadonlySet<string>,
): ProposalLine[] {
  return lines.map((l) =>
    l.itemRef !== null && !itemAccountCodes.has(l.accountCode) ? { ...l, itemRef: null } : l,
  );
}

/**
 * Drops a line's `itemRef` whenever its account in `adminId` doesn't hold the `receivables` or `payables` role.
 * Shared by `createProposal` and `updateProposal` so neither an older app nor the assistant can leave an open-item
 * reference on an expense, revenue or suspense line.
 */
export async function dropNonItemRefs(
  db: Db | Tx,
  adminId: string,
  lines: readonly ProposalLine[],
): Promise<ProposalLine[]> {
  const codes = [...new Set(lines.flatMap((l) => (l.itemRef !== null ? [l.accountCode] : [])))];
  if (codes.length === 0) return [...lines];
  const accounts = await db
    .select({ code: financeAccounts.code })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.adminId, adminId),
        inArray(financeAccounts.code, codes),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    );
  return stripNonItemRefs(lines, new Set(accounts.map((a) => a.code)));
}

/** Stores `input` as a new draft, superseding the current draft of the same dossier or bank line. Inside a command. */
export async function storeDraftProposal(tx: Tx, input: DraftProposalInput, now: Date): Promise<ProposalRow> {
  if (input.dossierId) await supersedeDraft(tx, eq(financeProposals.dossierId, input.dossierId), now);
  if (input.bankLineId) await supersedeDraft(tx, eq(financeProposals.bankLineId, input.bankLineId), now);
  return insertDraft(tx, input, now);
}

/**
 * Stores `input` in place of the rule's untouched draft `read`, only while it is still that draft: pending, made by the
 * rule, never edited, at the version read, its dossier still `proposed`. One statement supersedes it, so a draft
 * approved, edited or replaced meanwhile is never overwritten; null (nothing stored) when it no longer is.
 */
export async function replaceUntouchedDraft(
  tx: Tx,
  read: { id: string; version: number },
  input: DraftProposalInput,
  now: Date,
): Promise<ProposalRow | null> {
  const [hit] = await tx
    .update(financeProposals)
    .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: now })
    .where(
      and(
        eq(financeProposals.id, read.id),
        eq(financeProposals.status, 'draft'),
        eq(financeProposals.madeBy, 'rule'),
        eq(financeProposals.edited, false),
        eq(financeProposals.version, read.version),
        sql`exists (select 1 from finance_dossiers d where d.id = ${financeProposals.dossierId} and d.status = 'proposed')`,
      ),
    )
    .returning({ id: financeProposals.id });
  if (!hit) return null;
  return insertDraft(tx, input, now);
}

async function insertDraft(tx: Tx, input: DraftProposalInput, now: Date): Promise<ProposalRow> {
  const [row] = await tx
    .insert(financeProposals)
    .values({
      id: newId('financeProposal'),
      burrowId: input.burrowId,
      adminId: input.adminId,
      dossierId: input.dossierId ?? null,
      bankLineId: input.bankLineId ?? null,
      kind: input.kind,
      status: 'draft',
      version: 1,
      entryDate: input.entryDate,
      description: input.description,
      counterpartyId: input.counterpartyId ?? null,
      invoiceNumber: input.invoiceNumber ?? null,
      lines: input.lines,
      madeBy: input.madeBy,
      origin: input.origin ?? null,
      edited: false,
      linesBy: initialLinesBy(input),
      fxDate: input.fxDate ?? null,
      fxFrom: input.fxFrom ?? null,
      vatSetUnder: input.vatSetUnder ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error('proposal not stored');
  return row;
}

async function supersedeDraft(tx: Tx, which: ReturnType<typeof eq>, now: Date): Promise<void> {
  await tx
    .update(financeProposals)
    .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: now })
    .where(and(which, eq(financeProposals.status, 'draft')));
}
