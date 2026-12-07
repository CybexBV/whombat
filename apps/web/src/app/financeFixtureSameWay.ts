/**
 * The obvious bank answer and the same answer for the rest in fixture mode: Holding's VAT payments to the tax office, a
 * payroll tax payment and a salary no payroll run covers, and money from its savings account outside Finance (behind
 * `localStorage['whombat:fixture-finance-same-way']`, so the seeded world's other screens stay as they are),
 * each bank line's sure answer for To do as the box reads it (core's own readings), the offer after one answer and the
 * owner's yes. The references are made up, with a fitting check digit.
 */
import type {
  FinanceBankAnswerBody,
  FinanceBankLine,
  FinanceSameWay,
  FinanceSureAnswer,
} from '@whombat/core';
import {
  addMonths,
  betalingskenmerkCheckDigit,
  DUTCH_TAX_OFFICE_IBANS,
  monthOf,
  readBankLineTax,
  type SureAnswerCan,
  sameParty,
  sameWayAnswerOf,
  sameWayBody,
  sureAnswerFor,
  sureAnswerReading,
} from '@whombat/core/finance';
import { fixtureApplyBankAnswer, fixtureCanAnswer } from './financeFixtureAnswers';
import { addDocument, HOLD, type World } from './financeFixtureWorld';

/** The switch for the tax office payments: `localStorage['whombat:fixture-finance-same-way']`. */
export const FINANCE_SAME_WAY_FIXTURE_KEY = 'whombat:fixture-finance-same-way';

/** Whether the switch is on. */
export function financeSameWaySeeded(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_SAME_WAY_FIXTURE_KEY) === '1';
  } catch {
    // Storage may be shut: off.
    return false;
  }
}

/** A made-up VAT return reference for a quarter (`2026-Q2`): VAT, the year's last digit, its period code. */
function vatReference(quarter: string): string {
  const code = 18 + 3 * Number(quarter.slice(6));
  const fifteen = `123456781${quarter.slice(3, 4)}00${code}0`;
  return `${betalingskenmerkCheckDigit(fifteen)}${fifteen}`;
}

/** A made-up payroll tax return reference for a month (`2026-06`): payroll tax, the year's last digit, the month. */
function payrollReference(month: string): string {
  const fifteen = `123456786${month.slice(3, 4)}01${month.slice(5, 7)}0`;
  return `${betalingskenmerkCheckDigit(fifteen)}${fifteen}`;
}

/** The quarter before `quarter` (`2026-Q1` → `2025-Q4`). */
function quarterBefore(quarter: string): string {
  const year = Number(quarter.slice(0, 4));
  const n = Number(quarter.slice(6));
  return n === 1 ? `${year - 1}-Q4` : `${year}-Q${n - 1}`;
}

/**
 * Holding catches up on its last three quarters' VAT in the first month its books are open, as a new business
 * paying its first returns at once might, and pays that month's payroll tax with its salaries before the month ends,
 * with no payroll run in Whombat: four payments to the tax office, a salary, and money from its savings account, on a
 * statement of their own.
 */
export function seedSameWay(world: World): void {
  const admin = world.admins.find((a) => a.id === HOLD);
  const bank = world.banks.find((b) => b.administrationId === HOLD);
  if (!admin || !bank) return;
  const closed = world.closed[HOLD];
  const open = closed ? addMonths(closed, 1) : monthOf(new Date().toISOString().slice(0, 10));
  const year = open.slice(0, 4);
  // The last quarter that ended before the open month, and the two before it.
  const last = quarterBefore(`${year}-Q${Math.floor((Number(open.slice(5)) - 1) / 3) + 1}`);
  const quarters = [quarterBefore(quarterBefore(last)), quarterBefore(last), last];
  const tax = { name: 'Belastingdienst', iban: DUTCH_TAX_OFFICE_IBANS[0] ?? null };
  const rows = [
    ...quarters.map((quarter, i) => ({
      day: `${open}-${['05', '06', '28'][i]}`,
      description: vatReference(quarter),
      amount: [-412_300, -386_950, -401_120][i] as number,
      ...tax,
    })),
    { day: `${open}-24`, description: payrollReference(open), amount: -186_420, ...tax },
    {
      day: `${open}-24`,
      description: `Salaris ${open.slice(5)}-${year}`,
      amount: -320_000,
      name: 'Sam Jansen',
      iban: 'NL20INGB0001234567',
    },
    // Its savings account, which isn't in Finance: the bank names it by the product, without its number.
    {
      day: `${open}-03`,
      description: 'Overboeking',
      amount: 1_000_000,
      name: 'Zakelijke spaarrekening',
      iban: null,
    },
  ].sort((a, b) => a.day.localeCompare(b.day));
  const statementId = 'fsm_fxsameway';
  const documentId = addDocument(world, `statement-tax-${open}.xml`, 'application/xml', 'upload', null);
  world.statements.push({
    id: statementId,
    administrationId: HOLD,
    bankAccountId: bank.id,
    documentId,
    statementRef: `TAX-${open}`,
    fromDate: rows[0]?.day ?? admin.startDate,
    toDate: rows[rows.length - 1]?.day ?? admin.startDate,
    openingBalance: 2_500_000,
    closingBalance: 2_500_000 + rows.reduce((s, r) => s + r.amount, 0),
    currency: 'EUR',
    balanced: true,
    lineCount: rows.length,
    linesInFile: rows.length,
    gap: null,
  });
  rows.forEach((r, i) => {
    world.lines.push({
      id: `fbn_fxsameway${i}`,
      administrationId: HOLD,
      bankAccountId: bank.id,
      statementId,
      bookingDate: r.day,
      valueDate: r.day,
      amount: r.amount,
      currency: 'EUR',
      counterpartyName: r.name,
      counterpartyIban: r.iban,
      description: r.description,
      endToEndId: null,
      status: 'new',
      proposalId: null,
    });
  });
}

const isQuarter = (period: string) => /^\d{4}-Q[1-4]$/.test(period);

/** A line's sure answer as the box gives it to To do: the answer its own words make sure of, when it can be drafted. */
export function fixtureSureAnswer(world: World, l: FinanceBankLine): FinanceSureAnswer | null {
  if (l.status !== 'new' || l.proposalId || !fixtureCanAnswer(world, l)) return null;
  const admin = world.admins.find((a) => a.id === l.administrationId);
  if (!admin) return null;
  const ibans = (own: boolean) =>
    new Set(world.banks.filter((b) => (b.administrationId === admin.id) === own).map((b) => b.iban));
  const reading = sureAnswerReading(l, {
    isVatPeriod: isQuarter,
    formKind: admin.formKind ?? null,
    ownAccount: {
      name: admin.name,
      legalName: admin.legalName,
      formKind: admin.formKind ?? null,
      ownIbans: ibans(true),
      otherBusinessIbans: ibans(false),
    },
  });
  const has = (role: string) =>
    world.accounts.some((a) => a.administrationId === admin.id && a.role === role);
  // The fixture world runs no payroll in Whombat: its salaries are the accountant's.
  const can: SureAnswerCan = {
    vat: has('vat_settlement'),
    vpb: has('vpb_payable'),
    payrollTax: false,
    netSalary: false,
    payrollInWhombat: false,
    ownTransfer: has('transit'),
    suspense: has('suspense'),
    officialFiler: admin.officialFiler,
    fiscalYearStartMonth: admin.fiscalYearStartMonth,
  };
  return sureAnswerFor(reading, can);
}

/** The other lines of an answered line's party that may take its answer, oldest first. */
function candidates(
  world: World,
  source: FinanceBankLine,
  answer: NonNullable<ReturnType<typeof sameWayAnswerOf>>,
) {
  const sourceTax = readBankLineTax(source, isQuarter)?.tax ?? null;
  const ctx = { sourceTax, isVatPeriod: isQuarter, fiscalYearStartMonth: 1 };
  return world.lines
    .filter(
      (l) =>
        l.id !== source.id &&
        l.administrationId === source.administrationId &&
        l.status === 'new' &&
        !l.proposalId &&
        Math.sign(l.amount) === Math.sign(source.amount) &&
        sameParty(source, l) &&
        fixtureCanAnswer(world, l),
    )
    .sort((a, b) => a.bookingDate.localeCompare(b.bookingDate))
    .flatMap((l) => {
      const body = sameWayBody(answer, l, ctx);
      return body ? [{ line: l, body }] : [];
    });
}

/** The offer an answer's reply carries, when others of that party may take it. */
export function fixtureSameWayOffer(
  world: World,
  bankLineId: string,
  body: FinanceBankAnswerBody,
): { sameWay?: FinanceSameWay } {
  const source = world.lines.find((l) => l.id === bankLineId);
  const answer = sameWayAnswerOf(body);
  if (!source || !answer) return {};
  const all = candidates(world, source, answer);
  if (all.length === 0) return {};
  return {
    sameWay: {
      bankLineId: source.id,
      name: source.counterpartyName,
      answer,
      tax: readBankLineTax(source, isQuarter)?.tax ?? null,
      bankLineIds: all.map((c) => c.line.id),
      waiting: all.length,
    },
  };
}

/** The owner's yes: each listed line that still fits answered as alone, each with its own period. */
export function fixtureAnswerSameWay(
  world: World,
  bankLineId: string,
  b: { answer: NonNullable<ReturnType<typeof sameWayAnswerOf>>; bankLineIds: string[] },
) {
  const source = world.lines.find((l) => l.id === bankLineId);
  if (source?.status !== 'proposed') return null;
  const listed = new Set(b.bankLineIds);
  let done = 0;
  for (const c of candidates(world, source, b.answer).filter((x) => listed.has(x.line.id))) {
    if (fixtureApplyBankAnswer(world, c.line.id, c.body).status === 200) done++;
  }
  return { done, refused: [], left: 0 };
}
