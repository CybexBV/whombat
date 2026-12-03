/**
 * Fixture mode's answers for a VAT return marked filed and *Keep aside for tax* (session minor 49): Holding's return
 * waits on nothing and drafts its settlement from the mock's 5a and 5b; Trading's waits on one document. A return
 * marked filed is kept until it is taken back; assessments are kept as entered. Nothing posts: the settlement stays a
 * draft, unpaid.
 */
import type {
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
  fiscalYearOf,
  fiscalYearRange,
  periodRange,
  VAT_NL_RUBRIC_COVERAGE,
} from '@whombat/core/finance';
import { RUBRIC_ROWS, TRADE, type World } from './financeFixtureWorld';

const roleCode = (world: World, adminId: string, role: string) =>
  world.accounts.find((a) => a.administrationId === adminId && a.role === role);

export function createVatFilingFixture(world: World) {
  const filed = new Map<string, VatFilingRecord>();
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

  function view(adminId: string, period: string, today: string): FinanceVatFilingView | null {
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
    return {
      administrationId: adminId,
      period,
      from,
      to,
      unavailable: filing ? null : unavailable,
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
      lateDocuments: dossier
        ? [
            {
              dossierId: dossier.id,
              counterpartyName: dossier.fields.supplier.name,
              invoiceNumber: dossier.fields.invoiceNumber,
              issueDate: addDays(to, -6),
              arrivedOn: addDays(to, 9),
              status: dossier.status,
              entryDate: null,
            },
          ]
        : [],
      filing,
      correction: null,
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
      payment: body.fiveG ? 'open' : 'nothing',
      settled: false,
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
    return {
      administrationId: adminId,
      kind,
      years: kind ? [year - 1, year, year + 1].map((y) => fiscalYearRange(y, start)) : [],
      items: (assessments.get(adminId) ?? []).filter((a) => a.kind === kind),
    };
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

  function setAside(adminId: string): FinanceSetAside {
    const owed = Math.max(0, vat('5g'));
    const items = (assessments.get(adminId) ?? []).map((a) => ({
      kind: a.kind,
      from: a.from,
      to: a.to,
      amount: a.amount,
      paid: a.paid,
      open: Math.max(0, a.amount - a.paid),
    }));
    return {
      amount: owed + items.reduce((n, a) => n + a.open, 0),
      vat: owed,
      vatRefund: 0,
      assessments: items,
    };
  }

  return { view, file, undo, taxAssessments, setAssessment, setAside };
}
