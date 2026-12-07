/**
 * What Whombat knows of a waiting payment's party (docs/architecture/finance.md, “Payment groups and rules”): the owner's
 * rules, the party's last answer in that business and direction, whether the party sends invoices Whombat has, and from
 * those the hint each waiting payment's row shows (`FinancePaymentHint`). Reads only.
 */
import type {
  FinanceBankRule,
  FinanceDate,
  FinancePaymentHint,
  FinancePaymentRuleWait,
  FinanceSameWayAnswer,
} from '@whombat/core';
import {
  draftSameWayAnswer,
  invoiceAsksOn,
  isTaxOfficeLine,
  normalizeIban,
  paymentGroupKey,
  type RuleFacts,
  readSalaryMonth,
  ruleAmountFits,
  ruleFor,
  ruleTax,
  ruleWaits,
  sameWayBody,
} from '@whombat/core/finance';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankLines,
  financeBankRules,
  financeCounterparties,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import type { BankLineRow } from '../bank/views';
import { normalizeCounterpartyName } from '../counterparties';
import { dayBlockedReason, postingBounds } from './facts';
import { answerFacts } from './same-way';
import { type SureAnswerBusiness, sureAnswerBusinesses, sureLine } from './sure-answers';

type Reader = Db | Tx;

export type BankRuleRow = typeof financeBankRules.$inferSelect;

/** How far back a party's last answer is looked for, in answered payments of the businesses asked about. */
const LAST_ANSWERS_SCAN = 5000;

/** A rule as core's fitting reads it. */
export function ruleFactsOf(row: BankRuleRow): RuleFacts & { row: BankRuleRow } {
  return {
    row,
    administrationId: row.adminId,
    partyKey: row.partyKey,
    direction: row.direction,
    currency: row.currency,
    largest: row.largest,
    stopped: row.stoppedAt !== null,
  };
}

/** The account a cost answer books on, by `adminId|code`, for the names the apps show instead of numbers. */
export async function accountNamesOf(db: Reader, adminIds: readonly string[]): Promise<Map<string, string>> {
  if (adminIds.length === 0) return new Map();
  const rows = await db
    .select({ adminId: financeAccounts.adminId, code: financeAccounts.code, name: financeAccounts.name })
    .from(financeAccounts)
    .where(inArray(financeAccounts.adminId, [...new Set(adminIds)]));
  return new Map(rows.map((r) => [`${r.adminId}|${r.code}`, r.name]));
}

/** A cost answer's account by name; null for an answer without one. */
export function answerAccountName(
  answer: FinanceSameWayAnswer,
  adminId: string,
  names: ReadonlyMap<string, string>,
): string | null {
  return 'accountCode' in answer
    ? (names.get(`${adminId}|${answer.accountCode}`)?.slice(0, 200) ?? null)
    : null;
}

/** A rule as the apps read it. */
export function toFinanceBankRule(row: BankRuleRow, names: ReadonlyMap<string, string>): FinanceBankRule {
  return {
    id: row.id,
    administrationId: row.adminId,
    partyIban: row.partyIban,
    name: row.name,
    direction: row.direction,
    currency: row.currency,
    answer: row.answer,
    accountName: answerAccountName(row.answer, row.adminId, names),
    largest: row.largest,
    madeAt: row.madeAt.toISOString(),
    uses: row.uses,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    stoppedAt: row.stoppedAt?.toISOString() ?? null,
  };
}

/** The active rules of a box, of the businesses named (all when none are). */
export async function activeRules(
  db: Reader,
  burrowId: string,
  adminIds?: readonly string[],
): Promise<BankRuleRow[]> {
  if (adminIds && adminIds.length === 0) return [];
  return db
    .select()
    .from(financeBankRules)
    .where(
      and(
        eq(financeBankRules.burrowId, burrowId),
        isNull(financeBankRules.stoppedAt),
        ...(adminIds ? [inArray(financeBankRules.adminId, [...new Set(adminIds)])] : []),
      ),
    );
}

/** A party's last answered payment, by its group's key. */
export interface LastAnswer {
  answer: FinanceSameWayAnswer;
  on: FinanceDate;
}

/**
 * Each party's last answer in the businesses named, by `paymentGroupKey`: the newest payment whose draft or booking is
 * an answer the same answer takes (a reversed one is no longer the line's, so it doesn't count).
 */
export async function lastAnswersOf(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
): Promise<Map<string, LastAnswer>> {
  const out = new Map<string, LastAnswer>();
  if (adminIds.length === 0) return out;
  const rows = await db
    .select({ line: financeBankLines, origin: financeProposals.origin, lines: financeProposals.lines })
    .from(financeBankLines)
    .innerJoin(financeProposals, eq(financeProposals.id, financeBankLines.proposalId))
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
        inArray(financeBankLines.adminId, [...new Set(adminIds)]),
        inArray(financeBankLines.status, ['proposed', 'booked']),
        sql`${financeProposals.origin}->>'kind' = 'answer'`,
      ),
    )
    .orderBy(desc(financeBankLines.bookingDate), desc(financeBankLines.id))
    .limit(LAST_ANSWERS_SCAN);
  for (const { line, origin, lines } of rows) {
    const key = paymentGroupKey(groupable(line));
    if (!key || out.has(key)) continue;
    const answer = draftSameWayAnswer(origin, lines);
    if (answer) out.set(key, { answer, on: line.bookingDate });
  }
  return out;
}

/** A supplier whose invoices Whombat has, in one business. */
export interface InvoiceSender {
  adminId: string;
  name: string;
  nameNorm: string;
  ibans: readonly string[];
}

/** The suppliers that send invoices: a purchase invoice of theirs is in the business (booked or not). */
export async function invoiceSendersOf(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
): Promise<InvoiceSender[]> {
  if (adminIds.length === 0) return [];
  const rows = await db
    .selectDistinct({
      adminId: financeDossiers.adminId,
      name: financeCounterparties.name,
      nameNorm: financeCounterparties.nameNorm,
      ibans: financeCounterparties.ibans,
    })
    .from(financeDossiers)
    .innerJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        inArray(financeDossiers.adminId, [...new Set(adminIds)]),
        eq(financeDossiers.kind, 'purchase_invoice'),
        sql`${financeDossiers.status} not in ('duplicate', 'not_invoice')`,
      ),
    );
  return rows.flatMap((r) => (r.adminId ? [{ ...r, adminId: r.adminId }] : []));
}

/** The supplier a money-out payment is to, when it sends invoices: by its account, else its name. */
export function invoiceSenderFor(
  senders: readonly InvoiceSender[],
  line: Pick<BankLineRow, 'adminId' | 'amount' | 'counterpartyIban' | 'counterpartyName'>,
): InvoiceSender | null {
  if (line.amount >= 0 || isTaxOfficeLine(line)) return null;
  const iban = normalizeIban(line.counterpartyIban);
  const name = line.counterpartyName?.trim() ? normalizeCounterpartyName(line.counterpartyName) : '';
  const mine = senders.filter((s) => s.adminId === line.adminId);
  return (
    (iban ? mine.find((s) => s.ibans.includes(iban)) : undefined) ??
    (name ? mine.find((s) => s.nameNorm === name) : undefined) ??
    null
  );
}

/** A bank line as core's grouping reads it. */
export function groupable(line: BankLineRow) {
  return {
    id: line.id,
    administrationId: line.adminId,
    amount: line.amount,
    currency: line.currency,
    bookingDate: line.bookingDate,
    counterpartyName: line.counterpartyName,
    counterpartyIban: line.counterpartyIban,
    description: line.description,
  };
}

/** The body a rule gives one payment, read from its own words, or null when they don't give it (a tax's period). */
export function ruleBody(rule: BankRuleRow, line: BankLineRow, biz: SureAnswerBusiness) {
  // A salary is never answered like another payment to the same person, nor another payment like a salary.
  const salary = readSalaryMonth(line.description, line.bookingDate, line.counterpartyName) !== null;
  const ruleSalary = rule.answer.answer === 'payroll' && rule.answer.part === 'net_salary';
  if (salary !== ruleSalary) return null;
  return sameWayBody(rule.answer, sureLine(line), {
    sourceTax: ruleTax(rule.answer),
    isVatPeriod: biz.isVatPeriod,
    fiscalYearStartMonth: biz.fiscalYearStartMonth,
  });
}

/** The lines that had a booking or a draft the owner turned down before: a rule leaves them to the owner. */
export async function answeredBefore(db: Reader, lineIds: readonly string[]): Promise<Set<string>> {
  if (lineIds.length === 0) return new Set();
  const rows = await db
    .select({ bankLineId: financeProposals.bankLineId })
    .from(financeProposals)
    .where(
      and(
        inArray(financeProposals.bankLineId, [...lineIds]),
        inArray(financeProposals.status, ['posted', 'rejected']),
      ),
    );
  return new Set(rows.flatMap((r) => (r.bankLineId ? [r.bankLineId] : [])));
}

/** Everything a hint or a rule's run reads, for the businesses of some waiting lines. */
export interface PaymentFacts {
  rules: (RuleFacts & { row: BankRuleRow })[];
  last: Map<string, LastAnswer>;
  senders: InvoiceSender[];
  names: Map<string, string>;
  businesses: Map<string, SureAnswerBusiness>;
}

export async function loadPaymentFacts(
  db: Reader,
  burrowId: string,
  adminIds: readonly string[],
): Promise<PaymentFacts> {
  const ids = [...new Set(adminIds)];
  const [rules, last, senders, names, businesses] = await Promise.all([
    activeRules(db, burrowId, ids),
    lastAnswersOf(db, burrowId, ids),
    invoiceSendersOf(db, burrowId, ids),
    accountNamesOf(db, ids),
    sureAnswerBusinesses(db, ids),
  ]);
  return { rules: rules.map(ruleFactsOf), last, senders, names, businesses };
}

/**
 * The hint of each waiting line that has one: its party's last answer, an active rule's answer with why the line waits
 * for the owner, and the invoice it probably pays (when its party sends invoices and no document fits it yet).
 */
export async function paymentHints(
  db: Reader,
  burrowId: string,
  rows: readonly BankLineRow[],
  loaded?: PaymentFacts,
): Promise<Map<string, FinancePaymentHint>> {
  const out = new Map<string, FinancePaymentHint>();
  const waiting = rows.filter((r) => r.status === 'new' && r.amount !== 0);
  if (waiting.length === 0) return out;
  const adminIds = [...new Set(waiting.map((r) => r.adminId))];
  const facts = loaded ?? (await loadPaymentFacts(db, burrowId, adminIds));
  const [bounds, before, fitsByAdmin] = await Promise.all([
    postingBounds(db, adminIds),
    answeredBefore(
      db,
      waiting.map((r) => r.id),
    ),
    Promise.all(
      adminIds.map((a) =>
        answerFacts(
          db,
          burrowId,
          a,
          waiting.filter((r) => r.adminId === a),
        ),
      ),
    ),
  ]);
  const fits = new Map(fitsByAdmin.flatMap((m) => [...m]));
  for (const line of waiting) {
    const key = paymentGroupKey(groupable(line));
    const last = key ? facts.last.get(key) : undefined;
    const rule = ruleFor(facts.rules, groupable(line));
    const documentFits = fits.get(line.id)?.documentFits ?? false;
    const sender = documentFits ? null : invoiceSenderFor(facts.senders, line);
    let ruleHint: FinancePaymentHint['rule'] = null;
    if (rule) {
      const biz = facts.businesses.get(line.adminId);
      const lineBounds = bounds.get(line.adminId);
      const waits: FinancePaymentRuleWait =
        ruleWaits({
          blocked: lineBounds ? dayBlockedReason(line.bookingDate, lineBounds) : null,
          documentFits,
          amountFits: ruleAmountFits(rule.largest, line.amount),
          answerReads: biz !== undefined && ruleBody(rule.row, line, biz) !== null,
          // A payment to a supplier that sends invoices that still waits came in while it waited for its invoice: the
          // rule left it, and leaves it, to the owner.
          earlier: line.createdAt < rule.row.madeAt || before.has(line.id) || sender !== null,
        }) ?? 'answer';
      ruleHint = {
        id: rule.row.id,
        answer: rule.row.answer,
        accountName: answerAccountName(rule.row.answer, line.adminId, facts.names),
        waits,
      };
    }
    if (!last && !ruleHint && !sender) continue;
    out.set(line.id, {
      bankLineId: line.id,
      last: last
        ? {
            answer: last.answer,
            accountName: answerAccountName(last.answer, line.adminId, facts.names),
            on: last.on,
          }
        : null,
      rule: ruleHint,
      invoice: sender ? { name: sender.name.slice(0, 200), asksOn: invoiceAsksOn(line.bookingDate) } : null,
    });
  }
  return out;
}
