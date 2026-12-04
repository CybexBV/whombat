/**
 * What a To do row says and offers (Whombat finance.md, docs/design-handoff/finance): its kind chip, title, line, amount,
 * the buttons that answer it in the row, and the page its title and Open lead to. Worked out from one `finance.todo`
 * item, apart from the screen so it is tested on its own. Pure: the words come from the formatter it is given.
 */
import type {
  DeadlineKind,
  FinanceAdministration,
  FinanceBankLine,
  FinanceDossierSummary,
  FinanceProposal,
  FinanceTodoItem,
  PeriodKey,
} from '@whombat/core';
import { extractTaxPaymentReference, suspenseAnswerFor } from '@whombat/core/finance';
import { deadlinePeriodLabel } from './format';
import {
  bankLineNoteText,
  draftOriginSubtitle,
  draftPaidInvoice,
  lookReasonText,
  readyNoteText,
} from './lookWords';
import type { FinanceReport, FinanceSearch } from './search';

/** The kind chip at a row's left. */
export type TodoChip =
  | 'invoice'
  | 'credit'
  | 'receipt'
  | 'bank'
  | 'booking'
  | 'accountant'
  | 'document'
  | 'deadline';

/** Where a row's title and Open lead: a document's page, a tab with its address, or a business's Finance settings. */
export type TodoTarget =
  | { dossierId: string }
  | { tab: 'bank' | 'reports'; search: FinanceSearch & { report?: FinanceReport } }
  | { settingsAdminId: string };

/** A button in the row; each answers the item with one call, or opens its page. */
export type TodoAction =
  | { kind: 'pays_item'; bankLine: FinanceBankLine; relatedDossier?: FinanceDossierSummary | null }
  | { kind: 'quick_answer'; bankLine: FinanceBankLine }
  | {
      kind: 'suspense_answer';
      bankLineId: string;
      answer: 'for_accountant' | 'decide_later';
      expectedDraft: { id: string; version: number } | null;
      businessName?: string;
    }
  | { kind: 'book'; proposal: Pick<FinanceProposal, 'id' | 'version'> }
  | { kind: 'reject'; proposal: Pick<FinanceProposal, 'id' | 'version'> }
  | { kind: 'route'; dossierId: string; administrationId: string; label: string; suggested: boolean }
  | { kind: 'private'; dossierId: string }
  | { kind: 'duplicate'; dossierId: string; of: string }
  | { kind: 'not_duplicate'; dossierId: string }
  | { kind: 'ready'; dossierId: string }
  | { kind: 'propose'; bankLineId: string }
  | { kind: 'own_transfer'; bankLineId: string; expectedDraft: { id: string; version: number } | null }
  | { kind: 'ignore'; bankLineId: string }
  | { kind: 'deadline_done'; administrationId: string; deadlineKind: DeadlineKind; period: PeriodKey }
  | { kind: 'open'; target: TodoTarget };

export interface TodoRow {
  key: string;
  group: FinanceTodoItem['group'];
  chip: TodoChip;
  title: string;
  line: string;
  /** Cents in `currency`, signed as the money moved (a bank line out is negative). */
  amount: { cents: number; currency: string | null } | null;
  actions: TodoAction[];
  /** Where the title leads; null when the row has no page of its own. */
  target: TodoTarget | null;
  /** Set when this row waits on confirming how this business files VAT, so To do can link to its strip or Settings. */
  vatUnconfirmedAdminId?: string;
}

/** What the rows need from the screen: words, dates and amounts in the page's language, the businesses, a chart. */
export interface TodoContext {
  t: (key: string, values?: Record<string, string | number>) => string;
  tp?: (key: string, count: number, values?: Record<string, string | number>) => string;
  dayShort: (date: string) => string;
  money: (cents: number, currency?: string | null) => string;
  period: (key: string) => string;
  /** An exchange rate in the page's language. */
  rate?: (rate: string) => string;
  admins: readonly (Pick<FinanceAdministration, 'id' | 'name' | 'legalName' | 'baseCurrency'> & {
    officialFiler?: FinanceAdministration['officialFiler'];
    fiscalYearStartMonth?: FinanceAdministration['fiscalYearStartMonth'];
  })[];
  /** The assistant's name, for a draft it made. */
  assistant: string;
  /** An account of a business's chart by its code, once the chart is read. */
  account?: (administrationId: string, code: string) => { name: string; type: string } | null;
  /** Whether the box takes Private as the answer which business a document is for. */
  privateOn?: boolean;
  /** Whether the box speaks Finance guards (session minor 36+): false keeps the earlier subtitle. */
  guardsOn?: boolean;
  /** Whether the box offers *Pays an invoice* (session minor 37+): false hides the tap and its notes. */
  paysItemOn?: boolean;
  /** Whether the box speaks legal form, VAT filing, roles and Own transfer (session minor 39+). */
  formsOn?: boolean;
  /** Whether the box speaks quick answers and For your accountant (session minor 40+). */
  answersOn?: boolean;
  /** Whether the box speaks overdue sales invoices and tax/KVK/handover dates (FINANCE_DEADLINES_MINOR+). */
  deadlinesOn?: boolean;
}

const KIND_CHIP: Record<FinanceDossierSummary['kind'], TodoChip> = {
  purchase_invoice: 'invoice',
  sales_invoice: 'invoice',
  purchase_credit_note: 'credit',
  sales_credit_note: 'credit',
  receipt: 'receipt',
  other: 'document',
};

export function todoChip(item: FinanceTodoItem): TodoChip {
  if (item.kind === 'overdue_invoice' || item.overdueInvoice) return 'invoice';
  if (item.kind === 'deadline' || item.deadline) return 'deadline';
  if (item.difference) return 'accountant';
  if (item.dossier) return KIND_CHIP[item.dossier.kind] ?? 'document';
  if (item.bankLine) return 'bank';
  return 'booking';
}

function target(item: FinanceTodoItem): TodoTarget | null {
  if (item.overdueInvoice) {
    if (item.overdueInvoice.dossierId) return { dossierId: item.overdueInvoice.dossierId };
    return {
      tab: 'reports',
      search: { admin: item.overdueInvoice.administrationId, report: 'open' },
    };
  }
  if (item.deadline) {
    if (item.deadline.kind === 'vat') {
      return {
        tab: 'reports',
        search: { admin: item.deadline.administrationId, report: 'vat', period: item.deadline.period },
      };
    }
    if (item.deadline.kind === 'handover') {
      return {
        tab: 'reports',
        search: { admin: item.deadline.administrationId, report: 'accountant', period: item.deadline.period },
      };
    }
    return { settingsAdminId: item.deadline.administrationId };
  }
  if (item.dossier) return { dossierId: item.dossier.id };
  if (item.related?.dossier && item.kind === 'bank_line') return { dossierId: item.related.dossier.id };
  if (item.bankLine) return { tab: 'bank', search: { admin: item.bankLine.administrationId } };
  if (item.difference)
    return {
      tab: 'reports',
      search: { admin: item.difference.administrationId, report: 'compare', period: item.difference.period },
    };
  if (item.proposal)
    return { tab: 'reports', search: { admin: item.proposal.administrationId, report: 'bookings' } };
  return null;
}

function amountOf(item: FinanceTodoItem): TodoRow['amount'] {
  if (item.deadline) return null;
  if (item.overdueInvoice) return { cents: item.overdueInvoice.open, currency: item.overdueInvoice.currency };
  if (item.difference) return { cents: item.difference.ours - item.difference.theirs, currency: 'EUR' };
  if (item.dossier && item.dossier.totalGross !== null)
    return { cents: item.dossier.totalGross, currency: item.dossier.currency };
  if (item.bankLine) return { cents: item.bankLine.amount, currency: item.bankLine.currency };
  if (item.proposal) return { cents: item.proposal.lines.reduce((n, l) => n + l.debit, 0), currency: null };
  return null;
}

/** A row of To do for one item. */
export function todoRow(item: FinanceTodoItem, ctx: TodoContext): TodoRow {
  const { t } = ctx;
  const admin = (id: string | null | undefined) => ctx.admins.find((a) => a.id === id);
  const party = (line: FinanceBankLine) => line.counterpartyName ?? t('fin.bank.unknownWho');
  const lineTitle = (line: FinanceBankLine) =>
    t(line.amount < 0 ? 'fin.todo.paid' : 'fin.todo.from', { party: party(line) });
  const dossierTitle = (d: FinanceDossierSummary) =>
    [d.counterpartyName ?? t('fin.docs.unnamed'), d.invoiceNumber].filter(Boolean).join(' · ');
  const day = (date: string | null | undefined) => (date ? ctx.dayShort(date) : '');
  const open = target(item);
  const openAction: TodoAction[] = open ? [{ kind: 'open', target: open }] : [];
  const p = item.proposal;
  const title = item.dossier
    ? dossierTitle(item.dossier)
    : item.bankLine
      ? lineTitle(item.bankLine)
      : item.difference
        ? t('fin.todo.differs', { period: ctx.period(item.difference.period) })
        : (p?.description ?? '');
  const row = (line: string, actions: TodoAction[]): TodoRow => ({
    key: item.key,
    group: item.group,
    chip: todoChip(item),
    title,
    line,
    amount: amountOf(item),
    actions,
    target: open,
  });

  const plural = (key: string, count: number, values?: Record<string, string | number>) =>
    ctx.tp ? ctx.tp(key, count, values) : t(key, { count, ...values });

  if (item.kind === 'overdue_invoice' && item.overdueInvoice) {
    const inv = item.overdueInvoice;
    const invTitle = [inv.counterpartyName ?? t('fin.docs.unnamed'), inv.invoiceNumber]
      .filter(Boolean)
      .join(' · ');
    const parts = [
      plural('fin.todo.overdueLine', inv.daysOverdue, { day: day(inv.dueDate) }),
      inv.open !== inv.original
        ? t('fin.todo.overduePart', {
            open: ctx.money(inv.open, inv.currency),
            original: ctx.money(inv.original, inv.currency),
          })
        : null,
      admin(inv.administrationId)?.name,
    ].filter(Boolean);
    return {
      key: item.key,
      group: item.group,
      chip: 'invoice',
      title: invTitle,
      line: parts.join(' · '),
      amount: { cents: inv.open, currency: inv.currency },
      actions: openAction,
      target: open,
    };
  }

  if (item.kind === 'deadline' && item.deadline) {
    const dl = item.deadline;
    const biz = admin(dl.administrationId);
    const dlPeriod = deadlinePeriodLabel(dl.kind, dl.period, biz?.fiscalYearStartMonth ?? 1, ctx.period);
    const dlTitle = `${t(`fin.dl.kind.${dl.kind}`)} · ${dlPeriod}`;
    const duePart = dl.overdue
      ? plural('fin.todo.deadlineOverdue', Math.abs(dl.daysUntil), { day: day(dl.dueDate) })
      : dl.daysUntil === 0
        ? t('fin.todo.deadlineDueToday', { day: day(dl.dueDate) })
        : t('fin.todo.deadlineDue', { day: day(dl.dueDate) });
    const parts = [
      duePart,
      dl.weekend && dl.kind === 'vat' ? t('fin.todo.deadlineWeekend', { payBy: day(dl.payByDate) }) : null,
      dl.dateSource === 'notice' ? t('fin.todo.deadlineNotice') : null,
      dl.kind !== 'handover' ? t(`fin.filer.${dl.filer}`) : null,
      biz?.name,
    ].filter(Boolean);
    return {
      key: item.key,
      group: item.group,
      chip: 'deadline',
      title: dlTitle,
      line: parts.join(' · '),
      amount: null,
      actions: [
        {
          kind: 'deadline_done',
          administrationId: dl.administrationId,
          deadlineKind: dl.kind,
          period: dl.period,
        },
        ...openAction,
      ],
      target: open,
    };
  }

  // A draft: ready to book in one press, or held by its problems or live `look` reasons.
  const wordFmt = { money: ctx.money, period: ctx.period, day: ctx.dayShort, rate: ctx.rate };
  const notesOn = Boolean(ctx.paysItemOn || ctx.answersOn);
  const paymentRef = item.bankLine ? extractTaxPaymentReference(item.bankLine) : null;
  if (item.kind === 'draft' && p) {
    const paysAction: TodoAction | null =
      ctx.paysItemOn && item.bankLine?.canPaysItem
        ? { kind: 'pays_item', bankLine: item.bankLine, relatedDossier: item.related?.dossier ?? null }
        : null;
    const readyNotes =
      notesOn && p.readyNotes?.length ? p.readyNotes.map((n) => readyNoteText(n, t, wordFmt)) : [];
    if (item.group === 'look') {
      const fallbackActions = (): TodoAction[] => {
        if (!item.bankLine) return [];
        if (ctx.answersOn && item.bankLine.canAnswer) {
          return [{ kind: 'quick_answer', bankLine: item.bankLine }];
        }
        if (!ctx.formsOn) return [];
        const uneditedFallback = !p.edited && p.version === 1 && p.origin?.kind === 'fallback';
        if (!uneditedFallback) return [];
        const lineNotes = item.bankLine.notes ?? [];
        const foreign = admin(item.bankLine.administrationId)?.baseCurrency !== item.bankLine.currency;
        if (
          foreign ||
          lineNotes.some(
            (n) =>
              n.code === 'before_start' ||
              n.code === 'closed_period' ||
              n.code === 'other_business_account' ||
              n.code === 'missing_transit_role',
          )
        ) {
          return [];
        }
        return [
          {
            kind: 'own_transfer',
            bankLineId: item.bankLine.id,
            expectedDraft: { id: p.id, version: p.version },
          },
        ];
      };
      const paysActions: TodoAction[] = paysAction ? [paysAction] : [];
      // Its VAT goes in the return of the day the document arrived: the document's page asks it.
      if (item.waitsOn === 'arrival') return row(t('fin.todo.arrival'), [...paysActions, ...openAction]);
      const reasons = p.lookReasons ?? [];
      const problem = p.problems[0];
      if (problem) {
        const overpay = reasons.some((r) => r.code === 'overpayment_suspense');
        const text = overpay
          ? reasons.map((r) => lookReasonText(r, t, wordFmt)).join(' · ')
          : t('fin.todo.cantBook', { problem: t(`fin.problem.${problem}`) });
        return row([text, ...readyNotes].filter(Boolean).join(' · '), [
          ...paysActions,
          ...fallbackActions(),
          ...openAction,
        ]);
      }
      if (reasons.length > 0) {
        const reasonLine = reasons.map((r) => lookReasonText(r, t, wordFmt)).join(' · ');
        const originLine =
          ctx.answersOn && item.bankLine && p.origin?.kind === 'answer'
            ? draftOriginSubtitle(p, {
                place: 'todo',
                day: day(item.bankLine.bookingDate),
                assistant: ctx.assistant,
                accountName: item.draftAccount?.name ?? null,
                paymentReference: paymentRef,
                period: ctx.period,
                t,
              })
            : null;
        // A non-refusal note keeps Book usable; an unedited fallback bank line can also take Quick answer / Own transfer.
        const canBook = p.refuses !== true && item.checksOk !== false;
        const actions: TodoAction[] = [
          ...paysActions,
          ...(canBook ? [{ kind: 'book' as const, proposal: { id: p.id, version: p.version } }] : []),
          ...fallbackActions(),
          ...openAction,
        ];
        const built = row([originLine, reasonLine, ...readyNotes].filter(Boolean).join(' · '), actions);
        if (reasons.some((r) => r.code === 'vat_unconfirmed')) {
          built.vatUnconfirmedAdminId = p.administrationId;
        }
        return built;
      }
      return row(t('fin.todo.checkFails'), [...paysActions, ...fallbackActions(), ...openAction]);
    }
    let line: string;
    if (item.bankLine) {
      const d = day(item.bankLine.bookingDate);
      const originLine =
        ctx.guardsOn !== false
          ? draftOriginSubtitle(p, {
              place: 'todo',
              day: d,
              assistant: ctx.assistant,
              accountName: item.draftAccount?.name ?? null,
              paymentReference: paymentRef,
              period: ctx.period,
              t,
            })
          : null;
      if (originLine) {
        line = originLine;
      } else {
        const number = draftPaidInvoice(p);
        line = number
          ? t('fin.todo.paysInvoice', { day: d, number })
          : p.madeBy === 'rule'
            ? t('fin.todo.everyMonth', { day: d })
            : `${d} · ${item.bankLine.description}`;
      }
    } else if (item.dossier) {
      const accountName =
        item.draftAccount?.name ??
        p.lines
          .map((l) => ctx.account?.(p.administrationId, l.accountCode))
          .find((a) => a && (a.type === 'expense' || a.type === 'revenue'))?.name;
      line = [accountName, t('fin.todo.checksPass'), admin(p.administrationId)?.name]
        .filter(Boolean)
        .join(' · ');
    } else {
      const by =
        p.madeBy === 'person'
          ? t('fin.todo.madeBy.person')
          : p.madeBy === 'assistant'
            ? t('fin.todo.madeBy.assistant', { assistant: ctx.assistant })
            : t('fin.todo.madeBy.whombat');
      line = `${day(p.entryDate)} · ${by}`;
    }
    const fullLine = [line, ...readyNotes].filter(Boolean).join(' · ');
    return row(fullLine, [
      ...(paysAction ? [paysAction] : []),
      { kind: 'book', proposal: { id: p.id, version: p.version } },
    ]);
  }

  const q = item.question;
  if (q && item.group === 'choice' && item.dossier) {
    const d = item.dossier;
    if (q.reason === 'choose_administration') {
      const suggested = admin(item.suggestedAdministrationId);
      const line = suggested
        ? `${t('fin.q.choose_administration')} ${t('fin.todo.probably', { business: suggested.name })}`
        : t('fin.q.choose_administration');
      const routes: TodoAction[] = [...ctx.admins]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((a) => ({
          kind: 'route' as const,
          dossierId: d.id,
          administrationId: a.id,
          label: a.name,
          suggested: a.id === suggested?.id,
        }));
      // For none of the businesses: its supplier's next private invoices are left alone too.
      return row(line, ctx.privateOn ? [...routes, { kind: 'private', dossierId: d.id }] : routes);
    }
    if (q.reason === 'possible_duplicate' && item.duplicateOf) {
      const of = item.duplicateOf;
      const noNumber = !d.invoiceNumber || !of.invoiceNumber;
      return row(
        t(noNumber ? 'fin.todo.dupLineNoNumber' : 'fin.todo.dupLine', {
          day: day(of.issueDate ?? of.createdAt),
        }),
        [
          { kind: 'duplicate', dossierId: d.id, of: of.id },
          { kind: 'not_duplicate', dossierId: d.id },
        ],
      );
    }
  }
  if (q) {
    // A `paid_by_other` question answered with *For my accountant* / *Decide later* shows the owner's draft on its row.
    const payer = admin(item.bankLine?.administrationId);
    if (q.reason === 'paid_by_other' && p) {
      const d = day(item.bankLine?.bookingDate ?? p.entryDate);
      const originLine = draftOriginSubtitle(p, {
        place: 'todo',
        day: d,
        assistant: ctx.assistant,
        accountName: item.draftAccount?.name ?? null,
        paymentReference: paymentRef,
        period: ctx.period,
        t,
      });
      const reasons = (p.lookReasons ?? []).map((r) => lookReasonText(r, t, wordFmt));
      const readyNotes =
        notesOn && p.readyNotes?.length ? p.readyNotes.map((n) => readyNoteText(n, t, wordFmt)) : [];
      const bizNote = payer ? t('fin.ans.draftOnQuestion', { business: payer.name }) : null;
      const line = [originLine, bizNote, ...reasons, ...readyNotes].filter(Boolean).join(' · ');
      const canBook = p.problems.length === 0 && p.refuses !== true && item.checksOk !== false;
      const actions: TodoAction[] = [
        ...(canBook ? [{ kind: 'book' as const, proposal: { id: p.id, version: p.version } }] : []),
        { kind: 'reject', proposal: { id: p.id, version: p.version } },
        ...openAction,
      ];
      return row(line, actions);
    }
    // A question that needs its page: its reason's words, and the payment that waits for it.
    let line =
      q.reason === 'paid_by_other' && payer
        ? t('fin.q.paid_by_other.lineFrom', { business: payer.legalName })
        : t(`fin.q.${q.reason}`);
    const paidOn = item.related?.bankLine?.bookingDate;
    if (paidOn) line = `${line} · ${t('fin.todo.paymentWaits', { day: day(paidOn) })}`;
    if (q.reason === 'paid_by_other' && ctx.answersOn && item.bankLine?.paidByOtherAnswer) {
      const answerKind = suspenseAnswerFor(payer?.officialFiler ?? 'accountant');
      return row(line, [
        {
          kind: 'suspense_answer',
          bankLineId: item.bankLine.id,
          answer: answerKind,
          expectedDraft: null,
          ...(payer ? { businessName: payer.name } : {}),
        },
        ...openAction,
      ]);
    }
    return row(line, openAction);
  }
  if (item.kind === 'dossier' && item.dossier) {
    if (item.group === 'choice')
      return row(t('fin.todo.fieldsLine'), [{ kind: 'ready', dossierId: item.dossier.id }, ...openAction]);
    return row(item.dossier.status === 'error' ? t('fin.todo.unread') : t('fin.todo.checkFails'), openAction);
  }
  if (item.kind === 'bank_line' && item.bankLine) {
    const line = item.bankLine;
    const notes = line.notes ?? [];
    const beforeStart = notes.find((n) => n.code === 'before_start');
    if (beforeStart) {
      return row(
        [day(line.bookingDate), bankLineNoteText(beforeStart, line.amount, t)].filter(Boolean).join(' · '),
        [{ kind: 'ignore', bankLineId: line.id }],
      );
    }
    const closedPeriod = notes.find((n) => n.code === 'closed_period');
    if (closedPeriod) {
      return row(
        [day(line.bookingDate), bankLineNoteText(closedPeriod, line.amount, t)].filter(Boolean).join(' · '),
        openAction,
      );
    }
    const alreadyBooked = notes.find((n) => n.code === 'transfer_already_booked');
    const ownTransfer = notes.find((n) => n.code === 'own_account_transfer');
    const otherBiz = notes.find((n) => n.code === 'other_business_account');
    const missingTransit = notes.find((n) => n.code === 'missing_transit_role');
    const extraNotes = notes
      .filter((n) => {
        if (n.code === 'settled_reference' || n.code === 'batch_line') return true;
        if (n.code === 'transfer_already_booked' || n.code === 'other_business_account') return true;
        if (n.code === 'own_account_transfer') return !alreadyBooked;
        if (n.code === 'missing_transit_role') return ctx.formsOn === true;
        return false;
      })
      .map((n) => bankLineNoteText(n, line.amount, t));
    const invoice = item.related?.dossier;
    const paysAction: TodoAction | null =
      ctx.paysItemOn && line.canPaysItem
        ? { kind: 'pays_item', bankLine: line, relatedDossier: invoice ?? null }
        : null;
    if (invoice) {
      const base = t(ctx.paysItemOn ? 'fin.todo.probablyInvoicePays' : 'fin.todo.probablyInvoice', {
        day: day(line.bookingDate),
        number: invoice.invoiceNumber ?? invoice.counterpartyName ?? '',
      });
      return row([base, ...extraNotes].join(' · '), openAction);
    }
    // A line in another currency than the books' is booked at a rate, which the Bank tab asks for.
    const biz = admin(line.administrationId);
    const foreign = biz?.baseCurrency !== line.currency;
    const canOwnTransfer = Boolean(ctx.formsOn && !foreign && !otherBiz && !missingTransit);
    const ownAction: TodoAction[] = canOwnTransfer
      ? [{ kind: 'own_transfer', bankLineId: line.id, expectedDraft: null }]
      : [];
    const ignoreAction: TodoAction = { kind: 'ignore', bankLineId: line.id };
    const text =
      extraNotes.length > 0
        ? [day(line.bookingDate), ...extraNotes].filter(Boolean).join(' · ')
        : t('fin.todo.noMatch', { day: day(line.bookingDate) });
    // *Pays an invoice* comes first where the line can pay one; own-account lines never can.
    const paysActions: TodoAction[] = paysAction ? [paysAction] : [];

    // From C1 (minor 40+): quick answers + For my accountant / Decide later replace Make a booking on eligible lines.
    if (ctx.answersOn && line.canAnswer) {
      const suspenseKind = suspenseAnswerFor(biz?.officialFiler ?? 'accountant');
      const suspenseAction: TodoAction = {
        kind: 'suspense_answer',
        bankLineId: line.id,
        answer: suspenseKind,
        expectedDraft: null,
      };
      if (alreadyBooked) {
        return row(text, [ignoreAction, ...ownAction, suspenseAction]);
      }
      if (ownTransfer) {
        return row(text, [...ownAction, ignoreAction, suspenseAction]);
      }
      const quickAction: TodoAction = { kind: 'quick_answer', bankLine: line };
      return row(text, [...paysActions, quickAction, suspenseAction, ignoreAction]);
    }

    const proposeAction: TodoAction[] = foreign ? openAction : [{ kind: 'propose', bankLineId: line.id }];
    if (alreadyBooked) {
      return row(text, [ignoreAction, ...ownAction, ...paysActions, ...proposeAction]);
    }
    if (ownTransfer) {
      return row(text, [...ownAction, ignoreAction, ...paysActions, ...proposeAction]);
    }
    return row(text, [...paysActions, ...proposeAction, ...ownAction, ignoreAction]);
  }
  if (item.difference) {
    const d = item.difference;
    const what = t(`fin.todo.diff.${d.scope}`, { key: d.key });
    const line = [
      t('fin.todo.diffLine', { what, difference: ctx.money(d.ours - d.theirs, 'EUR') }),
      admin(d.administrationId)?.name,
    ]
      .filter(Boolean)
      .join(' · ');
    return row(line, openAction);
  }
  return row('', openAction);
}
