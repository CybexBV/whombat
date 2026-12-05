/**
 * One plain choice per supplier (docs/architecture/finance.md, “To do and the overview”). A supplier whose invoices in a
 * business wait on the suspense account because Finance doesn't know what they are for gets one card in To do, with a
 * few plain choices (`@whombat/core/finance` `supplier-choice.ts`) instead of one draft per invoice. The owner's choice
 * is that supplier's account and VAT in that business at once, the same store a booking teaches, and every untouched
 * draft of its purchase invoices and credit notes there is made again from it: those with nothing left to settle are
 * ready for *Book all*. The card stays, showing the choice, until something is booked with it; until then it can be
 * changed. *Let my accountant decide* books on the suspense account on purpose, with the invoice's own VAT.
 */
import {
  type DossierStatus,
  FINANCE_SUPPLIER_CARDS_MAX,
  type FieldCheck,
  type FinanceProposal,
  type FinanceSupplierCard,
  type FinanceSupplierOption,
  type InvoiceFields,
  type InvoiceParty,
  type ProposalLine,
  type QuestionReason,
  type SupplierChoiceKey,
  type SupplierChoiceRecord,
  type VatCode,
} from '@whombat/core';
import { FinanceSupplierChoiceBody } from '@whombat/core/contracts';
import {
  choiceOfAccount,
  commonDutchCode,
  dutchRateCode,
  evidencedCountry,
  fitsSupplierAccount,
  isPlainSupplierChoice,
  placeTodo,
  SUPPLIER_CHOICE_ACCOUNTS,
  SUPPLIER_CHOICE_ORDER,
  supplierAccountOpen,
  supplierChoiceRule,
  supplierChoiceVat,
} from '@whombat/core/finance';
import { and, asc, eq, inArray, isNotNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeCounterparties,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { badRequest, notFound } from '../../lib/errors';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import { addTemplateAccount } from '../receipts/accounts';
import type { AccountRow } from '../views';
import { CHOICE_KINDS } from './dossiers';
import { bookingChart } from './facts';
import { withProblems } from './proposals';
import { beforeBusinessStop, isSuspensePlaceholderDraft, redraftForSupplierChoice } from './vat-redraft';

type Reader = Db | Tx;

/** The most waiting drafts the cards read, oldest first: as many as To do reads of any kind. */
const SCAN = 5_000;

/** One untouched rule-made draft of a supplier's purchase invoice or credit note. */
interface WaitingDraft {
  proposalId: string;
  dossierId: string;
  adminId: string;
  counterpartyId: string;
  entryDate: string;
  lines: ProposalLine[];
  supplier: InvoiceFields['supplier'] | null;
}

/**
 * The drafts a supplier's choice makes again, in scope: Whombat's own, unchanged, of a dossier still proposed and dated
 * on or after its business's first day (those from before it wait in To do to be set aside, not booked). In a business
 * that stopped, only those dated on or before its stop day: routing moves a later or undated one to another business,
 * so a choice here must neither teach this business from it nor draft it again.
 */
async function waitingDrafts(
  db: Reader,
  burrowId: string,
  scope: { adminId?: string | undefined; counterpartyId?: string | undefined },
): Promise<WaitingDraft[]> {
  const rows = await db
    .select({
      proposalId: financeProposals.id,
      dossierId: financeDossiers.id,
      adminId: financeProposals.adminId,
      counterpartyId: financeDossiers.counterpartyId,
      entryDate: financeProposals.entryDate,
      lines: financeProposals.lines,
      supplier: sql<InvoiceFields['supplier'] | null>`${financeDossiers.fields}->'supplier'`,
    })
    .from(financeProposals)
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeProposals.adminId))
    .where(
      and(
        eq(financeProposals.burrowId, burrowId),
        eq(financeProposals.status, 'draft'),
        eq(financeProposals.madeBy, 'rule'),
        sql`coalesce(${financeDossiers.fields}->>'issueDate' >= ${financeAdministrations.startDate}::text, true)`,
        beforeBusinessStop,
        eq(financeProposals.edited, false),
        eq(financeDossiers.status, 'proposed'),
        inArray(financeDossiers.kind, [...CHOICE_KINDS]),
        isNotNull(financeDossiers.counterpartyId),
        ...(scope.adminId ? [eq(financeProposals.adminId, scope.adminId)] : []),
        ...(scope.counterpartyId ? [eq(financeDossiers.counterpartyId, scope.counterpartyId)] : []),
      ),
    )
    .orderBy(asc(financeProposals.entryDate), asc(financeProposals.id))
    .limit(SCAN);
  return rows.map((r) => ({ ...r, counterpartyId: r.counterpartyId as string }));
}

type ChartAccount = Pick<AccountRow, 'code' | 'name' | 'type' | 'role' | 'activeFrom' | 'activeUntil'>;

/**
 * The account of this chart a plain choice books on, open on the days given: the template's code and name, else its
 * name (an imported chart). Null when the chart has none: the choice adds it.
 */
function choiceAccount(
  chart: readonly ChartAccount[],
  choice: Exclude<SupplierChoiceKey, 'other' | 'for_accountant'>,
  days: readonly string[] = [],
): ChartAccount | null {
  const wanted = SUPPLIER_CHOICE_ACCOUNTS[choice];
  const fitting = chart.filter(
    (a) => fitsSupplierAccount(a) && a.type === wanted.type && supplierAccountOpen(a, days),
  );
  return (
    fitting.find((a) => a.code === wanted.code && a.name === wanted.name) ??
    fitting.find((a) => a.name === wanted.name) ??
    null
  );
}

/**
 * The card's choices in this chart: the plain ones, then the suspense account for *Let my accountant decide*. A plain
 * choice names the account the choice would book on, open on every day its drafts book on, as the choice itself finds
 * it; none when the choice would add one.
 */
function cardOptions(chart: readonly ChartAccount[], days: readonly string[]): FinanceSupplierOption[] {
  const out: FinanceSupplierOption[] = [];
  for (const choice of SUPPLIER_CHOICE_ORDER) {
    if (isPlainSupplierChoice(choice)) {
      const found = choiceAccount(chart, choice, days);
      out.push({
        choice,
        accountCode: found?.code ?? null,
        accountName: found?.name ?? SUPPLIER_CHOICE_ACCOUNTS[choice].name,
      });
    } else if (choice === 'for_accountant') {
      const suspense = chart.find((a) => a.role === 'suspense');
      if (suspense) out.push({ choice, accountCode: suspense.code, accountName: suspense.name });
    }
  }
  return out;
}

/**
 * What the owner chose for the same supplier in another business, as a choice here (never applied by itself). An
 * account picked with *Something else…* there is suggested only when this business has it open on every day the card's
 * drafts book on (`days`), as the picker lists it: else the card would preselect an account it can't show.
 */
function suggestionFor(
  adminId: string,
  party: { defaultAccountCode: Record<string, string>; supplierChoice: Record<string, SupplierChoiceRecord> },
  charts: ReadonlyMap<string, readonly ChartAccount[]>,
  days: readonly string[],
): { choice: SupplierChoiceKey; accountCode: string | null } | null {
  const here = charts.get(adminId) ?? [];
  const sameHere = (code: string | null, elsewhere: string) => {
    const there = code ? charts.get(elsewhere)?.find((a) => a.code === code) : undefined;
    if (!there) return null;
    const plain = choiceOfAccount(there);
    if (plain) return { choice: plain, accountCode: null };
    const match = here.find(
      (a) =>
        a.code === there.code &&
        a.name === there.name &&
        fitsSupplierAccount(a) &&
        supplierAccountOpen(a, days),
    );
    return match ? { choice: 'other' as const, accountCode: match.code } : null;
  };
  const others = Object.entries(party.supplierChoice)
    .filter(([id]) => id !== adminId)
    .sort((a, b) => (a[1].at < b[1].at ? 1 : -1));
  for (const [elsewhere, record] of others) {
    if (record.choice !== 'other') return { choice: record.choice, accountCode: null };
    const same = sameHere(record.accountCode, elsewhere);
    if (same) return same;
  }
  for (const [elsewhere, code] of Object.entries(party.defaultAccountCode)) {
    if (elsewhere === adminId) continue;
    const same = sameHere(code, elsewhere);
    if (same) return same;
  }
  return null;
}

/** The supplier cards in scope, and the drafts and their documents a card covers (left out of To do's list). */
export interface SupplierCards {
  cards: FinanceSupplierCard[];
  /** Drafts that wait for the card's first choice. */
  covered: Set<string>;
  /** Their documents, which To do would otherwise show on their own. */
  coveredDossiers: Set<string>;
}

/**
 * The supplier cards in scope and the drafts they cover (left out of To do's list while a card waits for its first
 * choice). A card shows for a supplier in a business while one of its purchase invoices or credit notes waits on the
 * suspense account in Whombat's own draft for the first choice, or after a choice on the card that nothing was booked
 * with since (its drafts are back in To do then, and the card still offers to change the choice). Reads only.
 */
export async function loadSupplierCards(
  db: Reader,
  burrowId: string,
  scope: { adminId?: string | undefined; counterpartyId?: string | undefined } = {},
): Promise<SupplierCards> {
  const drafts = await waitingDrafts(db, burrowId, scope);
  const covered = new Set<string>();
  if (drafts.length === 0) return { cards: [], covered, coveredDossiers: new Set() };
  const groups = new Map<string, WaitingDraft[]>();
  for (const d of drafts) {
    const key = `${d.adminId}|${d.counterpartyId}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const partyIds = [...new Set(drafts.map((d) => d.counterpartyId))];
  const parties = await db
    .select({
      id: financeCounterparties.id,
      name: financeCounterparties.name,
      defaultAccountCode: financeCounterparties.defaultAccountCode,
      supplierChoice: financeCounterparties.supplierChoice,
    })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.burrowId, burrowId), inArray(financeCounterparties.id, partyIds)));
  const partyOf = new Map(parties.map((p) => [p.id, p]));
  // Every business the cards or their suggestions read a chart of.
  const adminIds = new Set(drafts.map((d) => d.adminId));
  for (const p of parties) {
    for (const id of Object.keys(p.defaultAccountCode)) adminIds.add(id);
    for (const id of Object.keys(p.supplierChoice)) adminIds.add(id);
  }
  const accountRows = await db
    .select({
      adminId: financeAccounts.adminId,
      code: financeAccounts.code,
      name: financeAccounts.name,
      type: financeAccounts.type,
      role: financeAccounts.role,
      activeFrom: financeAccounts.activeFrom,
      activeUntil: financeAccounts.activeUntil,
    })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.burrowId, burrowId), inArray(financeAccounts.adminId, [...adminIds])));
  const charts = new Map<string, ChartAccount[]>();
  for (const a of accountRows) charts.set(a.adminId, [...(charts.get(a.adminId) ?? []), a]);
  const bookedAt = await lastBookedAt(db, burrowId, partyIds);

  const cards: FinanceSupplierCard[] = [];
  for (const [key, group] of groups) {
    const [adminId, counterpartyId] = key.split('|') as [string, string];
    const party = partyOf.get(counterpartyId);
    if (!party) continue;
    const chart = charts.get(adminId) ?? [];
    const suspense = new Set(chart.filter((a) => a.role === 'suspense').map((a) => a.code));
    const waiting = group.filter((d) => isSuspensePlaceholderDraft(d.lines, suspense));
    const record = party.supplierChoice[adminId] ?? null;
    const booked = bookedAt.get(key);
    const changeable = record !== null && !(booked && booked.toISOString() > record.at);
    if (waiting.length === 0 && !changeable) continue;
    const chosenAccount =
      record && changeable
        ? record.choice === 'for_accountant'
          ? chart.find((a) => a.role === 'suspense')
          : chart.find((a) => a.code === record.accountCode)
        : undefined;
    const days = [...new Set(group.map((d) => d.entryDate))].sort();
    const suggestion = changeable ? null : suggestionFor(adminId, party, charts, days);
    cards.push({
      administrationId: adminId,
      counterpartyId,
      name: party.name.slice(0, 200),
      documents: group.length,
      firstDay: days[0] as string,
      lastDay: days.at(-1) as string,
      chosen:
        record && changeable
          ? {
              choice: record.choice,
              accountCode: chosenAccount?.code ?? record.accountCode,
              accountName: chosenAccount?.name ?? null,
            }
          : null,
      suggested: suggestion?.choice ?? null,
      suggestedAccountCode: suggestion?.accountCode ?? null,
      options: cardOptions(chart, days),
    });
    if (!changeable) for (const d of waiting) covered.add(d.proposalId);
  }
  cards.sort((a, b) => b.documents - a.documents || a.name.localeCompare(b.name) || order(a, b));
  const shown = cards.slice(0, FINANCE_SUPPLIER_CARDS_MAX);
  if (shown.length < cards.length) {
    // A draft is left out of the list only while its card is shown.
    const kept = new Set(shown.map((c) => `${c.administrationId}|${c.counterpartyId}`));
    for (const d of drafts) if (!kept.has(`${d.adminId}|${d.counterpartyId}`)) covered.delete(d.proposalId);
  }
  const coveredDossiers = new Set(drafts.filter((d) => covered.has(d.proposalId)).map((d) => d.dossierId));
  return { cards: shown, covered, coveredDossiers };
}

const order = (a: FinanceSupplierCard, b: FinanceSupplierCard) =>
  `${a.administrationId}|${a.counterpartyId}` < `${b.administrationId}|${b.counterpartyId}` ? -1 : 1;

/** When something of each supplier's purchase invoices and credit notes was last booked, by business and supplier. */
async function lastBookedAt(
  db: Reader,
  burrowId: string,
  partyIds: readonly string[],
): Promise<Map<string, Date>> {
  if (partyIds.length === 0) return new Map();
  const rows = await db
    .select({
      adminId: financeProposals.adminId,
      counterpartyId: financeDossiers.counterpartyId,
      at: max(financeProposals.approvedAt),
    })
    .from(financeProposals)
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .where(
      and(
        eq(financeProposals.burrowId, burrowId),
        inArray(financeProposals.status, ['approved', 'posted']),
        inArray(financeDossiers.kind, [...CHOICE_KINDS]),
        inArray(financeDossiers.counterpartyId, [...partyIds]),
      ),
    )
    .groupBy(financeProposals.adminId, financeDossiers.counterpartyId);
  const out = new Map<string, Date>();
  for (const r of rows) if (r.at && r.counterpartyId) out.set(`${r.adminId}|${r.counterpartyId}`, r.at);
  return out;
}

/** A party the document says nothing of. */
const NOBODY: InvoiceParty = {
  name: null,
  vatId: null,
  registrationId: null,
  address: null,
  iban: null,
  email: null,
};

/** Where a supplier is from, as most of its waiting invoices (and what is saved of it) say. */
function supplierCountry(
  drafts: readonly WaitingDraft[],
  saved: { vatId: string | null; country: string | null },
): string | null {
  const counts = new Map<string, number>();
  for (const d of drafts) {
    const country = evidencedCountry(d.supplier ?? NOBODY, saved);
    if (country) counts.set(country, (counts.get(country) ?? 0) + 1);
  }
  if (counts.size === 0) return evidencedCountry(NOBODY, saved);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
}

/** The Dutch code most of the supplier's waiting invoices name by the rate on their cost lines. */
function statedCode(drafts: readonly WaitingDraft[], mainCodes: ReadonlySet<string>): VatCode | null {
  return commonDutchCode(
    drafts.flatMap((d) =>
      d.lines
        .filter((l) => l.vatBase !== null && mainCodes.has(l.accountCode))
        .map((l) => dutchRateCode(l.vatRate)),
    ),
  );
}

/**
 * How many of the drafts a choice made To do puts in *Ready*, placed as To do places them: nothing left to settle, no
 * reason to look and nothing approval would refuse (a day of arrival still asked or looked up), on a document whose
 * fields check out and that no open question asks about.
 */
async function readyInTodo(
  db: Reader,
  burrowId: string,
  drafts: readonly FinanceProposal[],
): Promise<number> {
  const dossierIds = [...new Set(drafts.flatMap((d) => (d.dossierId ? [d.dossierId] : [])))];
  if (dossierIds.length === 0) return 0;
  const [dossiers, questions] = await Promise.all([
    db
      .select({
        id: financeDossiers.id,
        adminId: financeDossiers.adminId,
        status: financeDossiers.status,
        issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
        createdAt: financeDossiers.createdAt,
        checks: financeDossiers.checks,
        problem: financeDossiers.problem,
        setAsideAt: financeDossiers.setAsideAt,
      })
      .from(financeDossiers)
      .where(and(eq(financeDossiers.burrowId, burrowId), inArray(financeDossiers.id, dossierIds))),
    db
      .select({
        id: financeQuestions.id,
        reason: financeQuestions.reason,
        adminId: financeQuestions.adminId,
        dossierId: financeQuestions.dossierId,
        createdAt: financeQuestions.createdAt,
      })
      .from(financeQuestions)
      .where(
        and(
          eq(financeQuestions.burrowId, burrowId),
          eq(financeQuestions.status, 'open'),
          inArray(financeQuestions.dossierId, dossierIds),
        ),
      ),
  ]);
  const { items } = placeTodo({
    questions: questions.map((q) => ({
      id: q.id,
      reason: q.reason as QuestionReason,
      administrationId: q.adminId,
      dossierId: q.dossierId,
      createdAt: q.createdAt.toISOString(),
    })),
    dossiers: dossiers.map((d) => ({
      id: d.id,
      administrationId: d.adminId,
      status: d.status as DossierStatus,
      issueDate: d.issueDate,
      createdAt: d.createdAt.toISOString(),
      checksOk: (d.checks as FieldCheck[]).every((c) => c.ok),
      problem: d.problem !== null,
      setAside: d.setAsideAt !== null,
    })),
    drafts,
    bankLines: [],
    differences: [],
  });
  return items.filter((i) => i.kind === 'draft' && i.group === 'ready').length;
}

export const financeSupplierChoice = financeCommand({
  name: 'finance_supplier_choice',
  schema: z.object({ counterpartyId: z.string().min(1).max(64), body: FinanceSupplierChoiceBody }),
  async apply(tx, ctx, { counterpartyId, body }, { ownerId }) {
    const adminId = body.administrationId;
    const [admin] = await tx
      .select({ id: financeAdministrations.id })
      .from(financeAdministrations)
      .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, ctx.burrow.id)));
    if (!admin) throw notFound('Business');
    const [party] = await tx
      .select()
      .from(financeCounterparties)
      .where(
        and(eq(financeCounterparties.id, counterpartyId), eq(financeCounterparties.burrowId, ctx.burrow.id)),
      )
      .for('update');
    if (!party) throw notFound('Supplier');
    const before = await loadSupplierCards(tx, ctx.burrow.id, { adminId, counterpartyId });
    const card = before.cards[0];
    // The card as it was shown: still there, with the same choice made on the same account (or none).
    const shown = card?.chosen ?? null;
    const expected = body.expected;
    const same =
      shown === null || expected === null
        ? shown === expected
        : shown.choice === expected.choice && shown.accountCode === expected.accountCode;
    if (!card || !same) throw financeError('stale', 'What this card showed has changed since. Look again.');

    const chart = await bookingChart(tx, ctx.burrow.id, adminId);
    const drafts = await waitingDrafts(tx, ctx.burrow.id, { adminId, counterpartyId });
    const days = [...new Set(drafts.map((d) => d.entryDate))];
    let account: Pick<AccountRow, 'code' | 'name' | 'type' | 'role'> | null;
    let added = false;
    if (body.choice === 'for_accountant') {
      account = chart.role('suspense');
      if (!account) throw financeError('not_ready', 'This business has no suspense account to book on.');
    } else if (body.choice === 'other') {
      const picked = chart.byCode.get(body.accountCode as string);
      if (!picked || !fitsSupplierAccount(picked) || !supplierAccountOpen(picked, days))
        throw badRequest('That account can’t take this supplier’s invoices.');
      account = picked;
    } else {
      account = choiceAccount(chart.accounts, body.choice, days);
      if (!account) {
        const wanted = SUPPLIER_CHOICE_ACCOUNTS[body.choice];
        account = await addTemplateAccount(
          tx,
          ctx,
          chart,
          { code: wanted.code, name: wanted.name, type: wanted.type, role: null },
          ownerId,
        );
        added = true;
      }
    }

    const mainCodes = new Set(
      chart.accounts.filter((a) => a.role === 'suspense' || fitsSupplierAccount(a)).map((a) => a.code),
    );
    const vat = supplierChoiceVat({
      rule: supplierChoiceRule(body.choice, account),
      country: supplierCountry(drafts, party),
      statedCode: statedCode(drafts, mainCodes),
    });
    const prev = party.supplierChoice[adminId] ?? null;
    const accounts = { ...party.defaultAccountCode };
    const vats = { ...party.defaultVatCode };
    const rates = { ...party.defaultVatRate };
    if (body.choice === 'for_accountant') {
      // Suspense is never a learned account: what an earlier choice on the card taught goes, the rest stays.
      if (prev?.accountCode && accounts[adminId] === prev.accountCode) delete accounts[adminId];
      if (prev?.vatCode && vats[adminId] === prev.vatCode) delete vats[adminId];
      if (prev?.reverseChargeRate && rates[adminId] === prev.reverseChargeRate) delete rates[adminId];
    } else {
      accounts[adminId] = account.code;
      if (vat.vatCode) vats[adminId] = vat.vatCode;
      else delete vats[adminId];
      if (vat.reverseChargeRate) rates[adminId] = vat.reverseChargeRate;
      else delete rates[adminId];
    }
    const record: SupplierChoiceRecord = {
      choice: body.choice,
      accountCode: body.choice === 'for_accountant' ? null : account.code,
      vatCode: vat.vatCode,
      reverseChargeRate: vat.reverseChargeRate,
      at: ctx.now.toISOString(),
    };
    await tx
      .update(financeCounterparties)
      .set({
        defaultAccountCode: accounts,
        defaultVatCode: vats,
        defaultVatRate: rates,
        supplierChoice: { ...party.supplierChoice, [adminId]: record },
        updatedAt: ctx.now,
      })
      .where(eq(financeCounterparties.id, party.id));

    const { made } = await redraftForSupplierChoice(tx, ctx, ownerId, adminId, counterpartyId);
    const ready = await readyInTodo(tx, ctx.burrow.id, await withProblems(tx, made));
    // Ids, the choice and counts only: the supplier's name and the amounts stay off the signed trail.
    await ctx.emit({
      type: 'finance.supplier_chosen',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: adminId,
        counterpartyId,
        choice: body.choice,
        redrafted: made.length,
        ready,
        ...(added ? { accountAdded: true } : {}),
      },
    });
    publishFinanceChanged(ctx, ownerId, adminId, ['proposals', 'dossiers']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    const after = await loadSupplierCards(tx, ctx.burrow.id, { adminId, counterpartyId });
    return { redrafted: made.length, ready, card: after.cards[0] ?? null };
  },
});
