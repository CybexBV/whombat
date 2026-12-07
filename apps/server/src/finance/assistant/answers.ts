/**
 * To do's answers the owner gives the assistant in their own Chat (`finance_propose_answers`, docs/architecture/
 * finance.md, “The assistant”), saved at once. The box first checks each against what waits now and turns it into what
 * the owner's own tap sends (the draft it replaces, the version it saw, the open amount); a call with one that can't be
 * used saves nothing and names each. Then each runs the command the owner's own tap runs, with its own checks under
 * the write lock, in a savepoint of its own, so one that changed meanwhile is left as it is and named, and the rest go
 * on. Only a turn the owner's own message started may save them: their message is their word, so no card asks again.
 * Remembering an answer for new payments and booking stay the owner's own in Finance.
 */
import {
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
} from '@whombat/core';
import { FINANCE_ANSWERS_MAX, repeatedSubjects } from '@whombat/core/finance';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeDossiers,
  financeQuestions,
  financeSetupDismissals,
} from '../../db/schema/index';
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
import { businessGroupsOf, financeAnswerGroup, toBusinessGroups } from '../documents/which-business';
import {
  ANSWERS_ONLY_FROM_OWNER,
  financeCommand,
  financeError,
  financeOwnWork,
  ownersAnswerTurn,
} from '../module';
import { loadItemAsks } from '../receipts/asks';
import { financeItemAnswer } from '../receipts/items';
import { financeTodo } from '../todo';
import { nextReturns, setupList } from '../todo-top';

/* What the assistant saves ---------------------------------------------------------------------------------------- */

/** One answer as the owner's own command takes it. */
const ReadyAnswer = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('payment'),
    bankLineId: FinanceBankLineId,
    administrationId: FinanceAdministrationId,
    direction: z.enum(['in', 'out']),
    body: FinanceBankAnswerBody,
  }),
  z.object({
    kind: z.literal('supplier'),
    counterpartyId: FinanceCounterpartyId,
    body: FinanceSupplierChoiceBody,
  }),
  z.object({
    kind: z.literal('business'),
    dossierId: FinanceDossierId,
    expectedVersion: z.number().int().min(1),
    administrationId: FinanceAdministrationId,
  }),
  z.object({
    kind: z.literal('business_group'),
    body: FinanceAnswerGroupBody,
  }),
  z.object({ kind: z.literal('receipt'), body: FinanceItemAnswerBody }),
  z.object({
    kind: z.literal('setup_later'),
    administrationId: FinanceAdministrationId,
    key: FinanceSetupKey,
  }),
]);
type ReadyAnswer = z.infer<typeof ReadyAnswer>;

export const FinanceAnswerBatch = z.object({
  answers: z.array(ReadyAnswer).min(1).max(FINANCE_ANSWERS_MAX),
});
export type FinanceAnswerBatch = z.infer<typeof FinanceAnswerBatch>;

/* Checking what the assistant proposed ------------------------------------------------------------------------------ */

/** An answer that can't be saved: its place in the call, why, in a few words the assistant reads. */
export interface AnswerProblem {
  at: number;
  code: string;
  reason: string;
}

const PROBLEM = {
  twice: 'This item is in the call twice: give it one answer.',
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
 * the whole call: when checking, and again under the write lock as they are saved.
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
 * Under the write lock: the call's payments something may be paired with now. Read once, and again after one of its
 * other answers was used, as a receipt or document answered in the same call may be what one of its payments waits
 * for.
 */
class PairedNow {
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
    .select({ adminId: financeBankLines.adminId, amount: financeBankLines.amount })
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, p.bankLineId), eq(financeBankLines.burrowId, w.burrowId)));
  if (!line) return { problem: problem(at, 'gone') };
  // Something that may be paired with it is its answer: the owner pairs it in Finance.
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
    // The usual category is written out, so what is saved is the category the box checked.
    const code = given.accountCode ?? choice.accountCode;
    if (!code) return { problem: problem(at, 'category_needed') };
    if (!choice.accounts.some((a) => a.code === code))
      return { problem: problem(at, 'category_not_offered') };
    answer = { answer: given.answer, accountCode: code };
  }
  return {
    ok: {
      kind: 'payment',
      bankLineId: p.bankLineId,
      administrationId: line.adminId,
      direction: line.amount < 0 ? 'out' : 'in',
      body: { ...answer, expectedDraft: offer.currentDraft } as FinanceBankAnswerBody,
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
  // *Private* takes out the invoices waiting now as they are now, and never one that comes in or changes meanwhile.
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
    },
  };
}

async function checkBusiness(
  w: Waiting,
  at: number,
  p: Extract<FinanceProposedAnswer, { kind: 'business' }>,
): Promise<Checked> {
  const [row] = await w.db
    .select({ adminId: financeDossiers.adminId, version: financeDossiers.version })
    .from(financeDossiers)
    .where(and(eq(financeDossiers.id, p.dossierId), eq(financeDossiers.burrowId, w.burrowId)));
  if (!row || row.adminId !== null) return { problem: problem(at, 'gone') };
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
  return {
    ok: {
      kind: 'business',
      dossierId: p.dossierId,
      expectedVersion: row.version,
      administrationId: p.administrationId,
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
 * The given answers as the owner's own taps would send them now, or what is wrong with each that can't be saved.
 * Reads only.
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

/* Saving --------------------------------------------------------------------------------------------------------- */

/**
 * One answer, as the owner's own tap gives it: its own command's work, with its own checks. Returns how many of what it
 * covered were left as they were (a group's documents that changed since).
 */
async function useAnswer(
  tx: Tx,
  ctx: ApplyContext,
  a: ReadyAnswer,
  ownerId: string,
  paired: PairedNow,
): Promise<number> {
  const finance = { ownerId };
  switch (a.kind) {
    case 'payment':
      // An invoice, document or receipt that came in for the payment meanwhile is its answer, as for a group's: read
      // again under the write lock (`paired`), before the owner's own command.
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
      // Every document of it answered elsewhere or changed: nothing of it is left to answer. Some changed: the rest
      // are answered, and those are named as left.
      if (done.done === 0) throw financeError('stale', 'These documents changed since.');
      return done.changed;
    }
    case 'receipt':
      await financeOwnWork(financeItemAnswer, tx, ctx, a.body, finance);
      return 0;
    case 'setup_later': {
      const today = dayIn(ctx.now, ctx.burrow.timeZone);
      // Put off or left out meanwhile, it is the owner's as they left it; solved meanwhile (the statements came in, the
      // starting figures were entered), there is nothing left to put off.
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
 * Many of To do's answers at once, the ones the owner just gave the assistant in their own Chat: each through the
 * owner's own command, in a savepoint of its own, so one refused leaves nothing behind and the rest go on. The owner's
 * message is their word, so no card asks them again; only a turn their own message started may save them
 * (`ownersAnswerTurn`). What was saved and what was left come back to the assistant in the same turn. A call of which
 * nothing could be used is refused as stale, with why.
 */
export const financeAnswerBatch = financeCommand({
  name: 'finance_answer_batch',
  schema: FinanceAnswerBatch,
  assistant: 'direct',
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceAnswersDone> {
    // An earlier release asked these on a card: a yes to one of those runs as it was asked. Without a card, only the
    // owner's own message in this turn may give them.
    if (
      ctx.actor.kind === 'agent' &&
      !ctx.approvalId &&
      !(await ownersAnswerTurn(tx, ctx.burrow.id, ctx.actor.id))
    )
      throw financeError('owner_only', ANSWERS_ONLY_FROM_OWNER);
    let done = 0;
    const refused: FinanceAnswersDone['refused'] = [];
    const partly: NonNullable<FinanceAnswersDone['partly']> = [];
    const paired = new PairedNow(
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
    if (done === 0)
      throw financeError(
        'stale',
        'Nothing was saved: each of these was answered or changed meanwhile. Read To do again.',
        { refused: refused as unknown as JsonValue },
      );
    return { done, refused, ...(partly.length ? { partly } : {}) };
  },
});
