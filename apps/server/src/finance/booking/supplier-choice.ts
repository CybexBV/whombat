/**
 * One plain choice per supplier (docs/architecture/finance.md, “To do and the overview”). A supplier whose invoices in a
 * business wait on the suspense account because Finance doesn't know what they are for gets one card in To do, with a
 * few plain choices (`@whombat/core/finance` `supplier-choice.ts`) instead of one draft per invoice. The owner's choice
 * is that supplier's account and VAT in that business at once, the same store a booking teaches, and every untouched
 * draft of its purchase invoices and credit notes there is made again from it: those with nothing left to settle are
 * ready for *Book all*. The card stays, showing the choice, until something is booked with it; until then it can be
 * changed. *Let my accountant decide* books on the suspense account on purpose, with the invoice's own VAT; *Private*
 * takes the invoices out of the business. Each card carries Whombat's first guess (`suggestSupplierChoice`: the owner's
 * choice in another business, the list of well-known suppliers, the words on the invoices), never applied by itself;
 * the owner may use many at once (`finance_supplier_choices`), each checked as one card's choice is, never *Private*: it
 * also leaves the supplier's later mail alone, which only its own card says before the press.
 */
import {
  type DossierStatus,
  FINANCE_SUPPLIER_CARD_DOCUMENTS_MAX,
  FINANCE_SUPPLIER_CARDS_MAX,
  type FieldCheck,
  type FinanceProposal,
  type FinanceSupplierCard,
  type FinanceSupplierChoiceRefusal,
  type FinanceSupplierChoicesDone,
  type FinanceSupplierOption,
  type FormKind,
  type InvoiceFields,
  type InvoiceParty,
  type JsonObject,
  type ProposalLine,
  type QuestionReason,
  SUPPLIER_CHOICE_KEYS_BEFORE_MORE,
  type SupplierChoiceKey,
  type SupplierChoiceRecord,
  type VatCode,
} from '@whombat/core';
import { FinanceSupplierChoiceBody, FinanceSupplierChoicesBody } from '@whombat/core/contracts';
import {
  choiceOfAccount,
  commonDutchCode,
  dutchRateCode,
  evidencedCountry,
  fitsSupplierAccount,
  isPlainSupplierChoice,
  type PlainSupplierChoice,
  placeTodo,
  recordedChoice,
  SUPPLIER_CHOICE_ACCOUNTS,
  SUPPLIER_CHOICE_ORDER,
  storedSupplierChoice,
  suggestSupplierChoice,
  supplierAccountOpen,
  supplierChoiceRule,
  supplierChoiceTemplateAccount,
  supplierChoiceVat,
} from '@whombat/core/finance';
import { FINANCE_DOCUMENT_GUESSES_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray, isNotNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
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
import { ApiError, badRequest, notFound } from '../../lib/errors';
import { lockDossier, markPrivate, putAsidePrivate } from '../documents/commands';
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
  /** Its document's version: one read again or changed since the card was shown has another. */
  dossierVersion: number;
  adminId: string;
  counterpartyId: string;
  entryDate: string;
  lines: ProposalLine[];
  supplier: InvoiceFields['supplier'] | null;
  /** The descriptions of its invoice's lines, as read: what the words on its invoices suggest. */
  texts: string[] | null;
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
      dossierVersion: financeDossiers.version,
      adminId: financeProposals.adminId,
      counterpartyId: financeDossiers.counterpartyId,
      entryDate: financeProposals.entryDate,
      lines: financeProposals.lines,
      supplier: sql<InvoiceFields['supplier'] | null>`${financeDossiers.fields}->'supplier'`,
      texts: sql<
        string[] | null
      >`jsonb_path_query_array(coalesce(${financeDossiers.fields}->'lines', '[]'::jsonb), '$[0 to 19].description')`,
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
  choice: PlainSupplierChoice,
  days: readonly string[] = [],
): ChartAccount | null {
  const wanted = SUPPLIER_CHOICE_ACCOUNTS[choice];
  const fitting = chart.filter(
    (a) => fitsSupplierAccount(a) && a.type === wanted.type && supplierAccountOpen(a, days),
  );
  return (
    // The bank's costs are wherever the chart keeps them: the account with that role, whatever its name.
    (choice === 'bank_costs' ? fitting.find((a) => a.role === 'bank_costs') : undefined) ??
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
    } else if (choice === 'private') {
      out.push({ choice, accountCode: null, accountName: '' });
    }
  }
  return out;
}

/**
 * What the owner chose for the same supplier in another business, as a choice here (never applied by itself). An
 * account picked with *Something else…* there is suggested only when this business has it open on every day the card's
 * drafts book on (`days`), as the picker lists it: else the card would preselect an account it can't show.
 */
function elsewhereChoice(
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
    const choice = recordedChoice(record);
    if (choice !== 'other') return { choice, accountCode: null };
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
      vatId: financeCounterparties.vatId,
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
    // Whombat's first guess: the owner's choice in another business, else its list, else the invoices' words.
    const suggestion = changeable
      ? null
      : suggestSupplierChoice({
          elsewhere: elsewhereChoice(adminId, party, charts, days),
          supplier: {
            names: [party.name, ...group.map((d) => d.supplier?.name)],
            vatIds: [party.vatId, ...group.map((d) => d.supplier?.vatId)],
            emails: group.map((d) => d.supplier?.email),
          },
          lines: group.flatMap((d) => (Array.isArray(d.texts) ? d.texts : [])),
        });
    cards.push({
      administrationId: adminId,
      counterpartyId,
      name: party.name.slice(0, 200),
      documents: group.length,
      dossiers: [...new Map(group.map((d) => [d.dossierId, d.dossierVersion]))]
        .slice(0, FINANCE_SUPPLIER_CARD_DOCUMENTS_MAX)
        .map(([id, version]) => ({ id, version })),
      firstDay: days[0] as string,
      lastDay: days.at(-1) as string,
      chosen:
        record && changeable
          ? {
              choice: recordedChoice(record),
              accountCode: chosenAccount?.code ?? record.accountCode,
              accountName: chosenAccount?.name ?? null,
            }
          : null,
      suggested: suggestion?.choice ?? null,
      suggestedAccountCode: suggestion?.accountCode ?? null,
      ...(suggestion ? { suggestedFrom: suggestion.from } : {}),
      ...(suggestion?.word ? { suggestedWord: suggestion.word } : {}),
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

/** What one choice did: drafts made again, those ready, invoices taken out as private, and the card now. */
export interface SupplierChoiceDone {
  redrafted: number;
  ready: number;
  /** With *Private*: the invoices taken out of the business. */
  privateCount: number;
  card: FinanceSupplierCard | null;
}

/**
 * Whether the card as shown (`expected`, null while it waited) is the card now: the same choice on the same account. An
 * app below session minor 108 was shown a newer choice as *Something else…* on its account, which is the same.
 */
function sameAsShown(
  shown: FinanceSupplierCard['chosen'],
  expected: FinanceSupplierChoiceBody['expected'],
): boolean {
  if (shown === null || expected === null) return shown === expected;
  if (shown.accountCode !== expected.accountCode) return false;
  return (
    shown.choice === expected.choice ||
    (expected.choice === 'other' && !SUPPLIER_CHOICE_KEYS_BEFORE_MORE.has(shown.choice))
  );
}

/**
 * The owner's choice on one supplier's card, as one card's command and each of *Use all suggestions* make it. Every check
 * runs before anything is written, so a refusal leaves the books as they were and a batch goes on with the next card.
 */
export async function chooseForSupplier(
  tx: Tx,
  ctx: ApplyContext,
  ownerId: string,
  counterpartyId: string,
  body: FinanceSupplierChoiceBody,
): Promise<SupplierChoiceDone> {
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
  if (!card || !sameAsShown(card.chosen, body.expected))
    throw financeError('stale', 'What this card showed has changed since. Look again.');

  const chart = await bookingChart(tx, ctx.burrow.id, adminId);
  const drafts = await waitingDrafts(tx, ctx.burrow.id, { adminId, counterpartyId });
  if (body.choice === 'private')
    return choosePrivate(tx, ctx, ownerId, party, adminId, drafts, body.dossiers ?? []);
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
      // The account the template of this business's legal form has for it, added the way the template adds accounts.
      const wanted = supplierChoiceTemplateAccount(
        body.choice,
        (chart.administration.formKind as FormKind | null) ?? null,
      );
      account = await addTemplateAccount(
        tx,
        ctx,
        chart,
        {
          code: wanted.code,
          name: wanted.name,
          type: wanted.type === 'asset' ? 'asset' : 'expense',
          role: wanted.role === 'bank_costs' ? 'bank_costs' : null,
        },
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
  const taught = forgetChoice(party, adminId, prev);
  const { accounts, vats, rates } = taught;
  if (body.choice !== 'for_accountant') {
    // Suspense is never a learned account: *Let my accountant decide* keeps only what the earlier choice didn't teach.
    accounts[adminId] = account.code;
    if (vat.vatCode) vats[adminId] = vat.vatCode;
    else delete vats[adminId];
    if (vat.reverseChargeRate) rates[adminId] = vat.reverseChargeRate;
    else delete rates[adminId];
  }
  const record: SupplierChoiceRecord = {
    ...storedSupplierChoice(body.choice),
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
  await chosenEvent(ctx, adminId, counterpartyId, body.choice, made.length, ready, added);
  publishFinanceChanged(ctx, ownerId, adminId, ['proposals', 'dossiers']);
  publishHomeChanged(ctx, [ownerId], ['needsYou']);
  const after = await loadSupplierCards(tx, ctx.burrow.id, { adminId, counterpartyId });
  return { redrafted: made.length, ready, privateCount: 0, card: after.cards[0] ?? null };
}

type PartyRow = typeof financeCounterparties.$inferSelect;

/** The supplier's learned account, VAT and rate in a business without what an earlier choice on its card taught. */
function forgetChoice(party: PartyRow, adminId: string, prev: SupplierChoiceRecord | null) {
  const accounts = { ...party.defaultAccountCode };
  const vats = { ...party.defaultVatCode };
  const rates = { ...party.defaultVatRate };
  if (prev?.accountCode && accounts[adminId] === prev.accountCode) delete accounts[adminId];
  if (prev?.vatCode && vats[adminId] === prev.vatCode) delete vats[adminId];
  if (prev?.reverseChargeRate && rates[adminId] === prev.reverseChargeRate) delete rates[adminId];
  return { accounts, vats, rates };
}

/** The choice's signed event: ids, the choice and counts only; the supplier's name and the amounts stay off the trail. */
async function chosenEvent(
  ctx: ApplyContext,
  adminId: string,
  counterpartyId: string,
  choice: SupplierChoiceKey,
  redrafted: number,
  ready: number,
  added: boolean,
  privateCount = 0,
) {
  await ctx.emit({
    type: 'finance.supplier_chosen',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: adminId,
      counterpartyId,
      choice,
      redrafted,
      ready,
      ...(added ? { accountAdded: true } : {}),
      ...(privateCount > 0 ? { private: privateCount } : {}),
    },
  });
}

/**
 * *Private* for a supplier's card: the invoices the card listed (`listed`, each at the version it showed) aren't the
 * business's. Each is taken out of it as *Private* on the document's page takes one (Whombat's own untouched draft goes
 * with it), what an earlier choice on the card taught goes, and the supplier is marked as one whose next mail that names
 * none of the businesses is left alone. Only the listed ones as shown: one that arrived after the card was shown stays in
 * To do, on the card again. A listed one that no longer waits on the card, or was read again or changed since (another
 * version, also when it stays on the card), refuses the whole choice, and every document is checked under its lock
 * before any is changed.
 */
async function choosePrivate(
  tx: Tx,
  ctx: ApplyContext,
  ownerId: string,
  party: PartyRow,
  adminId: string,
  drafts: readonly WaitingDraft[],
  listed: readonly { id: string; version: number }[],
): Promise<SupplierChoiceDone> {
  const waiting = new Map(drafts.map((d) => [d.dossierId, d.dossierVersion]));
  if (listed.length === 0 || listed.some((d) => waiting.get(d.id) !== d.version))
    throw financeError('stale', 'What this card showed has changed since. Look again.');
  const shown = new Map(listed.map((d) => [d.id, d.version]));
  const dossierIds = listed.map((d) => d.id);
  const rows = [];
  for (const id of dossierIds) rows.push(await lockDossier(tx, ctx, id));
  // Only what a card covers: still proposed, in this business, with nothing but Whombat's own draft on it.
  const others = dossierIds.length
    ? await tx
        .select({ dossierId: financeProposals.dossierId })
        .from(financeProposals)
        .where(
          and(
            inArray(financeProposals.dossierId, dossierIds),
            inArray(financeProposals.status, ['draft', 'approved']),
            sql`not (${financeProposals.status} = 'draft' and ${financeProposals.madeBy} = 'rule')`,
          ),
        )
        .limit(1)
    : [];
  if (
    rows.some((r) => r.adminId !== adminId || r.status !== 'proposed' || r.version !== shown.get(r.id)) ||
    others.length > 0
  )
    throw financeError('stale', 'What this card showed has changed since. Look again.');
  for (const row of rows) await putAsidePrivate(tx, ctx, row, ownerId, { markSupplier: false });
  const prev = party.supplierChoice[adminId] ?? null;
  const { accounts, vats, rates } = forgetChoice(party, adminId, prev);
  const { [adminId]: _gone, ...choices } = party.supplierChoice;
  await tx
    .update(financeCounterparties)
    .set({
      defaultAccountCode: accounts,
      defaultVatCode: vats,
      defaultVatRate: rates,
      supplierChoice: choices,
      updatedAt: ctx.now,
    })
    .where(eq(financeCounterparties.id, party.id));
  if (rows.length > 0) await markPrivate(tx, ctx, [party.id], true);
  await chosenEvent(ctx, adminId, party.id, 'private', 0, 0, false, rows.length);
  publishFinanceChanged(ctx, ownerId, adminId, ['proposals', 'dossiers']);
  publishHomeChanged(ctx, [ownerId], ['needsYou']);
  // What came after the card was shown waits on it again, for a choice of its own.
  const after = await loadSupplierCards(tx, ctx.burrow.id, { adminId, counterpartyId: party.id });
  return { redrafted: 0, ready: 0, privateCount: rows.length, card: after.cards[0] ?? null };
}

export const financeSupplierChoice = financeCommand({
  name: 'finance_supplier_choice',
  schema: z.object({ counterpartyId: z.string().min(1).max(64), body: FinanceSupplierChoiceBody }),
  async apply(tx, ctx, { counterpartyId, body }, { ownerId }) {
    return chooseForSupplier(tx, ctx, ownerId, counterpartyId, body);
  },
});

/** A refusal as the batch names it: its code (or the reason it carries) and the card it belongs to. */
function refusalOf(
  card: { administrationId: string; counterpartyId: string },
  error: ApiError,
): FinanceSupplierChoiceRefusal {
  const details = (error.extra.details ?? {}) as JsonObject;
  const code = typeof details.code === 'string' ? details.code : error.code;
  const reason = typeof details.reason === 'string' ? details.reason : null;
  return {
    administrationId: card.administrationId,
    counterpartyId: card.counterpartyId,
    code: code.slice(0, 60),
    reason: reason?.slice(0, 80) ?? null,
  };
}

/**
 * *Use all suggestions*: the choices the owner left ticked, each made as its own card's command makes it, against the
 * card as it was shown; a card that refuses is named with its refusal and left as it is, and the rest go on. Its body
 * never carries *Private* (`FinanceSupplierChoicesBody`).
 */
export const financeSupplierChoices = financeCommand({
  name: 'finance_supplier_choices',
  schema: FinanceSupplierChoicesBody,
  // Only the owner's own press: the assistant has no form of it.
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceSupplierChoicesDone> {
    let done = 0;
    let redrafted = 0;
    let ready = 0;
    let privateCount = 0;
    const refused: FinanceSupplierChoiceRefusal[] = [];
    for (const { counterpartyId, ...body } of input.choices) {
      try {
        const out = await chooseForSupplier(tx, ctx, ownerId, counterpartyId, body);
        done++;
        redrafted += out.redrafted;
        ready += out.ready;
        privateCount += out.privateCount;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        refused.push(refusalOf({ administrationId: body.administrationId, counterpartyId }, error));
      }
    }
    return { done, redrafted, ready, private: privateCount, refused };
  },
});

/**
 * A supplier card as a session at `minor` reads it. Below `FINANCE_DOCUMENT_GUESSES_MINOR` an app knows only the first
 * choices: a newer choice made is sent as *Something else…* on its account, a newer option is left out, and so is a
 * suggestion that isn't the owner's own choice elsewhere (its words say it is), or that it has no account for.
 */
export function supplierCardForMinor(
  card: FinanceSupplierCard,
  minor: number | undefined,
): FinanceSupplierCard {
  if (minor === undefined || minor >= FINANCE_DOCUMENT_GUESSES_MINOR) return card;
  const { suggestedFrom, suggestedWord: _word, dossiers: _documents, ...rest } = card;
  const known = (c: SupplierChoiceKey) => SUPPLIER_CHOICE_KEYS_BEFORE_MORE.has(c);
  const chosen =
    rest.chosen && !known(rest.chosen.choice)
      ? rest.chosen.choice === 'private'
        ? null
        : { ...rest.chosen, choice: 'other' as const }
      : rest.chosen;
  let suggested = suggestedFrom === 'other_business' ? rest.suggested : null;
  let suggestedAccountCode = suggested ? rest.suggestedAccountCode : null;
  if (suggested && !known(suggested)) {
    const option = rest.options.find((o) => o.choice === suggested);
    suggestedAccountCode = option?.accountCode ?? null;
    suggested = suggestedAccountCode ? 'other' : null;
  }
  return {
    ...rest,
    chosen,
    suggested,
    suggestedAccountCode,
    options: rest.options.filter((o) => known(o.choice)),
  };
}
