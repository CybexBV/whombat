/**
 * One card for many of To do's answers (`finance_propose_answers`, docs/architecture/finance.md, “The assistant”): the
 * assistant puts answers the owner gave it in Chat on one card. The box checks each against what waits now and turns it
 * into what the owner's own tap sends (the draft it replaces, the version it saw, the open amount); the card lists them
 * grouped by answer and business with counts and amounts, naming the business when it covers several, each item once
 * in its group's line, also each document an answer for several changes. A card carries only what its lines show in
 * full, every app's approval showing them: past that the assistant is told how many fit, and puts the rest on a next
 * card. Only the owner's yes uses them: each then runs the command the owner's own tap runs, with its own checks
 * under the write lock, in a savepoint of its own, so one that changed since is left as it is and named, and the rest
 * go on. Remembering an answer for new payments and booking stay the owner's own in Finance.
 */
import {
  FINANCE_SUPPLIER_CARD_DOCUMENTS_MAX,
  FinanceAdministrationId,
  FinanceAnswerGroupBody,
  type FinanceAnswersDone,
  FinanceBankAnswerBody,
  FinanceBankLineId,
  FinanceCounterpartyId,
  FinanceDossierId,
  FinanceItemAnswerBody,
  type FinanceProposeAnswersInput,
  type FinanceProposedAnswer,
  type FinanceProposedPaymentAnswer,
  FinanceSetupKey,
  FinanceSupplierChoiceBody,
  type JsonObject,
  type JsonValue,
  type PayrollPart,
  type SupplierChoiceKey,
} from '@whombat/core';
import {
  type AnswerLine,
  FINANCE_ANSWERS_MAX,
  groupAnswerLines,
  readCardPayment,
  repeatedSubjects,
  suspenseAnswerFor,
} from '@whombat/core/finance';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { and, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { answerAfterApproval, grantedResult } from '../../approvals/result';
import { approvalThread } from '../../approvals/wake';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  approvals,
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeQuestions,
  financeSetupDismissals,
} from '../../db/schema/index';
import { type ServerMessageKey, tpServer, tServer } from '../../i18n/catalog';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { readBankLineAnswers } from '../booking/answers-read';
import { pairedFirst, pairFirstError } from '../booking/payment-groups';
import { financeSupplierChoice, loadSupplierCards } from '../booking/supplier-choice';
import { financeBankAnswer } from '../commands/booking';
import { financeSetupDismiss } from '../commands/setup';
import { dayIn } from '../dates';
import { loadBusinessDeadlines } from '../deadlines';
import { financeRouteDossier } from '../documents/commands';
import { toFinanceDossierSummary } from '../documents/views';
import { businessGroupsOf, financeAnswerGroup, toBusinessGroups } from '../documents/which-business';
import {
  cardLines,
  type FinanceAsk,
  type FinanceAskContext,
  type FinanceCard,
  financeCommand,
  financeError,
  financeOwnerLocale,
  financeOwnWork,
} from '../module';
import { loadItemAsks } from '../receipts/asks';
import { financeItemAnswer } from '../receipts/items';
import { financeTodo } from '../todo';
import { nextReturns, setupList } from '../todo-top';
import { cardDay, cardMoney, shortName } from './cards';

/* What the card carries ------------------------------------------------------------------------------------------- */

/**
 * What the card shows of an item, read by the box when the assistant proposed it, never the assistant's own words: who,
 * which day, how much. A payment's are the bank's and never change; a document's are checked again by its version.
 */
const Shown = z.object({
  party: z.string().max(200).nullable(),
  date: z.string().max(10).nullable(),
  amount: z.number().int().nullable(),
  currency: z.string().max(3).nullable(),
});
type Shown = z.infer<typeof Shown>;

const NOTHING_SHOWN: Shown = { party: null, date: null, amount: null, currency: null };

/**
 * What the card shows of each document an answer for several takes (a supplier's *Private*, a group's business), in the
 * order of its documents: the yes changes each of them, so the card names each.
 */
const ShownDocuments = z.array(Shown).max(FINANCE_SUPPLIER_CARD_DOCUMENTS_MAX);

/** One answer as the owner's own command takes it, with what the card shows of its item. */
const ReadyAnswer = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('payment'),
    bankLineId: FinanceBankLineId,
    administrationId: FinanceAdministrationId,
    direction: z.enum(['in', 'out']),
    body: FinanceBankAnswerBody,
    shown: Shown,
  }),
  z.object({
    kind: z.literal('supplier'),
    counterpartyId: FinanceCounterpartyId,
    body: FinanceSupplierChoiceBody,
    shown: Shown,
    /** With *Private*: each of `body.dossiers`. */
    documents: ShownDocuments.optional(),
  }),
  z.object({
    kind: z.literal('business'),
    dossierId: FinanceDossierId,
    expectedVersion: z.number().int().min(1),
    administrationId: FinanceAdministrationId,
    shown: Shown,
  }),
  z.object({
    kind: z.literal('business_group'),
    body: FinanceAnswerGroupBody,
    shown: Shown,
    /** Each of `body.dossiers`. */
    documents: ShownDocuments.optional(),
  }),
  z.object({ kind: z.literal('receipt'), body: FinanceItemAnswerBody, shown: Shown }),
  z.object({
    kind: z.literal('setup_later'),
    administrationId: FinanceAdministrationId,
    key: FinanceSetupKey,
    shown: Shown,
  }),
]);
type ReadyAnswer = z.infer<typeof ReadyAnswer>;

export const FinanceAnswerBatch = z.object({
  answers: z.array(ReadyAnswer).min(1).max(FINANCE_ANSWERS_MAX),
});
export type FinanceAnswerBatch = z.infer<typeof FinanceAnswerBatch>;

/* Checking what the assistant proposed ------------------------------------------------------------------------------ */

/** An answer that can't go on the card: its place in the call, why, in a few words the assistant reads. */
export interface AnswerProblem {
  at: number;
  code: string;
  reason: string;
}

const PROBLEM = {
  twice: 'This item is on the card twice: give it one answer.',
  gone: 'This doesn’t wait in To do any more.',
  not_offered: 'To do doesn’t offer this answer for it.',
  not_available: 'This answer can’t be used for it now: the owner can see why in Finance.',
  payroll_no_run:
    'No payroll runs in Whombat for this business, so its accountant books salaries and payroll tax: answer for_accountant (decide_later when the owner keeps the books).',
  payroll_run_first:
    'No payroll run in Finance covers this payment yet: the owner books that month’s payroll run in Finance first.',
  payroll_more_than_run:
    'This payment is more than that month’s payroll run left to pay: the owner books that month’s payroll run in Finance first.',
  period_not_offered: 'To do doesn’t offer that period for it.',
  category_needed: 'Name the category: there is no usual one for this.',
  category_not_offered: 'That category can’t take this.',
  category_only_with_other: 'A category goes only with the choice other.',
  no_business: 'That business isn’t in Finance.',
  paid_by_line: 'A bank payment may be this one: the owner pairs it in Finance.',
  document_fits:
    'A document, an open invoice or a receipt may be paired with this payment: the owner pairs it in Finance.',
  own_money_blocked: 'Paid with own money can’t be used for this business yet.',
} as const;

const problem = (at: number, code: keyof typeof PROBLEM): AnswerProblem => ({
  at,
  code,
  reason: PROBLEM[code],
});

function problemOf(at: number, error: unknown): AnswerProblem {
  if (!(error instanceof ApiError)) throw error;
  const details = (error.extra.details ?? {}) as JsonObject;
  const code = typeof details.code === 'string' ? details.code : error.code;
  return { at, code: code.slice(0, 60), reason: error.message.slice(0, 200) };
}

/**
 * The payments among `bankLineIds` that something may be paired with now (`pairedFirst`), read once per business for
 * the whole card: before any card, and again at the yes under the write lock.
 */
async function pairedPayments(
  db: Db | Tx,
  burrowId: string,
  today: string,
  bankLineIds: readonly string[],
): Promise<Set<string>> {
  if (bankLineIds.length === 0) return new Set();
  const rows = await db
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.burrowId, burrowId), inArray(financeBankLines.id, [...bankLineIds])));
  const out = new Set<string>();
  for (const adminId of new Set(rows.map((r) => r.adminId))) {
    const of = rows.filter((r) => r.adminId === adminId);
    for (const id of await pairedFirst(db, burrowId, adminId, of, today)) out.add(id);
  }
  return out;
}

const paymentIds = (answers: readonly { kind: string; bankLineId?: string }[]) =>
  answers.flatMap((a) => (a.kind === 'payment' && a.bankLineId ? [a.bankLineId] : []));

/**
 * At the yes, under the write lock: the card's payments something may be paired with now. Read once, and again after
 * one of the card's other answers was used, as a receipt or document answered on the same card may be what a payment
 * of it waits for.
 */
class PairedAtYes {
  private ids?: Set<string>;
  constructor(
    private readonly tx: Tx,
    private readonly burrowId: string,
    private readonly today: string,
    private readonly bankLineIds: readonly string[],
  ) {}
  async has(bankLineId: string): Promise<boolean> {
    this.ids ??= await pairedPayments(this.tx, this.burrowId, this.today, this.bankLineIds);
    return this.ids.has(bankLineId);
  }
  changed(): void {
    this.ids = undefined;
  }
}

/** What To do knows now, read once per check and only the parts the answers need. */
class Waiting {
  /** The proposed payments something may be paired with now (`pairedPayments`). */
  paired = new Set<string>();
  private groups?: Promise<ReturnType<typeof toBusinessGroups>>;
  private asks?: ReturnType<typeof loadItemAsks>;
  private readonly setup = new Map<string, ReturnType<typeof financeTodo>>();
  private costs?: Promise<boolean>;
  private roles?: Promise<boolean>;

  constructor(
    readonly services: Services,
    readonly burrowId: string,
    readonly today: string,
    readonly now: Date,
  ) {}

  get db(): Db {
    return this.services.db;
  }

  costAnswers(): Promise<boolean> {
    this.costs ??= this.services.newerAutomations.financeCostAnswersReady();
    return this.costs;
  }

  businessGroups() {
    this.groups ??= businessGroupsOf(this.db, this.burrowId).then((g) => toBusinessGroups(g, new Map()));
    return this.groups;
  }

  itemAsks() {
    this.asks ??= loadItemAsks(this.db, this.burrowId, { today: this.today });
    return this.asks;
  }

  setupOf(administrationId: string) {
    let found = this.setup.get(administrationId);
    if (!found) {
      this.roles ??= this.services.newerAutomations.financeRolesReady();
      found = this.roles.then((rolesReady) =>
        financeTodo(
          this.db,
          this.burrowId,
          { administrationId, limit: 1 },
          SESSION_PROTOCOL.minor,
          rolesReady,
          this.today,
          this.now,
        ),
      );
      this.setup.set(administrationId, found);
    }
    return found;
  }

  async business(administrationId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: financeAdministrations.id })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, administrationId),
          eq(financeAdministrations.burrowId, this.burrowId),
        ),
      );
    return row !== undefined;
  }

  async account(administrationId: string, code: string): Promise<boolean> {
    const [row] = await this.db
      .select({ code: financeAccounts.code })
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, administrationId), eq(financeAccounts.code, code)));
    return row !== undefined;
  }
}

type Checked = { ok: ReadyAnswer } | { problem: AnswerProblem };

async function checkPayment(
  w: Waiting,
  at: number,
  p: Extract<FinanceProposedAnswer, { kind: 'payment' }>,
): Promise<Checked> {
  const [line] = await w.db
    .select({
      adminId: financeBankLines.adminId,
      bookingDate: financeBankLines.bookingDate,
      amount: financeBankLines.amount,
      currency: financeBankLines.currency,
      counterpartyName: financeBankLines.counterpartyName,
      description: financeBankLines.description,
    })
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, p.bankLineId), eq(financeBankLines.burrowId, w.burrowId)));
  if (!line) return { problem: problem(at, 'gone') };
  // Something that may be paired with it is its answer: the card never answers it, as the yes wouldn't.
  if (w.paired.has(p.bankLineId)) return { problem: problem(at, 'document_fits') };
  const offer = await readBankLineAnswers(
    w.db,
    w.burrowId,
    p.bankLineId,
    w.today,
    SESSION_PROTOCOL.minor,
    await w.costAnswers(),
  );
  const given = p.answer;
  const choice = offer.choices.find((c) => c.answer === given.answer);
  // The payroll answer pays off what a payroll run booked in Finance left: say why it can't, and what to do instead.
  if (given.answer === 'payroll' && line.amount < 0) {
    if (!choice) return { problem: problem(at, 'payroll_no_run') };
    if (choice.answer === 'payroll') {
      const part = choice.parts.find((x) => x.part === given.part);
      if (part && !part.canTap && part.disabledReason !== 'no_account')
        return {
          problem: problem(
            at,
            part.disabledReason === 'exceeds_room' ? 'payroll_more_than_run' : 'payroll_run_first',
          ),
        };
    }
  }
  if (!choice) return { problem: problem(at, 'not_offered') };
  if (!choice.available) return { problem: problem(at, 'not_available') };
  let answer: FinanceProposedPaymentAnswer = given;
  if (choice.answer === 'vat' && given.answer === 'vat' && !choice.periods.includes(given.vatPeriod))
    return { problem: problem(at, 'period_not_offered') };
  if (
    choice.answer === 'vpb' &&
    given.answer === 'vpb' &&
    !choice.fiscalYears.some((y) => y.from === given.fiscalYear.from && y.to === given.fiscalYear.to)
  )
    return { problem: problem(at, 'period_not_offered') };
  if (choice.answer === 'payroll' && given.answer === 'payroll') {
    const part = choice.parts.find((x) => x.part === given.part);
    if (!part?.canTap) return { problem: problem(at, 'not_available') };
    if (!part.periods.includes(given.period)) return { problem: problem(at, 'period_not_offered') };
  }
  if (
    (choice.answer === 'receipt_lost' || choice.answer === 'no_receipt_kind') &&
    (given.answer === 'receipt_lost' || given.answer === 'no_receipt_kind')
  ) {
    // The card names the category, so the usual one is written out: the yes books exactly what it named.
    const code = given.accountCode ?? choice.accountCode;
    if (!code) return { problem: problem(at, 'category_needed') };
    if (!choice.accounts.some((a) => a.code === code))
      return { problem: problem(at, 'category_not_offered') };
    answer = { answer: given.answer, accountCode: code };
  }
  const card = readCardPayment(line.description);
  return {
    ok: {
      kind: 'payment',
      bankLineId: p.bankLineId,
      administrationId: line.adminId,
      direction: line.amount < 0 ? 'out' : 'in',
      body: { ...answer, expectedDraft: offer.currentDraft } as FinanceBankAnswerBody,
      shown: {
        party: (card?.merchant ?? line.counterpartyName?.trim()) || null,
        date: line.bookingDate,
        amount: line.amount,
        currency: line.currency,
      },
    },
  };
}

async function checkSupplier(
  w: Waiting,
  at: number,
  p: Extract<FinanceProposedAnswer, { kind: 'supplier' }>,
): Promise<Checked> {
  const { cards } = await loadSupplierCards(w.db, w.burrowId, {
    adminId: p.administrationId,
    counterpartyId: p.counterpartyId,
  });
  const card = cards[0];
  if (!card) return { problem: problem(at, 'gone') };
  if (p.choice === 'other') {
    if (!p.accountCode) return { problem: problem(at, 'category_needed') };
    if (!(await w.account(p.administrationId, p.accountCode)))
      return { problem: problem(at, 'category_not_offered') };
  } else {
    if (p.accountCode !== undefined) return { problem: problem(at, 'category_only_with_other') };
    if (!card.options.some((o) => o.choice === p.choice)) return { problem: problem(at, 'not_offered') };
  }
  // *Private* takes out the invoices waiting now as they are now, which the card names, and never one that comes after
  // or changes before the yes.
  const aside = p.choice === 'private' ? card.dossiers : undefined;
  return {
    ok: {
      kind: 'supplier',
      counterpartyId: p.counterpartyId,
      body: {
        administrationId: p.administrationId,
        choice: p.choice,
        ...(p.choice === 'other' ? { accountCode: p.accountCode } : {}),
        ...(aside ? { dossiers: aside } : {}),
        expected: card.chosen ? { choice: card.chosen.choice, accountCode: card.chosen.accountCode } : null,
      },
      shown: { ...NOTHING_SHOWN, party: card.name },
      ...(aside ? { documents: await documentsShown(w.db, w.burrowId, aside) } : {}),
    },
  };
}

/** What the card shows of each of `dossiers`, in their order: who, which day, how much. */
async function documentsShown(
  db: Db | Tx,
  burrowId: string,
  dossiers: readonly { id: string }[],
): Promise<Shown[]> {
  const rows = await db
    .select({ dossier: financeDossiers, counterparty: financeCounterparties.name })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        inArray(
          financeDossiers.id,
          dossiers.map((d) => d.id),
        ),
      ),
    );
  const byId = new Map(
    rows.map((r) => [r.dossier.id, toFinanceDossierSummary(r.dossier, r.counterparty, 0)]),
  );
  return dossiers.map(({ id }) => {
    const s = byId.get(id);
    return s
      ? {
          party: s.counterpartyName ?? null,
          date: s.issueDate ?? null,
          amount: s.totalGross ?? null,
          currency: s.currency ?? null,
        }
      : NOTHING_SHOWN;
  });
}

async function checkBusiness(
  w: Waiting,
  at: number,
  p: Extract<FinanceProposedAnswer, { kind: 'business' }>,
): Promise<Checked> {
  const [row] = await w.db
    .select({ dossier: financeDossiers, counterparty: financeCounterparties.name })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(and(eq(financeDossiers.id, p.dossierId), eq(financeDossiers.burrowId, w.burrowId)));
  if (!row || row.dossier.adminId !== null) return { problem: problem(at, 'gone') };
  const [asks] = await w.db
    .select({ id: financeQuestions.id })
    .from(financeQuestions)
    .where(
      and(
        eq(financeQuestions.dossierId, p.dossierId),
        eq(financeQuestions.reason, 'choose_administration'),
        eq(financeQuestions.status, 'open'),
      ),
    );
  if (!asks) return { problem: problem(at, 'gone') };
  if (!(await w.business(p.administrationId))) return { problem: problem(at, 'no_business') };
  const s = toFinanceDossierSummary(row.dossier, row.counterparty, 0);
  return {
    ok: {
      kind: 'business',
      dossierId: p.dossierId,
      expectedVersion: row.dossier.version,
      administrationId: p.administrationId,
      shown: {
        party: s.counterpartyName ?? null,
        date: s.issueDate ?? null,
        amount: s.totalGross ?? null,
        currency: s.currency ?? null,
      },
    },
  };
}

async function checkGroup(
  w: Waiting,
  at: number,
  p: Extract<FinanceProposedAnswer, { kind: 'business_group' }>,
): Promise<Checked> {
  const group = (await w.businessGroups()).find((g) => g.by === p.by && g.key === p.key);
  if (!group) return { problem: problem(at, 'gone') };
  if (p.answer.to === 'business' && !(await w.business(p.answer.administrationId)))
    return { problem: problem(at, 'no_business') };
  return {
    ok: {
      kind: 'business_group',
      body: {
        by: p.by,
        key: p.key,
        answer: p.answer,
        dossiers: group.dossiers.map((d) => ({ id: d.id, version: d.version })),
      },
      shown: { ...NOTHING_SHOWN, party: group.name },
      documents: group.dossiers.map((d) => ({
        party: d.supplierName,
        date: d.issueDate,
        amount: d.totalGross,
        currency: d.currency,
      })),
    },
  };
}

async function checkReceipt(
  w: Waiting,
  at: number,
  p: Extract<FinanceProposedAnswer, { kind: 'receipt' }>,
): Promise<Checked> {
  const found = (await w.itemAsks()).find((f) => f.ask.dossierId === p.dossierId);
  if (!found?.place.administrationId) return { problem: problem(at, 'gone') };
  if (found.ask.paidBy) return { problem: problem(at, 'paid_by_line') };
  if (p.answer === 'own_money' && found.ask.ownMoneyBlocked)
    return { problem: problem(at, 'own_money_blocked') };
  const { ask } = found;
  return {
    ok: {
      kind: 'receipt',
      body: {
        administrationId: found.place.administrationId,
        dossierId: p.dossierId,
        itemRef: ask.itemRef,
        answer: p.answer,
        open: ask.open,
      },
      shown: {
        party: ask.counterpartyName,
        date: ask.documentDate,
        amount: ask.open,
        currency: ask.currency,
      },
    },
  };
}

async function checkSetup(
  w: Waiting,
  at: number,
  p: Extract<FinanceProposedAnswer, { kind: 'setup_later' }>,
): Promise<Checked> {
  const todo = await w.setupOf(p.administrationId);
  const fact = todo.setup?.find((s) => s.administrationId === p.administrationId && s.key === p.key);
  if (!fact) return { problem: problem(at, 'gone') };
  return {
    ok: {
      kind: 'setup_later',
      administrationId: p.administrationId,
      key: p.key,
      shown: { ...NOTHING_SHOWN, party: 'bankAccountName' in fact ? fact.bankAccountName : null },
    },
  };
}

function checkOne(w: Waiting, at: number, p: FinanceProposedAnswer): Promise<Checked> {
  switch (p.kind) {
    case 'payment':
      return checkPayment(w, at, p);
    case 'supplier':
      return checkSupplier(w, at, p);
    case 'business':
      return checkBusiness(w, at, p);
    case 'business_group':
      return checkGroup(w, at, p);
    case 'receipt':
      return checkReceipt(w, at, p);
    case 'setup_later':
      return checkSetup(w, at, p);
  }
}

/** How many answers are checked at once. */
const AT_ONCE = 8;

/**
 * The proposed answers as the owner's own taps would send them now, or what is wrong with each that can't go on the
 * card. Reads only: nothing changes before the owner's yes.
 */
export async function readyAnswers(
  services: Services,
  burrowId: string,
  day: { today: string; now: Date },
  input: FinanceProposeAnswersInput,
): Promise<{ answers: ReadyAnswer[]; problems: AnswerProblem[] }> {
  const w = new Waiting(services, burrowId, day.today, day.now);
  w.paired = await pairedPayments(w.db, burrowId, day.today, paymentIds(input.answers));
  const twice = new Set(repeatedSubjects(input.answers));
  const results: Checked[] = [];
  for (let from = 0; from < input.answers.length; from += AT_ONCE) {
    const slice = input.answers.slice(from, from + AT_ONCE);
    results.push(
      ...(await Promise.all(
        slice.map((p, i): Promise<Checked> => {
          const at = from + i;
          if (twice.has(at)) return Promise.resolve({ problem: problem(at, 'twice') });
          return checkOne(w, at, p).catch((error: unknown) => ({ problem: problemOf(at, error) }));
        }),
      )),
    );
  }
  const answers: ReadyAnswer[] = [];
  const problems: AnswerProblem[] = [];
  for (const r of results) {
    if ('ok' in r) answers.push(r.ok);
    else problems.push(r.problem);
  }
  return { answers, problems };
}

/* The card ---------------------------------------------------------------------------------------------------------- */

type Words = (key: ServerMessageKey, vars?: Record<string, string | number>) => string;
type Counted = (key: ServerMessageKey, count: number, vars?: Record<string, string | number>) => string;

/** The names the card writes: every business it names and every category, as Finance has them now. */
interface Names {
  businesses: Record<string, string>;
  /** `<business>|<code>` → the category's name. */
  categories: Record<string, string>;
  /** The businesses whose owner keeps the books: their suspense answer is “decide later”, not an accountant's. */
  ownBooks: Record<string, true>;
}

const categoryKey = (administrationId: string, code: string) => `${administrationId}|${code}`;

/** The businesses and categories the answers name. */
async function namesOf(db: Db | Tx, burrowId: string, answers: readonly ReadyAnswer[]): Promise<Names> {
  const businesses = await db
    .select({
      id: financeAdministrations.id,
      name: financeAdministrations.name,
      officialFiler: financeAdministrations.officialFiler,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  const wanted: { adminId: string; code: string }[] = [];
  for (const a of answers) {
    if (a.kind === 'payment' && 'accountCode' in a.body && a.body.accountCode)
      wanted.push({ adminId: a.administrationId, code: a.body.accountCode });
    if (a.kind === 'supplier' && a.body.accountCode)
      wanted.push({ adminId: a.body.administrationId, code: a.body.accountCode });
  }
  const categories: Record<string, string> = {};
  if (wanted.length > 0) {
    const ids = [...new Set(wanted.map((x) => x.adminId))];
    const rows = await db
      .select({ adminId: financeAccounts.adminId, code: financeAccounts.code, name: financeAccounts.name })
      .from(financeAccounts)
      .where(
        and(
          inArray(financeAccounts.adminId, ids),
          or(...[...new Set(wanted.map((x) => x.code))].map((code) => eq(financeAccounts.code, code))),
        ),
      );
    for (const r of rows) categories[categoryKey(r.adminId, r.code)] = r.name;
  }
  // Only the businesses this card names (in a line, or as the one it is for), so renaming another leaves its yes standing.
  const named = new Set([
    ...answers.flatMap(businessesNamed),
    ...answers.map(businessOfAnswer).filter((id): id is string => id !== null),
  ]);
  return {
    businesses: Object.fromEntries(businesses.filter((b) => named.has(b.id)).map((b) => [b.id, b.name])),
    categories,
    ownBooks: Object.fromEntries(
      businesses
        .filter((b) => suspenseAnswerFor(b.officialFiler) === 'decide_later')
        .map((b) => [b.id, true as const]),
    ),
  };
}

/** The businesses an answer's line names. */
function businessesNamed(a: ReadyAnswer): string[] {
  switch (a.kind) {
    case 'payment':
      return a.body.answer === 'current_account' ? [a.administrationId] : [];
    case 'supplier':
      return [a.body.administrationId];
    case 'business':
      return [a.administrationId];
    case 'business_group':
      return a.body.answer.to === 'business' ? [a.body.answer.administrationId] : [];
    case 'receipt':
      return [];
    case 'setup_later':
      return [a.administrationId];
  }
}

/** The businesses an answer changes something in: one business, and the card is for it. */
function businessOfAnswer(a: ReadyAnswer): string | null {
  switch (a.kind) {
    case 'payment':
      return a.administrationId;
    case 'supplier':
      return a.body.administrationId;
    case 'business':
      return a.administrationId;
    case 'business_group':
      return a.body.answer.to === 'business' ? a.body.answer.administrationId : null;
    case 'receipt':
      return a.body.administrationId;
    case 'setup_later':
      return a.administrationId;
  }
}

/** A period key as the owner reads it: “Q3 2026”, “July 2026”, “2026”. */
function periodWords(period: string, locale: string | null): string {
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
  if (quarter) return `Q${quarter[2]} ${quarter[1]}`;
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (month) {
    const at = new Date(`${period}-01T00:00:00Z`);
    if (!Number.isNaN(at.getTime()))
      return at.toLocaleDateString(locale?.startsWith('nl') ? 'nl-NL' : 'en-GB', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      });
  }
  return period;
}

/*
 * Each answer's words, one entry per value the card can carry: a new choice or answer fails the typecheck here until it
 * has words in the catalog, so the card can never be missing one.
 */
const SUPPLIER_WORDS: { readonly [C in Exclude<SupplierChoiceKey, 'other'>]: ServerMessageKey } = {
  software: 'finance.card.answers.c.software',
  hosting: 'finance.card.answers.c.hosting',
  phone_internet: 'finance.card.answers.c.phone_internet',
  accountant: 'finance.card.answers.c.accountant',
  energy: 'finance.card.answers.c.energy',
  office: 'finance.card.answers.c.office',
  equipment: 'finance.card.answers.c.equipment',
  travel: 'finance.card.answers.c.travel',
  insurance: 'finance.card.answers.c.insurance',
  for_accountant: 'finance.card.answers.c.for_accountant',
  car: 'finance.card.answers.c.car',
  marketing: 'finance.card.answers.c.marketing',
  rent: 'finance.card.answers.c.rent',
  food: 'finance.card.answers.c.food',
  training: 'finance.card.answers.c.training',
  freelancers: 'finance.card.answers.c.freelancers',
  bank_costs: 'finance.card.answers.c.bank_costs',
  private: 'finance.card.answers.c.private',
};

const RECEIPT_WORDS: { readonly [A in FinanceItemAnswerBody['answer']]: ServerMessageKey } = {
  card: 'finance.card.answers.r.card',
  own_money: 'finance.card.answers.r.own_money',
  cash: 'finance.card.answers.r.cash',
  later: 'finance.card.answers.r.later',
  // Never proposed (the tool leaves it out): a receipt that isn't one is the owner's to say in Finance.
  not_receipt: 'finance.card.answers.unknown',
};

type PaymentAnswer = FinanceBankAnswerBody['answer'];

/** The payment answers said without a period, a part or a category. */
const PAYMENT_WORDS: {
  readonly [A in Exclude<
    PaymentAnswer,
    'vat' | 'vpb' | 'payroll' | 'current_account' | 'receipt_lost' | 'no_receipt_kind' | 'supplier_refund'
  >]: ServerMessageKey;
} = {
  own_transfer: 'finance.card.answers.a.own_transfer',
  money_to_you: 'finance.card.answers.a.money_to_you',
  money_from_you: 'finance.card.answers.a.money_from_you',
  for_accountant: 'finance.card.answers.a.for_accountant',
  decide_later: 'finance.card.answers.a.decide_later',
  customer_paid: 'finance.card.answers.a.customer_paid',
};

/** The payment answers said with their category. */
const CATEGORY_WORDS: {
  readonly [A in Extract<
    PaymentAnswer,
    'receipt_lost' | 'no_receipt_kind' | 'supplier_refund'
  >]: ServerMessageKey;
} = {
  receipt_lost: 'finance.card.answers.a.receipt_lost',
  no_receipt_kind: 'finance.card.answers.a.no_receipt_kind',
  supplier_refund: 'finance.card.answers.a.supplier_refund',
};

const PAYROLL_WORDS: { readonly [P in PayrollPart]: ServerMessageKey } = {
  net_salary: 'finance.card.answers.a.payroll.net_salary',
  payroll_tax: 'finance.card.answers.a.payroll.payroll_tax',
  pension: 'finance.card.answers.a.payroll.pension',
};

/** What an answer says in the owner's words. */
function answerWords(a: ReadyAnswer, names: Names, t: Words, locale: string | null): string {
  const business = (id: string) => names.businesses[id] ?? '';
  const category = (id: string, code: string | undefined) =>
    (code ? names.categories[categoryKey(id, code)] : undefined) ?? t('finance.card.answers.a.usual');
  switch (a.kind) {
    case 'payment': {
      const b = a.body;
      switch (b.answer) {
        case 'vat':
          return t('finance.card.answers.a.vat', { period: periodWords(b.vatPeriod, locale) });
        case 'vpb':
          return t('finance.card.answers.a.vpb', {
            year:
              b.fiscalYear.from.slice(5) === '01-01' && b.fiscalYear.to.slice(5) === '12-31'
                ? b.fiscalYear.from.slice(0, 4)
                : `${cardDay(b.fiscalYear.from, locale)} – ${cardDay(b.fiscalYear.to, locale)}`,
          });
        case 'payroll':
          return t(PAYROLL_WORDS[b.part], { period: periodWords(b.period, locale) });
        case 'current_account':
          return t('finance.card.answers.a.current_account', { business: business(a.administrationId) });
        case 'receipt_lost':
        case 'no_receipt_kind':
        case 'supplier_refund':
          return t(CATEGORY_WORDS[b.answer], { category: category(a.administrationId, b.accountCode) });
        default:
          return t(PAYMENT_WORDS[b.answer]);
      }
    }
    case 'supplier':
      if (a.body.choice === 'other') return category(a.body.administrationId, a.body.accountCode);
      // The same words the supplier card shows: an owner who keeps the books has no accountant to sort it out with.
      if (a.body.choice === 'for_accountant' && names.ownBooks[a.body.administrationId])
        return t('finance.card.answers.a.decide_later');
      return t(SUPPLIER_WORDS[a.body.choice]);
    case 'business':
      return business(a.administrationId);
    case 'business_group':
      return a.body.answer.to === 'business'
        ? business(a.body.answer.administrationId)
        : t('finance.card.answers.private');
    case 'receipt':
      return t(RECEIPT_WORDS[a.body.answer]);
    case 'setup_later':
      return t('finance.card.answers.s.later');
  }
}

/** The fact a setup answer puts off, in the owner's words. */
function setupWords(a: Extract<ReadyAnswer, { kind: 'setup_later' }>, t: Words): string {
  const kind = a.key.split(':')[0];
  const account = a.shown.party ? shortName(a.shown.party) : t('finance.card.answers.s.account');
  switch (kind) {
    case 'no_statements':
      return t('finance.card.answers.s.no_statements', { account });
    case 'statements_stop':
      return t('finance.card.answers.s.statements_stop', { account });
    case 'opening_balance':
      return t('finance.card.answers.s.opening_balance');
    default:
      return t('finance.card.answers.s.earlier_returns');
  }
}

/** An item as one short part of a line: who, which day, how much. */
function itemWords(shown: Shown, t: Words, locale: string | null): string {
  const parts = [
    shown.party ? shortName(shown.party, 40) : null,
    shown.date ? cardDay(shown.date, locale) : null,
    shown.amount !== null ? cardMoney(Math.abs(shown.amount), shown.currency ?? 'EUR') : null,
  ].filter((p): p is string => !!p);
  return parts.length ? parts.join(' · ') : t('finance.card.answers.unknown');
}

/**
 * Each document an answer for several takes, as a part of its line (`partyOf` says whose name it gives); null when the
 * card doesn't know them all (a card asked before it named them), so it can't show what its yes changes.
 */
function documentWords(
  documents: readonly Shown[] | undefined,
  count: number,
  partyOf: (party: string | null) => string | null,
  t: Words,
  locale: string | null,
): string[] | null {
  if (documents?.length !== count) return null;
  return documents.map((d) => itemWords({ ...d, party: partyOf(d.party) }, t, locale));
}

/** Where an answer falls on the card, and the line its group gets for a count. */
interface Placed extends AnswerLine {
  line: (count: number) => string;
  item: string;
  /** The item in its group's line: what the line doesn't say already (a payment's day and amount, its party named). */
  part: string;
  /** Alone in its group it shows as its item (who, which day, how much): “1 document” wouldn't say which. */
  single?: boolean;
  /** A line after its group's: what the answer also does later (*Private* leaves the supplier's next mail alone). */
  after?: string;
  /** The documents an answer for several takes, each a part of its line; null when the card can't name them all. */
  documents?: string[] | null;
}

function place(
  a: ReadyAnswer,
  at: number,
  names: Names,
  t: Words,
  tp: Counted,
  locale: string | null,
  several: boolean,
): Placed {
  const answer = answerWords(a, names, t, locale);
  const what = itemWords(a.shown, t, locale);
  const item = t('finance.card.answers.item', { what, answer });
  const money = (shown: Shown) => ({
    amount: shown.amount === null ? null : Math.abs(shown.amount),
    currency: shown.currency,
  });
  // A payment's or a receipt's line names its business when the card covers more than one: whose books it changes.
  const inBusiness = (id: string) => (line: string) =>
    several ? t('finance.card.answers.inBusiness', { business: names.businesses[id] ?? '', line }) : line;
  switch (a.kind) {
    case 'payment': {
      const party = a.shown.party ? shortName(a.shown.party, 40) : t('finance.card.answers.someone');
      const named = inBusiness(a.administrationId);
      return {
        group: `p|${a.administrationId}|${a.direction}|${(a.shown.party ?? '').toLowerCase()}|${answer}`,
        ...money(a.shown),
        item: named(item),
        // The group's line names the party: each payment in it is its day and amount.
        part: itemWords({ ...a.shown, party: null }, t, locale),
        single: true,
        line: (count) =>
          named(
            tp(
              a.direction === 'out' ? 'finance.card.answers.paymentsOut' : 'finance.card.answers.paymentsIn',
              count,
              { party, answer },
            ),
          ),
      };
    }
    case 'business':
      return {
        group: `b|${a.administrationId}`,
        ...money(a.shown),
        item,
        part: what,
        single: true,
        line: (count) => tp('finance.card.answers.documents', count, { answer }),
      };
    case 'receipt': {
      const named = inBusiness(a.body.administrationId);
      return {
        group: `r|${a.body.administrationId}|${a.body.answer}`,
        ...money(a.shown),
        item: named(item),
        part: what,
        single: true,
        line: (count) => named(tp('finance.card.answers.receipts', count, { answer })),
      };
    }
    case 'supplier': {
      const words = {
        party: shortName(a.shown.party ?? ''),
        business: names.businesses[a.body.administrationId] ?? '',
        answer,
      };
      const aside = a.body.dossiers?.length;
      return {
        group: `s|${at}`,
        amount: null,
        currency: null,
        item,
        part: what,
        // *Private* takes out each document it names; the line names their supplier, so each is its day and amount.
        ...(aside ? { documents: documentWords(a.documents, aside, () => null, t, locale) } : {}),
        line: () =>
          aside
            ? tp('finance.card.answers.supplierPrivate', aside, words)
            : t('finance.card.answers.supplier', words),
        // *Private* marks the supplier: said on the card, as the supplier's card says it before the owner's press.
        ...(a.body.choice === 'private' ? { after: t('finance.card.answers.privateLater', words) } : {}),
      };
    }
    case 'business_group': {
      const name = a.shown.party ? shortName(a.shown.party) : t('finance.card.answers.someone');
      return {
        group: `g|${at}`,
        count: a.body.dossiers.length,
        amount: null,
        currency: null,
        item,
        part: what,
        // Each document the answer takes, with its supplier where it isn't the one the line names.
        documents: documentWords(
          a.documents,
          a.body.dossiers.length,
          (party) =>
            party && party.trim().toLowerCase() !== a.shown.party?.trim().toLowerCase() ? party : null,
          t,
          locale,
        ),
        // A supplier's whole lot said private marks the supplier, as its card says.
        ...(a.body.answer.to === 'private' && a.body.by === 'supplier'
          ? { after: t('finance.card.answers.privateLater', { party: name }) }
          : {}),
        line: (count) =>
          tp(
            a.body.by === 'addressee' ? 'finance.card.answers.groupTo' : 'finance.card.answers.groupFrom',
            count,
            { name, answer },
          ),
      };
    }
    case 'setup_later':
      return {
        group: `u|${at}`,
        amount: null,
        currency: null,
        item,
        part: what,
        line: () =>
          t('finance.card.answers.setup', {
            business: names.businesses[a.administrationId] ?? '',
            what: setupWords(a, t),
            answer,
          }),
      };
  }
}

/** The items a group's line names before “and {n} more”, when all of them don't fit the one line an approval keeps. */
const ITEMS_SHOWN = 3;

/**
 * The card's lines: one per group with its count and total, and each item of a group that holds more than one in that
 * line, once (what the line says already, its party and answer, isn't said again), as each document of an answer for
 * several; an answer alone shows as its item. `full` says whether every line names all of its items in the one line an
 * approval keeps for it: a line too long names its first few and how many more, never cut mid-item, and the card can't
 * carry it (`answersShownInFull`).
 */
function answerCard(
  answers: readonly ReadyAnswer[],
  names: Names,
  locale: string | null,
): { lines: string[]; full: boolean } {
  const t: Words = (key, vars) => tServer(locale, key, vars);
  const tp: Counted = (key, count, vars) => tpServer(locale, key, count, { ...vars, count });
  const several = new Set(answers.map(businessOfAnswer).filter((b) => b !== null)).size > 1;
  const placed = answers.map((a, at) => place(a, at, names, t, tp, locale, several));
  const groups = groupAnswerLines(placed);
  const lines: string[] = [];
  let full = true;
  for (const g of groups) {
    const first = placed[g.lines[0] as number] as Placed;
    if (g.lines.length === 1 && first.single) {
      lines.push(first.item);
    } else {
      const line = first.line(g.count);
      const many = g.lines.length > 1;
      const head =
        many && g.total !== null
          ? t('finance.card.answers.total', { line, total: cardMoney(g.total, g.currency ?? 'EUR') })
          : line;
      const items = many ? g.lines.map((at) => (placed[at] as Placed).part) : first.documents;
      if (items === undefined) lines.push(line);
      else if (items === null) {
        lines.push(line);
        full = false;
      } else {
        const whole = t('finance.card.answers.withItems', { line: head, items: items.join('; ') });
        if (cardLines(whole).length === 1) lines.push(whole);
        else {
          lines.push(items.length > ITEMS_SHOWN ? withSome(head, items, ITEMS_SHOWN, t) : whole);
          full = false;
        }
      }
    }
    if (first.after) lines.push(first.after);
  }
  return { lines, full };
}

/** A group's line with its first `shown` items and how many more. */
function withSome(head: string, items: readonly string[], shown: number, t: Words): string {
  return t('finance.card.answers.withItems', {
    line: head,
    items: t('finance.card.answers.more', {
      items: items.slice(0, shown).join('; '),
      count: items.length - shown,
    }),
  });
}

/** The card's lines (`answerCard`). */
export function answerCardLines(
  answers: readonly ReadyAnswer[],
  names: Names,
  locale: string | null,
): string[] {
  return answerCard(answers, names, locale).lines;
}

/**
 * How many of `answers`, from the first, one card shows in full: every item and document its yes uses named in its
 * group's one line, which every app shows (the phone's approval shows the lines and not the Details). A card carries no
 * more; 0 when the first answer alone takes more documents than its line can name.
 */
export function answersShownInFull(
  answers: readonly ReadyAnswer[],
  names: Names,
  locale: string | null,
): number {
  let fits = answers.length;
  while (fits > 0 && !answerCard(answers.slice(0, fits), names, locale).full) fits--;
  return fits;
}

/** The one card for many answers: every item and its answer, in the owner's words. */
export const askAnswers: FinanceAsk<FinanceAnswerBatch> = async (input, ask: FinanceAskContext) => {
  const names = await namesOf(ask.db, ask.burrowId, input.answers);
  const t: Words = (key, vars) => tServer(ask.locale, key, vars);
  const count = input.answers.length;
  const only = [...new Set(input.answers.map(businessOfAnswer))];
  const business = only.length === 1 && only[0] ? (names.businesses[only[0]] ?? null) : null;
  const base = `${t('finance.card.explainer', { agent: ask.agent })} ${t('finance.card.answers.after')}`;
  // Every item the yes uses is on the card: past what it shows in full, the assistant puts the rest on a next card.
  const fits = answersShownInFull(input.answers, names, ask.locale);
  if (fits === 0)
    throw financeError(
      'not_ready',
      'The first answer takes more documents than one card can name, and the owner must see each one the yes changes. Leave it off the card: the owner answers it in Finance.',
      { fits },
    );
  if (fits < count)
    throw financeError(
      'not_ready',
      `One card shows only the first ${fits} of these ${count} answers in full, and the owner must see each one the yes uses. Put answers 1 to ${fits} on this card; after the owner's yes, put the rest on a next card.`,
      { fits },
    );
  const card: FinanceCard = {
    attempt: 'answer questions in Finance',
    act: 'answers',
    title: tpServer(ask.locale, 'finance.card.answers.title', count, { count }),
    question: t('finance.card.answers.question'),
    target: business ?? t('finance.card.finance'),
    whatHappens: answerCardLines(input.answers, names, ask.locale),
    explainer: base,
    cardText: tpServer(ask.locale, 'finance.card.answers.ask', count, { count }),
    // What the yes does is the answers as the box read them when they were proposed; the names are what the card
    // wrote them with, so a business or a category renamed since asks again.
    facts: JSON.parse(JSON.stringify({ answers: input.answers, names })) as JsonValue,
  };
  return card;
};

/* The yes ----------------------------------------------------------------------------------------------------------- */

/**
 * One answer, as the owner's own tap gives it: its own command's work, with its own checks. Returns how many of what it
 * covered were left as they were (a group's documents that changed since).
 */
async function useAnswer(
  tx: Tx,
  ctx: ApplyContext,
  a: ReadyAnswer,
  ownerId: string,
  paired: PairedAtYes,
): Promise<number> {
  const finance = { ownerId };
  switch (a.kind) {
    case 'payment':
      // An invoice, document or receipt that came in for the payment since the card was made is its answer, as for a
      // group's: read again under the write lock (`paired`), before the owner's own command.
      if (await paired.has(a.bankLineId)) throw pairFirstError(a.bankLineId);
      await financeOwnWork(financeBankAnswer, tx, ctx, { bankLineId: a.bankLineId, body: a.body }, finance);
      return 0;
    case 'supplier':
      await financeOwnWork(
        financeSupplierChoice,
        tx,
        ctx,
        { counterpartyId: a.counterpartyId, body: a.body },
        finance,
      );
      return 0;
    case 'business':
      await financeOwnWork(
        financeRouteDossier,
        tx,
        ctx,
        { dossierId: a.dossierId, expectedVersion: a.expectedVersion, administrationId: a.administrationId },
        finance,
      );
      return 0;
    case 'business_group': {
      const done = await financeOwnWork(financeAnswerGroup, tx, ctx, a.body, finance);
      // Every document of it answered elsewhere or changed: nothing of what the card showed is left to answer. Some
      // changed: the rest are answered, and those are named as left.
      if (done.done === 0) throw financeError('stale', 'These documents changed since.');
      return done.changed;
    }
    case 'receipt':
      await financeOwnWork(financeItemAnswer, tx, ctx, a.body, finance);
      return 0;
    case 'setup_later': {
      const today = dayIn(ctx.now, ctx.burrow.timeZone);
      // The card showed the question asking: put off or left out since, it is the owner's as they left it; solved
      // since (the statements came in, the starting figures were entered), there is nothing left to put off.
      if (await setupPutOff(tx, a.administrationId, a.key, today))
        throw financeError('stale', 'This was put off or left out since.');
      if (!(await setupAsks(tx, ctx.burrow.id, a.administrationId, a.key, today)))
        throw financeError('stale', 'This is already handled: there is nothing to put off.');
      await financeOwnWork(
        financeSetupDismiss,
        tx,
        ctx,
        { administrationId: a.administrationId, key: a.key, later: true },
        finance,
      );
      return 0;
    }
  }
}

/** Whether To do's setup list asks this fact of the business today, read in the transaction under its lock. */
async function setupAsks(
  tx: Tx,
  burrowId: string,
  administrationId: string,
  key: string,
  today: string,
): Promise<boolean> {
  const loaded = await loadBusinessDeadlines(tx, burrowId, today, administrationId, {
    allowMissing: true,
    periods: true,
  });
  const returns = await nextReturns(tx, loaded, today);
  const facts = await setupList(tx, burrowId, loaded, returns.next, returns.filed, today);
  return facts.some((f) => f.administrationId === administrationId && f.key === key);
}

/** Whether a setup question doesn't ask today: left out for good, or put off past today. */
async function setupPutOff(tx: Tx, administrationId: string, key: string, today: string): Promise<boolean> {
  const [row] = await tx
    .select({ until: financeSetupDismissals.until })
    .from(financeSetupDismissals)
    .where(and(eq(financeSetupDismissals.adminId, administrationId), eq(financeSetupDismissals.key, key)));
  return row !== undefined && (row.until === null || row.until > today);
}

function refusalOf(at: number, error: ApiError): FinanceAnswersDone['refused'][number] {
  const details = (error.extra.details ?? {}) as JsonObject;
  const code = typeof details.code === 'string' ? details.code : error.code;
  return { at, code: code.slice(0, 60), reason: error.message.slice(0, 200) || null };
}

/**
 * What the assistant reads after the yes (how many were used, and each one left as it was: who, which day, why), and
 * the one line posted in the owner's language when it can't be woken.
 */
function resultText(
  locale: string | null,
  answers: readonly ReadyAnswer[],
  done: FinanceAnswersDone,
): { text: string; line: string } {
  const t: Words = (key, vars) => tServer(null, key, vars);
  const left = done.refused.map((r) =>
    t('finance.answers.refused', {
      what: itemWords((answers[r.at] as ReadyAnswer).shown, t, null),
      reason: r.reason ?? r.code,
    }),
  );
  const partly = (done.partly ?? []).map((p) =>
    tpServer(null, 'finance.answers.partly', p.left, {
      what: itemWords((answers[p.at] as ReadyAnswer).shown, t, null),
      count: p.left,
    }),
  );
  const documents = (done.partly ?? []).reduce((n, p) => n + p.left, 0);
  const line = (lang: string | null) =>
    [
      tpServer(lang, 'finance.answers.result', done.done, { count: done.done }),
      left.length ? tpServer(lang, 'finance.answers.leftCount', left.length, { count: left.length }) : '',
      documents ? tpServer(lang, 'finance.answers.leftDocuments', documents, { count: documents }) : '',
    ]
      .filter(Boolean)
      .join(' ');
  return { text: [line(null), ...left, ...partly].join(' '), line: line(locale) };
}

/**
 * Many of To do's answers at once, on the owner's yes to the one card: each through the owner's own command, in a
 * savepoint of its own, so one refused leaves nothing behind and the rest go on. The assistant is then woken with what
 * was used and what was left, so it carries on with the owner where they were. A card of which nothing could be used
 * is refused as stale, with why, so it doesn't say it happened.
 */
export const financeAnswerBatch = financeCommand({
  name: 'finance_answer_batch',
  schema: FinanceAnswerBatch,
  assistant: askAnswers,
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceAnswersDone> {
    let done = 0;
    const refused: FinanceAnswersDone['refused'] = [];
    const partly: NonNullable<FinanceAnswersDone['partly']> = [];
    const paired = new PairedAtYes(
      tx,
      ctx.burrow.id,
      dayIn(ctx.now, ctx.burrow.timeZone),
      paymentIds(input.answers),
    );
    for (const [at, answer] of input.answers.entries()) {
      try {
        const left = await ctx.attempt(() => useAnswer(tx, ctx, answer, ownerId, paired));
        if (answer.kind !== 'payment') paired.changed();
        done++;
        if (left > 0) partly.push({ at, left });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        refused.push(refusalOf(at, error));
      }
    }
    // Nothing the card showed was left to use: it fails as a card whose facts changed since does, its approval keeping
    // one plain line in the owner's language. The approval engine keeps only that line and wakes no one after a failed
    // command, so the reasons go no further than this error.
    if (done === 0)
      throw financeError(
        'stale',
        tServer(await financeOwnerLocale(ctx.services.db, ctx.burrow.id), 'finance.answers.nothing', {
          agent: ctx.actor.shortName,
        }),
        { refused: refused as unknown as JsonValue },
      );
    const outcome: FinanceAnswersDone = { done, refused, ...(partly.length ? { partly } : {}) };
    const approvalId = ctx.approvalId;
    if (approvalId && ctx.actor.kind === 'agent') {
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      const agentId = ctx.actor.id;
      ctx.after(async () => {
        const [row] = await services.db
          .select({ conversationId: approvals.conversationId })
          .from(approvals)
          .where(eq(approvals.id, approvalId));
        if (!row?.conversationId) return;
        const locale = await financeOwnerLocale(services.db, burrowId);
        const said = resultText(locale, input.answers, outcome);
        await answerAfterApproval(services, {
          burrowId,
          agentId,
          approvalId,
          postIn: row.conversationId,
          threadRootId: await approvalThread(services.db, approvalId, row.conversationId).catch(() => null),
          result: grantedResult('done', said.text),
          fallback: said.line,
        });
      });
    }
    return outcome;
  },
});
