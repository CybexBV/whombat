/**
 * Booking proposals by hand and what follows them (docs/architecture/finance.md): the owner or the assistant makes a
 * draft (a memorial entry, or one for a dossier or a bank line), changes it against its version, or rejects it.
 * Approving posts it (`ledger/approve.ts`); then its dossier and bank line are `booked`, and the counterparty learns
 * the account and VAT code the owner chose, for its next invoice. A reversal opens them again. A rejected draft gives
 * its dossier back as `ready` and its bank line as `new`.
 */
import type {
  FinanceProposal,
  FinanceProposalCreateBody,
  FinanceProposalUpdateBody,
  JsonObject,
  ProposalLine,
  ProposalProblem,
  VatCode,
} from '@whombat/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financePeriods,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { bankLedgerAccountIds, checkedRole } from '../ledger/bank-accounts';
import { dossierInvoiceLines, type InvoiceLines } from '../ledger/invoice-lines';
import { type LinkedDraft, lineLinkMisfit } from '../ledger/links';
import { type ProblemAccount, proposalProblems } from '../ledger/problems';
import { publishFinanceChanged, staleError } from '../module';
import { type ProposalRow, toFinanceProposal } from '../views';
import { setDossierStatus } from './dossiers';
import { storeDraftProposal } from './drafts';

type Reader = Db | Tx;

/** What keeps each proposal from being approved; nothing for one that is no longer a draft. Reads per administration. */
export async function withProblems(db: Reader, rows: readonly ProposalRow[]): Promise<FinanceProposal[]> {
  const open = rows.filter((r) => r.status === 'draft' || r.status === 'approved');
  const adminIds = [...new Set(open.map((r) => r.adminId))];
  const [admins, accounts, closed, bank, invoiceLines] =
    adminIds.length === 0
      ? [[], [], [], new Set<string>(), new Map<string, InvoiceLines>()]
      : await Promise.all([
          db
            .select({
              id: financeAdministrations.id,
              startDate: financeAdministrations.startDate,
              baseCurrency: financeAdministrations.baseCurrency,
            })
            .from(financeAdministrations)
            .where(inArray(financeAdministrations.id, adminIds)),
          db
            .select({
              adminId: financeAccounts.adminId,
              id: financeAccounts.id,
              code: financeAccounts.code,
              type: financeAccounts.type,
              role: financeAccounts.role,
              activeFrom: financeAccounts.activeFrom,
              activeUntil: financeAccounts.activeUntil,
            })
            .from(financeAccounts)
            .where(inArray(financeAccounts.adminId, adminIds)),
          db
            .select({
              adminId: financePeriods.adminId,
              startsOn: financePeriods.startsOn,
              endsOn: financePeriods.endsOn,
            })
            .from(financePeriods)
            .where(and(inArray(financePeriods.adminId, adminIds), eq(financePeriods.status, 'closed'))),
          bankLedgerAccountIds(db, adminIds),
          // A sale's VAT may be rounded per line of its invoice.
          dossierInvoiceLines(
            db,
            open.flatMap((r) => (r.dossierId ? [r.dossierId] : [])),
          ),
        ]);
  const start = new Map(admins.map((a) => [a.id, a.startDate]));
  const books = new Map(admins.map((a) => [a.id, a.baseCurrency]));
  const charts = new Map<string, Map<string, ProblemAccount>>();
  for (const a of accounts) {
    const chart = charts.get(a.adminId) ?? new Map<string, ProblemAccount>();
    // An account a bank account books on is the bank in the checks, as at posting.
    chart.set(a.code, { ...a, role: checkedRole(a, bank) });
    charts.set(a.adminId, chart);
  }
  return rows.map((row) => {
    if (row.status !== 'draft' && row.status !== 'approved') return toFinanceProposal(row, []);
    const problems: ProposalProblem[] = proposalProblems(
      row.lines,
      {
        entryDate: row.entryDate,
        startDate: start.get(row.adminId) ?? row.entryDate,
        accounts: charts.get(row.adminId) ?? new Map(),
        closed: closed.some(
          (p) => p.adminId === row.adminId && p.startsOn <= row.entryDate && p.endsOn >= row.entryDate,
        ),
        baseCurrency: books.get(row.adminId) ?? 'EUR',
        invoiceLines: row.dossierId ? invoiceLines.get(row.dossierId) : undefined,
      },
      row,
    );
    return toFinanceProposal(row, problems);
  });
}

export async function proposalView(db: Reader, row: ProposalRow): Promise<FinanceProposal> {
  return (await withProblems(db, [row]))[0] as FinanceProposal;
}

async function lockedProposal(tx: Tx, burrowId: string, id: string): Promise<ProposalRow> {
  const [row] = await tx
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.id, id), eq(financeProposals.burrowId, burrowId)))
    .for('update');
  if (!row) throw notFound('Proposal');
  return row;
}

async function checkVersion(tx: Tx, row: ProposalRow, expected: number): Promise<void> {
  if (row.version !== expected) throw staleError((await proposalView(tx, row)) as unknown as JsonObject);
}

async function checkCounterparty(tx: Tx, burrowId: string, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const [row] = await tx
    .select({ id: financeCounterparties.id })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.id, id), eq(financeCounterparties.burrowId, burrowId)));
  if (!row) throw notFound('Counterparty');
}

/**
 * The proposal's bank line is a booking's one link to a statement. A bank line's draft marks its lines on the
 * statement's bank account with that bank line, as Whombat's own drafts do, whoever wrote them: the entry then leads to
 * the statement line, and the line says what the money is. A line naming any other bank line loses that name: only the
 * proposal's own is checked and marked booked when it is posted.
 */
async function withBankLine(
  tx: Tx,
  bankLineId: string | null,
  lines: ProposalLine[],
): Promise<ProposalLine[]> {
  const own = lines.map((l) =>
    l.bankLineId && l.bankLineId !== bankLineId ? { ...l, bankLineId: null } : l,
  );
  if (!bankLineId) return own;
  const [bank] = await tx
    .select({ code: financeAccounts.code })
    .from(financeBankLines)
    .innerJoin(financeBankAccounts, eq(financeBankAccounts.id, financeBankLines.bankAccountId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(eq(financeBankLines.id, bankLineId));
  if (!bank) return own;
  return own.map((l) =>
    l.accountCode === bank.code && l.bankLineId !== bankLineId ? { ...l, bankLineId } : l,
  );
}

const LINK_REFUSED = {
  counterpartyId: (n: number) => `Line ${n} names a counterparty this Whombat doesn’t know.`,
  itemRef: (n: number) => `Line ${n} names an open item of another business or another counterparty.`,
  documentId: (n: number) => `Line ${n} names a document that isn’t this booking’s.`,
};

/** Refuses a draft whose lines point outside its business (`../ledger/links.ts`), as its header would be. */
async function checkLineLinks(tx: Tx, draft: LinkedDraft): Promise<void> {
  const misfit = await lineLinkMisfit(tx, draft);
  if (misfit) throw badRequest(LINK_REFUSED[misfit.field](misfit.line));
}

/** Dossiers that are done with (booked, a duplicate, not an invoice) take no new booking. */
const DOSSIER_DONE = new Set(['booked', 'duplicate', 'not_invoice']);

/** Makes a draft by hand: the owner's (`person`) or the assistant's in the owner's turn. */
export async function createProposal(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceProposalCreateBody,
  madeBy: 'person' | 'assistant',
  ownerId: string,
): Promise<ProposalRow> {
  const burrowId = ctx.burrow.id;
  const [admin] = await tx
    .select({ id: financeAdministrations.id })
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.id, input.administrationId),
        eq(financeAdministrations.burrowId, burrowId),
      ),
    );
  if (!admin) throw notFound('Administration');
  // An opening balance is what an import brings forward from the books before, and stays out of VAT for that reason:
  // a booking made by hand is never one, whatever it is called.
  if (input.kind === 'opening')
    throw badRequest('An opening balance comes in with an import. Book this as a memorial entry.');
  await checkCounterparty(tx, burrowId, input.counterpartyId);
  const [dossier] = input.dossierId
    ? await tx
        .select()
        .from(financeDossiers)
        .where(and(eq(financeDossiers.id, input.dossierId), eq(financeDossiers.burrowId, burrowId)))
        .for('update')
    : [];
  if (input.dossierId && (!dossier || dossier.adminId !== admin.id)) throw notFound('Dossier');
  if (dossier && DOSSIER_DONE.has(dossier.status))
    throw conflict('That document is booked or set aside already.');
  const [line] = input.bankLineId
    ? await tx
        .select()
        .from(financeBankLines)
        .where(and(eq(financeBankLines.id, input.bankLineId), eq(financeBankLines.burrowId, burrowId)))
        .for('update')
    : [];
  if (input.bankLineId && (!line || line.adminId !== admin.id)) throw notFound('Bank line');
  if (line && (line.status === 'booked' || line.status === 'ignored'))
    throw conflict('That bank line is booked or ignored already.');
  const lines = await withBankLine(tx, line?.id ?? null, input.lines);
  await checkLineLinks(tx, {
    burrowId,
    adminId: admin.id,
    dossierId: dossier?.id ?? null,
    madeBy,
    counterpartyId: input.counterpartyId ?? null,
    invoiceNumber: input.invoiceNumber ?? null,
    lines,
  });
  const row = await storeDraftProposal(
    tx,
    {
      burrowId,
      adminId: admin.id,
      kind: input.kind,
      entryDate: input.entryDate,
      description: input.description,
      lines,
      madeBy,
      dossierId: dossier?.id ?? null,
      bankLineId: line?.id ?? null,
      counterpartyId: input.counterpartyId,
      invoiceNumber: input.invoiceNumber,
    },
    ctx.now,
  );
  if (dossier) await setDossierStatus(tx, dossier, 'proposed', ctx.now);
  if (line)
    await tx
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: row.id, updatedAt: ctx.now })
      .where(eq(financeBankLines.id, line.id));
  await emitSaved(ctx, row);
  publishFinanceChanged(ctx, ownerId, row.adminId, [
    'proposals',
    ...(dossier ? (['dossiers'] as const) : []),
    ...(line ? (['bank'] as const) : []),
  ]);
  return row;
}

async function emitSaved(ctx: ApplyContext, row: ProposalRow): Promise<void> {
  await ctx.emit({
    type: 'finance.proposal_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: row.adminId,
      proposalId: row.id,
      version: row.version,
      kind: row.kind,
      madeBy: row.madeBy,
      lineCount: row.lines.length,
    },
  });
}

/**
 * The assistant's lines with Whombat's guess kept: its tool writes no `placeholder` mark, so while the draft holds
 * Whombat's guess, a line it leaves on the suspense account is still that guess, and the owner still chooses where the
 * money goes. The suspense account is whichever has that role now (the chart may have moved it since the guess). Only
 * the owner makes such a line their own choice.
 */
async function keepPlaceholders(
  tx: Tx,
  adminId: string,
  before: readonly ProposalLine[],
  after: readonly ProposalLine[],
): Promise<ProposalLine[]> {
  if (!before.some((l) => l.placeholder)) return [...after];
  const suspense = await tx
    .select({ code: financeAccounts.code })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.role, 'suspense')));
  const parked = new Set(suspense.map((a) => a.code));
  return after.map((l) => (parked.has(l.accountCode) && !l.placeholder ? { ...l, placeholder: true } : l));
}

/**
 * Changes a draft made against `expectedVersion`. The draft becomes the changer's (`madeBy`): a draft the owner or the
 * assistant changed is no longer Whombat's own, so a later run of the rules keeps it.
 */
export async function updateProposal(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceProposalUpdateBody & { proposalId: string },
  madeBy: 'person' | 'assistant',
  ownerId: string,
): Promise<ProposalRow> {
  const row = await lockedProposal(tx, ctx.burrow.id, input.proposalId);
  await checkVersion(tx, row, input.expectedVersion);
  if (row.status !== 'draft') throw conflict('Only a draft can be changed.');
  await checkCounterparty(tx, ctx.burrow.id, input.counterpartyId);
  const lines =
    input.lines === undefined
      ? undefined
      : await withBankLine(
          tx,
          row.bankLineId,
          madeBy === 'assistant'
            ? await keepPlaceholders(tx, row.adminId, row.lines, input.lines)
            : input.lines,
        );
  await checkLineLinks(tx, {
    burrowId: row.burrowId,
    adminId: row.adminId,
    dossierId: row.dossierId,
    madeBy,
    counterpartyId: input.counterpartyId !== undefined ? input.counterpartyId : row.counterpartyId,
    invoiceNumber: input.invoiceNumber !== undefined ? input.invoiceNumber : row.invoiceNumber,
    lines: lines ?? row.lines,
  });
  const [updated] = await tx
    .update(financeProposals)
    .set({
      ...(input.entryDate !== undefined ? { entryDate: input.entryDate } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.counterpartyId !== undefined ? { counterpartyId: input.counterpartyId } : {}),
      ...(input.invoiceNumber !== undefined ? { invoiceNumber: input.invoiceNumber } : {}),
      ...(lines !== undefined ? { lines } : {}),
      madeBy,
      version: row.version + 1,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, row.id))
    .returning();
  if (!updated) throw notFound('Proposal');
  await emitSaved(ctx, updated);
  publishFinanceChanged(ctx, ownerId, row.adminId, ['proposals']);
  return updated;
}

/**
 * Rejects a draft: its dossier is `ready` again and its bank line `new`, for another booking. The owner's reason stays
 * on the proposal to read; the event carries none.
 */
export async function rejectProposal(
  tx: Tx,
  ctx: ApplyContext,
  input: { proposalId: string; expectedVersion: number; reason?: string | undefined },
  ownerId: string,
): Promise<ProposalRow> {
  const row = await lockedProposal(tx, ctx.burrow.id, input.proposalId);
  await checkVersion(tx, row, input.expectedVersion);
  if (row.status !== 'draft' && row.status !== 'approved') throw conflict('Only a draft can be rejected.');
  const [updated] = await tx
    .update(financeProposals)
    .set({
      status: 'rejected',
      version: row.version + 1,
      rejectReason: input.reason?.trim() ? input.reason.trim().slice(0, 300) : null,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, row.id))
    .returning();
  if (!updated) throw notFound('Proposal');
  const freed = await freeSources(tx, ctx, row, 'proposed');
  await ctx.emit({
    type: 'finance.proposal_rejected',
    kind: 'System',
    text: null,
    where: null,
    payload: { administrationId: row.adminId, proposalId: row.id, version: updated.version },
  });
  publishFinanceChanged(ctx, ownerId, row.adminId, ['proposals', ...freed]);
  return updated;
}

/**
 * Gives a proposal's dossier back as `ready` and its bank line as `new`, when they are still in the state `from`
 * left them (`proposed` for a rejected draft, `booked` for a reversed entry) and still point to this proposal.
 */
async function freeSources(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  proposal: Pick<ProposalRow, 'id' | 'dossierId' | 'bankLineId'>,
  from: 'proposed' | 'booked',
): Promise<('dossiers' | 'bank')[]> {
  const areas: ('dossiers' | 'bank')[] = [];
  if (proposal.dossierId) {
    const [dossier] = await tx
      .select({ id: financeDossiers.id, status: financeDossiers.status })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, proposal.dossierId))
      .for('update');
    if (dossier?.status === from) {
      await setDossierStatus(tx, dossier, 'ready', ctx.now);
      areas.push('dossiers');
    }
  }
  if (proposal.bankLineId) {
    const freed = await tx
      .update(financeBankLines)
      .set({ status: 'new', proposalId: null, updatedAt: ctx.now })
      .where(
        and(
          eq(financeBankLines.id, proposal.bankLineId),
          eq(financeBankLines.status, from),
          eq(financeBankLines.proposalId, proposal.id),
        ),
      )
      .returning({ id: financeBankLines.id });
    if (freed.length > 0) areas.push('bank');
  }
  return areas;
}

/** After a proposal is posted: its dossier and bank line are booked, and its counterparty learns the owner's choice. */
export async function afterPosting(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  proposal: ProposalRow,
): Promise<void> {
  if (proposal.dossierId) {
    const [dossier] = await tx
      .select({ id: financeDossiers.id, status: financeDossiers.status })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, proposal.dossierId))
      .for('update');
    if (dossier) await setDossierStatus(tx, dossier, 'booked', ctx.now);
  }
  // Approving checked, under lock, that the line waits on this very draft.
  if (proposal.bankLineId) {
    await tx
      .update(financeBankLines)
      .set({ status: 'booked', proposalId: proposal.id, updatedAt: ctx.now })
      .where(
        and(
          eq(financeBankLines.id, proposal.bankLineId),
          eq(financeBankLines.status, 'proposed'),
          eq(financeBankLines.proposalId, proposal.id),
        ),
      );
  }
  await learnDefaults(tx, ctx, proposal);
}

/**
 * The account an invoice of a counterparty was booked on, and its VAT code, become that counterparty's defaults in
 * the administration: the owner's latest approved choice is the best guess for the next invoice. Only a booking of an
 * invoice teaches, told by what it books rather than its label: it books a dossier of the counterparty's (an invoice,
 * credit note or receipt), no bank line, and its main line is on the dossier's own side (revenue for a sale, an expense
 * or asset for a purchase). A line on an account Whombat books by role (VAT, payables, suspense) is never the choice.
 */
async function learnDefaults(tx: Tx, ctx: Pick<ApplyContext, 'now'>, proposal: ProposalRow): Promise<void> {
  if (!proposal.counterpartyId || !proposal.dossierId || proposal.bankLineId) return;
  const [dossier] = await tx
    .select({ kind: financeDossiers.kind, counterpartyId: financeDossiers.counterpartyId })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, proposal.dossierId));
  if (!dossier || dossier.counterpartyId !== proposal.counterpartyId || dossier.kind === 'other') return;
  const sale = dossier.kind === 'sales_invoice' || dossier.kind === 'sales_credit_note';
  const codes = [...new Set(proposal.lines.map((l) => l.accountCode))];
  const chart = await tx
    .select({ code: financeAccounts.code, role: financeAccounts.role, type: financeAccounts.type })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, proposal.adminId), inArray(financeAccounts.code, codes)));
  const accountOf = new Map(chart.map((a) => [a.code, a]));
  const onSide = (code: string) => {
    const account = accountOf.get(code);
    if (!account || account.role !== null) return false;
    return sale ? account.type === 'revenue' : account.type === 'expense' || account.type === 'asset';
  };
  const main = proposal.lines
    .filter((l) => !l.itemRef && onSide(l.accountCode))
    .sort((a, b) => b.debit + b.credit - (a.debit + a.credit))[0];
  if (!main) return;
  const [party] = await tx
    .select()
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, proposal.counterpartyId))
    .for('update');
  if (!party) return;
  const vat: VatCode | null = main.vatCode && main.vatCode !== 'review' ? main.vatCode : null;
  const account = { ...party.defaultAccountCode, [proposal.adminId]: main.accountCode };
  const vatCodes = { ...party.defaultVatCode };
  if (vat) vatCodes[proposal.adminId] = vat;
  if (
    party.defaultAccountCode[proposal.adminId] === main.accountCode &&
    (!vat || party.defaultVatCode[proposal.adminId] === vat)
  )
    return;
  await tx
    .update(financeCounterparties)
    .set({ defaultAccountCode: account, defaultVatCode: vatCodes, updatedAt: ctx.now })
    .where(eq(financeCounterparties.id, party.id));
}

/** After an entry is reversed: the dossier and bank line its proposal booked are open for a new booking. */
export async function afterReversal(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  reversedEntryId: string,
): Promise<('dossiers' | 'bank')[]> {
  const [source] = await tx
    .select({
      id: financeProposals.id,
      dossierId: financeProposals.dossierId,
      bankLineId: financeProposals.bankLineId,
    })
    .from(financeEntries)
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(eq(financeEntries.id, reversedEntryId));
  return source ? freeSources(tx, ctx, source, 'booked') : [];
}

/** Proposals of a burrow, newest first, `cursor` being the last one's `createdAt|id`. */
export async function listProposals(
  db: Reader,
  burrowId: string,
  query: {
    administrationId?: string;
    status?: ProposalRow['status'];
    dossierId?: string;
    bankLineId?: string;
    cursor?: string;
    limit: number;
  },
): Promise<{ proposals: FinanceProposal[]; nextCursor: string | null }> {
  const [at, id] = query.cursor ? query.cursor.split('|') : [];
  const when = at ? new Date(at) : null;
  // A cursor this list never gave can't name a page: refused, rather than failing in the database.
  if (query.cursor && (!when || Number.isNaN(when.getTime()) || !id))
    throw badRequest('That page doesn’t exist.');
  // The time goes in as text: a raw fragment doesn't convert a Date the way a column comparison does.
  const after =
    when && id
      ? sql`(${financeProposals.createdAt}, ${financeProposals.id}) < (${when.toISOString()}::timestamptz, ${id})`
      : undefined;
  const rows = await db
    .select()
    .from(financeProposals)
    .where(
      and(
        eq(financeProposals.burrowId, burrowId),
        query.administrationId ? eq(financeProposals.adminId, query.administrationId) : undefined,
        query.status ? eq(financeProposals.status, query.status) : undefined,
        query.dossierId ? eq(financeProposals.dossierId, query.dossierId) : undefined,
        query.bankLineId ? eq(financeProposals.bankLineId, query.bankLineId) : undefined,
        after,
      ),
    )
    .orderBy(sql`${financeProposals.createdAt} desc, ${financeProposals.id} desc`)
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    proposals: await withProblems(db, page),
    nextCursor: rows.length > query.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  };
}
