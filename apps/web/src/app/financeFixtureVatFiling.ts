/**
 * Fixture mode's answers for a VAT return marked filed and *Keep aside for tax* (session minor 72): Holding's return
 * waits on nothing and drafts its settlement from the mock's 5a and 5b; Trading's waits on one document. A return
 * marked filed is kept until it is taken back; assessments are kept as entered, and their years stay listed. Nothing
 * posts: the settlement stays a draft, unpaid. Each business's first purchase invoice arrived after its quarter: its page
 * asks the day it arrived until the owner says it. Holding's energy bill came by mail before Finance kept the mailbox's
 * date, which it still looks up; its possible copy's mail is gone from the mailbox, so its page asks with no day filled in.
 * Neither mail's own date is known, so their pages say the day Whombat saved them.
 */
import type {
  FinanceDossierArrival,
  FinanceDossierArrivalSetBody,
  FinanceSetAside,
  FinanceTaxAssessment,
  FinanceTaxAssessmentSetBody,
  FinanceTaxAssessments,
  FinanceVatFileBody,
  FinanceVatFilingView,
  VatFilingRecord,
  VatRubricRow,
} from '@whombat/core';
import {
  addDays,
  estimateTax,
  fiscalYearOf,
  fiscalYearRange,
  periodRange,
  VAT_NL_RUBRIC_COVERAGE,
} from '@whombat/core/finance';
import { fixturePeriodReadiness } from './financeFixtureMoneyPicture';
import { RUBRIC_ROWS, TRADE, type World } from './financeFixtureWorld';

/** Holding's energy bill, whose mail's own date Finance still looks up. */
const LOOKING_UP = 'fds_fxenergy';
/** Holding's possible copy, whose mail is gone from the mailbox. */
const MAIL_GONE = 'fds_fxdup';

const roleCode = (world: World, adminId: string, role: string) =>
  world.accounts.find((a) => a.administrationId === adminId && a.role === role);

export function createVatFilingFixture(world: World) {
  for (const id of [LOOKING_UP, MAIL_GONE]) {
    const document = world.dossiers.find((d) => d.id === id)?.documents[0]?.document;
    if (document) document.mailedAt = null;
  }
  const filed = new Map<string, VatFilingRecord>();
  const arrived = new Map<string, string>();
  const assessments = new Map<string, FinanceTaxAssessment[]>();
  const vat = (rubric: VatRubricRow['rubric']) => RUBRIC_ROWS.find((r) => r[0] === rubric)?.[2] ?? 0;
  const fiveG = () => Math.floor(vat('5a') / 100) * 100 - Math.ceil(vat('5b') / 100) * 100;

  function previewLines(adminId: string) {
    const line = (role: string, debit: number, credit: number, part: 'vat' | 'settlement') => {
      const a = roleCode(world, adminId, role);
      return a ? [{ accountCode: a.code, accountName: a.name, debit, credit, part }] : [];
    };
    return [
      ...line('vat_payable', vat('5a'), 0, 'vat'),
      ...line('vat_receivable', 0, vat('5b'), 'vat'),
      ...line('vat_settlement', 0, fiveG(), 'settlement'),
    ];
  }

  function view(
    adminId: string,
    period: string,
    today: string,
    /** The VAT return's lines to decide, so the checklist counts what the return shows. */
    toReview?: number,
    /** The VAT return's bookings whose VAT is a guess, so the checklist says the return's count. */
    vatGuesses?: number,
  ): FinanceVatFilingView | null {
    const admin = world.admins.find((a) => a.id === adminId);
    if (!admin) return null;
    const { from, to } = periodRange(period);
    const filing = filed.get(`${adminId}|${period}`) ?? null;
    const unavailable =
      admin.baseCurrency !== 'EUR'
        ? 'not_eur'
        : admin.vatCashScheme
          ? 'cash_scheme'
          : to >= today
            ? 'not_ended'
            : null;
    const lines = previewLines(adminId);
    const dossier = world.dossiers.find(
      (d) => d.administrationId === adminId && d.kind === 'purchase_invoice',
    );
    // The same invoice whose page asks the day it arrived: asked here too until the owner gives it.
    const said = dossier ? (arrived.get(dossier.id) ?? null) : null;
    const late = dossier && (said === null || said > to) ? dossier : null;
    return {
      administrationId: adminId,
      period,
      from,
      to,
      unavailable: filing ? null : unavailable,
      // The asked period and those marked filed: the picker adds them to the cadence's own.
      periods: [
        ...new Set([
          period,
          ...[...filed.keys()]
            .filter((k) => k.startsWith(`${adminId}|`))
            .map((k) => k.slice(adminId.length + 1)),
        ]),
      ],
      blocks: adminId === TRADE ? [{ kind: 'documents', count: 1 }] : [],
      fiveG: vat('5g'),
      fiveGWhole: fiveG(),
      reference5g: null,
      figuresKey: `fx-${adminId}-${period}`,
      checkYourself: RUBRIC_ROWS.filter(
        ([rubric, base, v]) => VAT_NL_RUBRIC_COVERAGE[rubric] === 'partial' && (base || v),
      ).map(([rubric]) => rubric),
      accountantItems: 2,
      openingBalance: null,
      handSettlements: [],
      settlementDay: to,
      preview: lines.length >= 2 ? { kind: 'lines', lines, rounding: 0, difference: 0 } : { kind: 'nothing' },
      lateDocuments: late
        ? [
            {
              dossierId: late.id,
              counterpartyName: late.fields.supplier.name,
              invoiceNumber: late.fields.invoiceNumber,
              issueDate: addDays(to, -6),
              arrivedOn: said ?? addDays(to, 9),
              asked: said === null,
              status: late.status,
              entryDate: said,
            },
          ]
        : [],
      filing,
      correction: null,
      ...(admin.baseCurrency === 'EUR'
        ? {
            readiness: fixturePeriodReadiness(world, admin, period, {
              filed: filing !== null,
              ...(toReview !== undefined ? { toReview } : {}),
              ...(vatGuesses !== undefined ? { vatGuesses } : {}),
            }),
          }
        : {}),
    };
  }

  function file(body: FinanceVatFileBody): { settlementProposalId: null } {
    const { to } = periodRange(body.period);
    filed.set(`${body.administrationId}|${body.period}`, {
      filedOn: body.filedOn,
      filedBy: body.filedBy,
      fiveG: body.fiveG,
      computedFiveG: fiveG(),
      manual: body.manual,
      rubrics: [],
      cutoffEntryNumber: world.entries.length,
      recordedAt: new Date().toISOString(),
      settlement: {
        state: 'draft',
        proposalId: null,
        entryId: null,
        entryDate: to,
        lines: previewLines(body.administrationId),
      },
      paid: 0,
      payment: body.fiveG === null ? 'unknown' : body.fiveG ? 'open' : 'nothing',
      settled: false,
      quietAccounts: (body.quietAccounts ?? []).map((id) => ({
        bankAccountId: id,
        bankAccountName: world.banks.find((b) => b.id === id)?.name ?? 'Bank',
        lastDay: null,
      })),
    });
    return { settlementProposalId: null };
  }

  function undo(adminId: string, period: string): boolean {
    return filed.delete(`${adminId}|${period}`);
  }

  function taxAssessments(adminId: string, today: string): FinanceTaxAssessments | null {
    const admin = world.admins.find((a) => a.id === adminId);
    if (!admin) return null;
    const kind = admin.formKind === 'bv' ? 'vpb' : admin.formKind === 'eenmanszaak' ? 'income_tax' : null;
    const start = kind === 'vpb' ? admin.fiscalYearStartMonth : 1;
    const year = fiscalYearOf(today, start);
    const items = (assessments.get(adminId) ?? []).filter((a) => a.kind === kind);
    const years = kind ? [year - 1, year, year + 1].map((y) => fiscalYearRange(y, start)) : [];
    for (const a of items) if (!years.some((y) => y.from === a.from)) years.push({ from: a.from, to: a.to });
    years.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    return { administrationId: adminId, kind, years, items };
  }

  function setAssessment(body: FinanceTaxAssessmentSetBody, today: string): FinanceTaxAssessments | null {
    const rest = (assessments.get(body.administrationId) ?? []).filter(
      (a) => !(a.kind === body.kind && a.from === body.from),
    );
    if (body.amount !== null)
      rest.push({
        kind: body.kind,
        from: body.from,
        to: body.to,
        amount: body.amount,
        paid: body.paid ?? 0,
        paidFromBooks: body.kind === 'vpb',
      });
    assessments.set(body.administrationId, rest);
    return taxAssessments(body.administrationId, today);
  }

  function setAside(
    adminId: string,
    options?: {
      vat5g?: number;
      result?: number;
      beforeCorporateTax?: boolean;
      today?: string;
    },
  ): FinanceSetAside {
    const admin = world.admins.find((a) => a.id === adminId);
    const stoppedBeforeBooks = Boolean(admin?.endedOn && admin.endedOn < admin.startDate);
    // Per-business VAT: Example Trading claims VAT back (−€214), never borrowing Holding's €1,361.
    const netVat = options?.vat5g ?? (adminId === TRADE ? -21400 : vat('5g'));
    const owed = stoppedBeforeBooks ? 0 : Math.max(0, netVat);
    const vatRefund = stoppedBeforeBooks ? 0 : Math.max(0, -netVat);
    const saved = assessments.get(adminId) ?? [];
    const items = saved.map((a) => ({
      kind: a.kind,
      from: a.from,
      to: a.to,
      amount: a.amount,
      paid: a.paid,
      open: Math.max(0, a.amount - a.paid),
    }));
    let estimate: FinanceSetAside['estimate'] = null;
    if (admin && options?.result !== undefined && options.today) {
      const taxKind =
        admin.formKind === 'bv' ? 'vpb' : admin.formKind === 'eenmanszaak' ? 'income_tax' : null;
      if (taxKind) {
        const startMonth = taxKind === 'vpb' ? admin.fiscalYearStartMonth : 1;
        const yearRange = fiscalYearRange(fiscalYearOf(options.today, startMonth), startMonth);
        const hasCurrent = saved.some((a) => a.kind === taxKind && a.from === yearRange.from);
        estimate = estimateTax({
          formKind: admin.formKind ?? null,
          currency: admin.baseCurrency,
          from: yearRange.from,
          to: yearRange.to,
          resultCents: options.result,
          beforeCorporateTax: options.beforeCorporateTax,
          hasAssessmentForCurrentYear: hasCurrent,
          paidCents: 0,
          stoppedBeforeBooks,
        });
      }
    }
    return {
      amount: owed + items.reduce((n, a) => n + a.open, 0) + (estimate?.amount ?? 0),
      vat: owed,
      vatRefund,
      assessments: items,
      estimate,
    };
  }

  function isFiled(adminId: string, period: string): boolean {
    return filed.has(`${adminId}|${period}`);
  }

  /** The day a purchase invoice arrived: the first of each business's came in after its quarter and asks. */
  function arrival(dossierId: string, today: string): FinanceDossierArrival | null {
    const d = world.dossiers.find((x) => x.id === dossierId);
    if (!d) return null;
    const issueDate = d.fields.issueDate;
    const late = world.dossiers.find(
      (x) => x.administrationId === d.administrationId && x.kind === 'purchase_invoice',
    );
    if (d.kind !== 'purchase_invoice' || !issueDate || !d.administrationId)
      return {
        dossierId,
        applies: false,
        state: 'unknown',
        arrivedOn: null,
        suggested: null,
        byOwner: false,
        periodEnd: null,
        bookingDay: null,
      };
    const periodEnd = periodRange(
      `${issueDate.slice(0, 4)}-Q${Math.ceil(Number(issueDate.slice(5, 7)) / 3)}`,
    ).to;
    const said = arrived.get(dossierId) ?? null;
    // The energy bill's mail: Finance still looks up when it came in, and asks nothing until the owner gives the day.
    if (dossierId === LOOKING_UP && said === null)
      return {
        dossierId,
        applies: true,
        state: 'looking_up',
        arrivedOn: null,
        suggested: null,
        byOwner: false,
        periodEnd,
        bookingDay: null,
      };
    // The possible copy's mail left the mailbox: asked, with nothing that says the day.
    if (dossierId === MAIL_GONE && said === null)
      return {
        dossierId,
        applies: true,
        state: 'ask',
        arrivedOn: null,
        suggested: null,
        byOwner: false,
        periodEnd,
        bookingDay: null,
      };
    const stored = late?.id === dossierId ? addDays(periodEnd, 9) : issueDate;
    const day = said ?? (late?.id === dossierId ? null : stored);
    const state = day === null ? 'ask' : day > periodEnd ? 'late' : 'on_time';
    return {
      dossierId,
      applies: true,
      state,
      arrivedOn: day,
      suggested: day === null ? (stored > today ? today : stored) : null,
      byOwner: said !== null,
      periodEnd,
      bookingDay: day === null ? null : state === 'late' ? day : issueDate,
    };
  }

  /** What an unbooked purchase invoice's draft waits on: the day asked on its page, or the mailbox's date looked up. */
  function hold(dossierId: string, today: string): 'arrival' | 'arrival_lookup' | null {
    const d = world.dossiers.find((x) => x.id === dossierId);
    if (!d || d.status === 'booked') return null;
    const state = arrival(dossierId, today)?.state;
    return state === 'ask' ? 'arrival' : state === 'looking_up' ? 'arrival_lookup' : null;
  }

  function setArrival(body: FinanceDossierArrivalSetBody, today: string): FinanceDossierArrival | null {
    arrived.set(body.dossierId, body.arrivedOn);
    return arrival(body.dossierId, today);
  }

  return { view, file, undo, isFiled, taxAssessments, setAssessment, setAside, arrival, setArrival, hold };
}
