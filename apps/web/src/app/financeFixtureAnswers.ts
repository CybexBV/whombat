/**
 * Quick answers and "For your accountant" report in fixture mode (release C1).
 * Kept in its own file so `financeFixtures.ts` stays well under the file-size cap.
 *
 * i18n-ignore-file: fixture mode data.
 */
import type {
  AccountantReportItem,
  AccountRole,
  BankAnswerChoice,
  DraftOrigin,
  FinanceAccount,
  FinanceAccountantReport,
  FinanceAdministration,
  FinanceBankAnswerBody,
  FinanceBankAnswers,
  FinanceBankLine,
  FinanceProposal,
  PayrollPart,
} from '@whombat/core';
import {
  applyVatSchemeChange,
  type ChartTemplateId,
  chartTemplate,
  choiceAccountIn,
  costAnswerAccounts,
  currentAccountLimitForYear,
  currentAccountLimitTriggerCents,
  defaultPayrollPeriod,
  extractTaxPaymentReference,
  formatFiscalYearLabel,
  isTaxOfficeIban,
  likelyCostOf,
  monthOf,
  normalizeIban,
  orderBankAnswers,
  paymentPartyKind,
  payrollMonthChoices,
  rangeIncludesKor,
  rolesFor,
  suspenseAnswerFor,
  suspenseTaxDescription,
  templateAccountsToAdd,
  templateForForm,
  vatAnswerPeriodChoices,
  vatFilingForScheme,
  vatSchemeOfFiling,
  vatSchemeOn,
  vpbFiscalYearChoices,
} from '@whombat/core/finance';
import { addProposal, line, openQuestions, type World } from './financeFixtureWorld';

export function fixtureCanAnswer(world: World, l: FinanceBankLine): boolean {
  if ((l.status !== 'new' && l.status !== 'proposed') || l.amount === 0) return false;
  const admin = world.admins.find((a) => a.id === l.administrationId);
  if (!admin || l.currency.toUpperCase() !== admin.baseCurrency.toUpperCase()) return false;
  if (l.bookingDate < admin.startDate) return false;
  const closed = world.closed[admin.id];
  if (closed && monthOf(l.bookingDate) <= closed) return false;
  if (openQuestions(world).some((q) => q.bankLineId === l.id)) return false;
  if (l.status === 'new' && !l.proposalId) return true;
  const p = l.proposalId ? world.proposals.find((x) => x.id === l.proposalId && x.status === 'draft') : null;
  if (!p || p.edited || p.version !== 1) return false;
  return p.origin?.kind === 'fallback';
}

function findRoleAccount(world: World, adminId: string, role: AccountRole) {
  const matches = world.accounts.filter((a) => a.administrationId === adminId && a.role === role);
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

export function fixtureBankAnswers(world: World, bankLineId: string): FinanceBankAnswers | null {
  const l = world.lines.find((x) => x.id === bankLineId);
  if (!l) return null;
  const admin = world.admins.find((a) => a.id === l.administrationId);
  if (!admin) return null;
  const lineIban = normalizeIban(l.counterpartyIban);
  const isOwnAccount = Boolean(
    lineIban &&
      world.banks.some(
        (b) =>
          b.administrationId === admin.id && b.id !== l.bankAccountId && normalizeIban(b.iban) === lineIban,
      ),
  );
  const isOtherBusiness = Boolean(
    lineIban &&
      !isOwnAccount &&
      world.banks.some((b) => b.administrationId !== admin.id && normalizeIban(b.iban) === lineIban),
  );
  const isTaxOffice = isTaxOfficeIban(l.counterpartyIban);
  const p = l.proposalId ? world.proposals.find((x) => x.id === l.proposalId && x.status === 'draft') : null;
  const currentDraft = p ? { id: p.id, version: p.version } : null;
  const paidByOther = openQuestions(world).find((q) => q.bankLineId === l.id && q.reason === 'paid_by_other');

  const today = new Date().toISOString().slice(0, 10);
  const skipped = new Set(admin.skippedRoles ?? []);
  const ordered = paidByOther
    ? [suspenseAnswerFor(admin.officialFiler)]
    : orderBankAnswers({
        amount: l.amount,
        formKind: admin.formKind ?? null,
        officialFiler: admin.officialFiler,
        isOwnAccount,
        isOtherBusiness,
        isTaxOffice,
        hasPayroll: l.amount < 0,
        vat5gMatched: false,
        payrollRoomMatched: false,
        costAnswers: true,
        // The fixtures keep no party's usual account: the list and the name tell.
        party: paymentPartyKind(l, false),
      });
  const costAccounts = costAnswerAccounts(
    world.accounts.filter((a) => a.administrationId === admin.id),
    l.bookingDate,
  );
  const likely = likelyCostOf(l);
  const costGuess = likely ? choiceAccountIn(costAccounts, likely) : null;

  const choices: BankAnswerChoice[] = ordered.flatMap((ans): BankAnswerChoice[] => {
    switch (ans) {
      case 'own_transfer': {
        const acc = findRoleAccount(world, admin.id, 'transit');
        return [
          {
            answer: 'own_transfer',
            available: acc !== null,
            missingRole: acc ? null : 'transit',
            skippedRole: !acc && skipped.has('transit'),
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
          },
        ];
      }
      case 'vat': {
        const acc = findRoleAccount(world, admin.id, 'vat_settlement');
        const periods = vatAnswerPeriodChoices(today, admin.vatPeriod, admin.startDate);
        return [
          {
            answer: 'vat',
            available: acc !== null,
            missingRole: acc ? null : 'vat_settlement',
            skippedRole: !acc && skipped.has('vat_settlement'),
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
            defaultPeriod: periods[0] ?? `${today.slice(0, 4)}-Q1`,
            periods,
            matched5g: false,
            matched5gAmount: null,
          },
        ];
      }
      case 'vpb': {
        const acc = findRoleAccount(world, admin.id, 'vpb_payable');
        const fiscalYears = vpbFiscalYearChoices(today, admin.fiscalYearStartMonth, admin.startDate);
        return [
          {
            answer: 'vpb',
            available: acc !== null,
            missingRole: acc ? null : 'vpb_payable',
            skippedRole: !acc && skipped.has('vpb_payable'),
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
            defaultFiscalYear: fiscalYears[0] ?? {
              from: `${today.slice(0, 4)}-01-01`,
              to: `${today.slice(0, 4)}-12-31`,
            },
            fiscalYears,
          },
        ];
      }
      case 'payroll': {
        const periods = payrollMonthChoices(l.bookingDate);
        const parts = (['net_salary', 'payroll_tax', 'pension'] as const).map((part) => {
          const code = part === 'net_salary' ? '1750' : part === 'payroll_tax' ? '1760' : '1770';
          const acc = world.accounts.find((a) => a.administrationId === admin.id && a.code === code) ?? null;
          return {
            part,
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
            room: acc ? Math.abs(l.amount) : 0,
            roundingAllowed: part === 'payroll_tax',
            canTap: acc !== null,
            disabledReason: acc ? null : ('no_account' as const),
            draftRunPeriod: null,
            defaultPeriod: defaultPayrollPeriod(l.bookingDate, part),
            periods,
            matched: false,
          };
        });
        return [
          {
            answer: 'payroll',
            available: parts.some((x) => x.canTap),
            parts,
            defaultPart: parts.find((x) => x.canTap)?.part ?? 'net_salary',
          },
        ];
      }
      case 'money_to_you': {
        const acc = findRoleAccount(world, admin.id, 'private_withdrawals');
        return [
          {
            answer: 'money_to_you',
            available: acc !== null,
            missingRole: acc ? null : 'private_withdrawals',
            skippedRole: !acc && skipped.has('private_withdrawals'),
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
          },
        ];
      }
      case 'money_from_you': {
        const acc = findRoleAccount(world, admin.id, 'private_deposits');
        return [
          {
            answer: 'money_from_you',
            available: acc !== null,
            missingRole: acc ? null : 'private_deposits',
            skippedRole: !acc && skipped.has('private_deposits'),
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
          },
        ];
      }
      case 'current_account': {
        const acc = findRoleAccount(world, admin.id, 'current_account');
        const before = 1_240_000;
        const after = before - l.amount;
        const year = Number(l.bookingDate.slice(0, 4));
        const limit = currentAccountLimitForYear(year);
        return [
          {
            answer: 'current_account',
            available: acc !== null,
            missingRole: acc ? null : 'current_account',
            skippedRole: !acc && skipped.has('current_account'),
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
            balanceBefore: acc ? before : null,
            balanceAfter: acc ? after : null,
            interestNote: acc !== null && Math.abs(after) > 1_750_000,
            limitWarning:
              acc !== null && after > before && after > currentAccountLimitTriggerCents(year) ? limit : null,
          },
        ];
      }
      case 'for_accountant':
      case 'decide_later': {
        const acc = findRoleAccount(world, admin.id, 'suspense');
        return [
          {
            answer: ans,
            available: acc !== null,
            missingRole: acc ? null : 'suspense',
            skippedRole: !acc && skipped.has('suspense'),
            accountCode: acc?.code ?? null,
            accountName: acc?.name ?? null,
          },
        ];
      }
      case 'receipt_lost':
      case 'no_receipt_kind': {
        // Whombat's guess from its list of suppliers, else the fixtures' lean: office costs.
        const usual = costGuess ?? costAccounts.find((a) => a.code === '4200') ?? null;
        return [
          {
            answer: ans,
            available: costAccounts.length > 0,
            accountCode: usual?.code ?? null,
            accountName: usual?.name ?? null,
            accounts: costAccounts.map((a) => ({ code: a.code, name: a.name })),
          },
        ];
      }
      default:
        return [];
    }
  });

  // Money in from someone who is neither the business itself nor the tax office: a customer's payment whose invoice
  // isn't in Whombat, or a supplier's refund, first.
  const moneyIn: BankAnswerChoice[] =
    l.amount > 0 && !paidByOther && !isOwnAccount && !isOtherBusiness && !isTaxOffice
      ? [
          { answer: 'customer_paid', available: true, accountName: 'Turnover' },
          {
            answer: 'supplier_refund',
            available: costAccounts.length > 0,
            accountCode: null,
            accountName: null,
            accounts: costAccounts.map((a) => ({ code: a.code, name: a.name })),
          },
        ]
      : [];

  return {
    bankLineId: l.id,
    administrationId: admin.id,
    administrationName: admin.name,
    currency: l.currency,
    amount: l.amount,
    bookingDate: l.bookingDate,
    formKind: admin.formKind ?? null,
    vatFiling: admin.vatFiling ?? null,
    officialFiler: admin.officialFiler,
    isTaxOffice,
    isOwnAccount,
    paymentReference: extractTaxPaymentReference(l),
    currentDraft,
    hasUnbookedDocument: false,
    paidByOtherQuestionId: paidByOther?.id ?? null,
    choices: [...moneyIn, ...choices],
  };
}

const PAYROLL_LABEL: Record<PayrollPart, string> = {
  net_salary: 'Net salary',
  payroll_tax: 'Payroll tax',
  pension: 'Pension',
};

export function fixtureApplyBankAnswer(
  world: World,
  bankLineId: string,
  b: FinanceBankAnswerBody,
):
  | { status: 200; data: { line: FinanceBankLine; proposal: FinanceProposal } }
  | { status: 404; error: string }
  | { status: 409; error: string; current?: unknown } {
  const l = world.lines.find((x) => x.id === bankLineId);
  if (!l) return { status: 404, error: 'not_found' };
  const current = l.proposalId ? (world.proposals.find((x) => x.id === l.proposalId) ?? null) : null;
  const currentDraft = current?.status === 'draft' ? current : null;
  if (b.expectedDraft === null && currentDraft !== null)
    return { status: 409, error: 'stale', current: { line: l, proposal: currentDraft } };
  if (
    b.expectedDraft !== null &&
    (!currentDraft ||
      currentDraft.id !== b.expectedDraft.id ||
      currentDraft.version !== b.expectedDraft.version)
  ) {
    return { status: 409, error: 'stale', current: { line: l, proposal: currentDraft } };
  }

  let counterCode: string | null = null;
  let description = `${l.counterpartyName ?? ''} · ${l.description}`;
  let origin: DraftOrigin;

  switch (b.answer) {
    case 'own_transfer':
      counterCode = findRoleAccount(world, l.administrationId, 'transit')?.code ?? null;
      origin = { kind: 'answer', answer: 'own_transfer' };
      break;
    case 'vat':
      counterCode = findRoleAccount(world, l.administrationId, 'vat_settlement')?.code ?? null;
      description = `VAT · ${b.vatPeriod}`;
      origin = { kind: 'answer', answer: 'vat', vatPeriod: b.vatPeriod };
      break;
    case 'vpb':
      counterCode = findRoleAccount(world, l.administrationId, 'vpb_payable')?.code ?? null;
      description = `Corporate tax (VPB) · ${formatFiscalYearLabel(b.fiscalYear)}`;
      origin = { kind: 'answer', answer: 'vpb', fiscalYear: b.fiscalYear };
      break;
    case 'payroll': {
      const code = b.part === 'net_salary' ? '1750' : b.part === 'payroll_tax' ? '1760' : '1770';
      counterCode =
        world.accounts.find((a) => a.administrationId === l.administrationId && a.code === code)?.code ??
        null;
      description = `${PAYROLL_LABEL[b.part]} · ${b.period}`;
      origin = { kind: 'answer', answer: 'payroll', payroll: { part: b.part, period: b.period } };
      break;
    }
    case 'money_to_you':
      counterCode = findRoleAccount(world, l.administrationId, 'private_withdrawals')?.code ?? null;
      description = isTaxOfficeIban(l.counterpartyIban) ? 'Money to you · personal tax' : 'Money to you';
      origin = { kind: 'answer', answer: 'money_to_you' };
      break;
    case 'money_from_you':
      counterCode = findRoleAccount(world, l.administrationId, 'private_deposits')?.code ?? null;
      description = isTaxOfficeIban(l.counterpartyIban) ? 'Money from you · personal tax' : 'Money from you';
      origin = { kind: 'answer', answer: 'money_from_you' };
      break;
    case 'current_account':
      counterCode = findRoleAccount(world, l.administrationId, 'current_account')?.code ?? null;
      description = isTaxOfficeIban(l.counterpartyIban)
        ? 'Current account · personal tax'
        : 'Current account';
      origin = { kind: 'answer', answer: 'current_account' };
      break;
    case 'for_accountant':
    case 'decide_later':
      counterCode = findRoleAccount(world, l.administrationId, 'suspense')?.code ?? '1990';
      // As the box drafts it: a tax the accountant books by its tax and period, never its reference.
      description = suspenseTaxDescription(l) ?? description;
      origin = { kind: 'answer', answer: b.answer };
      break;
    case 'receipt_lost':
    case 'no_receipt_kind':
    case 'supplier_refund':
      counterCode = b.accountCode ?? '4200';
      origin = { kind: 'answer', answer: b.answer };
      break;
    case 'customer_paid':
      // Turnover at the rate named, or left open for the accountant when the owner doesn't know it.
      counterCode =
        b.vatRate === 'unknown'
          ? (findRoleAccount(world, l.administrationId, 'suspense')?.code ?? '1990')
          : '8000';
      origin = { kind: 'answer', answer: 'customer_paid', vatRate: b.vatRate };
      break;
  }

  if (!counterCode) return { status: 409, error: 'missing_role' };
  if (currentDraft) {
    currentDraft.status = 'rejected';
    currentDraft.version += 1;
  }
  const bankAcc = world.banks.find((x) => x.id === l.bankAccountId)?.accountCode ?? '1100';
  const proposal = addProposal(world, l.administrationId, 'bank', l.bookingDate, description.slice(0, 200), [
    { ...line(bankAcc, l.amount, 'none'), bankLineId: l.id },
    line(counterCode, -l.amount, 'none'),
  ]);
  proposal.bankLineId = l.id;
  proposal.madeBy = 'person';
  proposal.origin = origin;
  l.status = 'proposed';
  l.proposalId = proposal.id;
  return { status: 200, data: { line: l, proposal } };
}

export function fixtureAccountantReport(
  world: World,
  adminId: string,
  from: string,
  to: string,
): FinanceAccountantReport | null {
  const admin = world.admins.find((a) => a.id === adminId);
  if (!admin) return null;
  const items: AccountantReportItem[] = [];
  const accountsByCode = new Map(
    world.accounts.filter((a) => a.administrationId === admin.id).map((a) => [a.code, a]),
  );
  for (const e of world.entries) {
    if (e.administrationId !== admin.id || e.reversesEntryId || e.entryDate < from || e.entryDate > to)
      continue;
    const bankEntryLine = e.lines.find((x) => x.bankLineId != null) ?? null;
    for (const ln of e.lines) {
      const acc = accountsByCode.get(ln.accountCode);
      if (acc?.role === 'suspense') {
        items.push({
          kind: 'suspense_open',
          entryId: e.id,
          entryNumber: e.number,
          entryDate: e.entryDate,
          bankLineId: ln.bankLineId ?? null,
          accountCode: acc.code,
          accountName: acc.name,
          debit: ln.debit,
          credit: ln.credit,
          counterpartyName: null,
          description: e.description,
          answer: 'for_accountant',
          isFallback: false,
        });
      } else if (
        bankEntryLine &&
        ln.bankLineId == null &&
        (acc?.role === 'private_withdrawals' || acc?.role === 'private_deposits')
      ) {
        const direction: 'to_you' | 'from_you' = ln.debit > ln.credit ? 'to_you' : 'from_you';
        items.push({
          kind: 'private_movement',
          entryId: e.id,
          entryNumber: e.number,
          entryDate: e.entryDate,
          bankLineId: bankEntryLine.bankLineId ?? null,
          accountCode: acc.code,
          accountName: acc.name,
          direction,
          debit: ln.debit,
          credit: ln.credit,
          description: e.description,
        });
      }
    }
  }
  for (const s of world.statements) {
    const ba = world.banks.find((b) => b.id === s.bankAccountId && b.administrationId === admin.id);
    if (!ba || !s.gap || s.fromDate < from || s.fromDate > to) continue;
    items.push({
      kind: 'statement_gap',
      bankAccountId: ba.id,
      bankAccountName: ba.name,
      statementId: s.id,
      after: s.gap.after,
      fromDate: s.fromDate,
      gap: s.gap.amount,
    });
  }
  // Include a clean illustrative suspense & tax item on the seeded world when entries don't already have one.
  if (items.length === 0) {
    const firstEntry = world.entries.find((e) => e.administrationId === admin.id && !e.reversesEntryId);
    if (firstEntry) {
      items.push({
        kind: 'tax_answer',
        entryId: firstEntry.id,
        entryNumber: firstEntry.number,
        entryDate: to,
        bankLineId: null,
        accountCode: '1540',
        accountName: 'BTW afdracht',
        tax: 'vat',
        vatPeriod: `${to.slice(0, 4)}-Q1`,
        fiscalYear: null,
        debit: 145_000,
        credit: 0,
        maskedReference: '•••• 4812',
        description: `VAT · ${to.slice(0, 4)}-Q1`,
      });
    }
  }
  return {
    administrationId: admin.id,
    from,
    to,
    currency: admin.baseCurrency,
    formKind: admin.formKind ?? null,
    vatFiling: admin.vatFiling ?? null,
    officialFiler: admin.officialFiler,
    suspenseZeroHint: false,
    suspensePairedByAmount: false,
    korTurnoverNote: rangeIncludesKor(admin.vatSchemes, from, to, admin.vatFiling),
    items,
  };
}

/** Applies a chart template in fixture mode (respecting `rolesFor(admin.formKind)`). */
export function fixtureApplyChartTemplate(
  world: World,
  admin: FinanceAdministration,
  templateId?: string,
): FinanceAccount[] {
  const id: ChartTemplateId =
    templateId === 'nl_eenmanszaak' || templateId === 'nl_small_business'
      ? templateId
      : templateForForm(admin.formKind ?? null);
  const existing = world.accounts.filter((x) => x.administrationId === admin.id);
  const toAdd = templateAccountsToAdd(existing, chartTemplate(id), new Set(rolesFor(admin.formKind ?? null)));
  const added: FinanceAccount[] = [];
  for (const acc of toAdd) {
    const row: FinanceAccount = {
      id: `fac_fx${world.next++}`,
      administrationId: admin.id,
      code: acc.code,
      name: acc.name,
      type: acc.type,
      rgsCode: null,
      defaultVatCode: acc.defaultVatCode,
      role: acc.role,
      activeFrom: null,
      activeUntil: null,
    };
    world.accounts.push(row);
    added.push(row);
  }
  return added;
}

/** Syncs `vatSchemes` and `vatFiling` when fixture mode updates an administration. */
export function syncFixtureAdminVatSchemes(
  a: World['admins'][number],
  changes: Partial<World['admins'][number]>,
  prevFiling: World['admins'][number]['vatFiling'],
  effectiveFrom: string | undefined,
  day: string,
): void {
  if (changes.vatSchemes) {
    const active = vatSchemeOn(changes.vatSchemes, day, a.vatFiling) ?? 'standard';
    a.vatFiling = vatFilingForScheme(active, a.vatFiling ?? null);
  } else if (changes.vatFiling) {
    const nextScheme = vatSchemeOfFiling(changes.vatFiling);
    if (nextScheme) {
      a.vatSchemes = applyVatSchemeChange(a.vatSchemes ?? [], {
        startDate: a.startDate,
        nextScheme,
        effectiveFrom: effectiveFrom ?? a.startDate,
        previousFiling: prevFiling ?? null,
      });
    }
  }
}
