/**
 * To do and the overview's figures in fixture mode (Whombat finance.md), read from the fixture world
 * (`financeFixtureWorld.ts`), placed by the same rules the box uses (core's `finance/todo.ts`).
 *
 * i18n-ignore-file: the fixture world's own made-up documents, like packages/fixtures.
 */
import type {
  FinanceBankLine,
  FinanceBusinessFigures,
  FinanceDeadlineReminder,
  FinanceDossier,
  FinanceDossierSummary,
  FinanceOverdueInvoice,
  FinanceProposal,
  FinanceTodoBeforeStart,
  FinanceTodoCounts,
  FinanceTodoItem,
  FinanceTodoPair,
  FinanceTodoStrip,
  OpenItem,
  TodoGroup,
} from '@whombat/core';
import {
  deadlineTodoKey,
  fiscalYearOf,
  fiscalYearRange,
  isNoVatScheme,
  isOverdueSalesInvoice,
  overdueInvoiceTodoKey,
  paymentPairs,
  periodRange,
  placeTodo,
  profitAndLoss,
  standardVatDueDate,
  stripRolesFor,
  type TodoPlace,
  vatPeriodOf,
  vatReturnAppliesForPeriod,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { fixtureAccountantTodo } from './financeFixtureAccountant';
import { fixtureCanAnswer } from './financeFixtureAnswers';
import { type FixtureBankLinks, fixtureTodoLinks } from './financeFixtureBankLink';
import type { FixtureDeadlinesStore } from './financeFixtureDeadlines';
import { fixtureSuggestedRate } from './financeFixtureFx';
import { fixtureSureAnswer } from './financeFixtureSameWay';
import { fixtureStandingAsks } from './financeFixtureStanding';
import { type FixtureSupplierCards, fixtureSupplierCardsAnswer } from './financeFixtureSupplierChoice';
import { fixtureWhoFrom } from './financeFixtureSupplierHint';
import {
  type FixtureSetupDismissals,
  fixtureInPeriod,
  fixtureNeeds,
  fixtureTodoTop,
} from './financeFixtureTodoTop';
import {
  comparisonRows,
  fixtureArrivalHold,
  fixtureHeldDraft,
  openQuestions,
  summary,
  TRADE,
  trialBalance,
  type World,
} from './financeFixtureWorld';
import { fixtureYearEndTodo } from './financeFixtureYearEnd';

function item(group: TodoGroup, key: string, fields: Partial<FinanceTodoItem>): FinanceTodoItem {
  return {
    key,
    group,
    kind: 'question',
    administrationId: null,
    date: null,
    question: null,
    dossier: null,
    bankLine: null,
    proposal: null,
    difference: null,
    checksOk: null,
    suggestedAdministrationId: null,
    duplicateOf: null,
    related: null,
    ...fields,
  };
}

const settled = (d: FinanceDossier) =>
  ['booked', 'not_invoice', 'duplicate'].includes(d.status) || d.setAside === true;

/** Whether a draft was made by Whombat's rules and never edited by the owner or assistant. */
export const isUntouchedRuleDraft = (p: FinanceProposal | undefined): boolean =>
  !!p && p.status === 'draft' && p.madeBy === 'rule' && !p.edited && p.version === 1;

/** Waiting dossiers dated before their business's `startDate` that group under Before your books start. */
export function fixtureBeforeStartDossiers(world: World, adminId?: string): FinanceDossier[] {
  const adminById = new Map(world.admins.map((a) => [a.id, a]));
  return world.dossiers.filter((d) => {
    if (settled(d) || !d.administrationId) return false;
    if (adminId && d.administrationId !== adminId) return false;
    const admin = adminById.get(d.administrationId);
    if (!admin || !d.fields.issueDate || d.fields.issueDate >= admin.startDate) return false;
    if (d.status === 'proposed' || d.proposalId) {
      const draft = world.proposals.find((p) => p.dossierId === d.id && p.status === 'draft');
      if (draft && !isUntouchedRuleDraft(draft)) return false;
    }
    return true;
  });
}

function fixtureBeforeStartGroups(world: World, only: string | null): FinanceTodoBeforeStart[] {
  const byAdmin = new Map<string, FinanceDossier[]>();
  for (const d of fixtureBeforeStartDossiers(world, only ?? undefined)) {
    if (!d.administrationId) continue;
    const list = byAdmin.get(d.administrationId) ?? [];
    list.push(d);
    byAdmin.set(d.administrationId, list);
  }
  const out: FinanceTodoBeforeStart[] = [];
  for (const a of world.admins) {
    const list = byAdmin.get(a.id);
    if (!list?.length) continue;
    list.sort(
      (x, y) =>
        (x.fields.issueDate ?? '').localeCompare(y.fields.issueDate ?? '') || x.id.localeCompare(y.id),
    );
    out.push({
      administrationId: a.id,
      startDate: a.startDate,
      count: list.length,
      dossiers: list.slice(0, 100).map(summary),
    });
  }
  return out;
}

/** The dossier a bank line pays: the same business and amount, its number in the line's words or its supplier's name. */
function dossierFor(world: World, line: FinanceBankLine): FinanceDossier | null {
  // A document from before the books is never booked, so no payment waits for it.
  const start = world.admins.find((a) => a.id === line.administrationId)?.startDate;
  const found = world.dossiers.filter(
    (d) =>
      d.administrationId === line.administrationId &&
      !settled(d) &&
      !(start && d.fields.issueDate && d.fields.issueDate < start) &&
      d.fields.totalGross === Math.abs(line.amount) &&
      ((d.fields.invoiceNumber && line.description.includes(d.fields.invoiceNumber)) ||
        (line.counterpartyName !== null && d.fields.supplier.name === line.counterpartyName)),
  );
  return found.length === 1 ? (found[0] as FinanceDossier) : null;
}

/** The bank line that would pay a dossier, by the same rule from the other side. */
function lineFor(world: World, d: FinanceDossier): FinanceBankLine | null {
  const found = world.lines.filter((l) => l.status === 'new' && dossierFor(world, l)?.id === d.id);
  return found.length === 1 ? (found[0] as FinanceBankLine) : null;
}

/** Whether a fixture bank line offers *Pays an invoice* (mirrors the server's eligibility rule). */
export function fixtureCanPaysItem(world: World, l: FinanceBankLine): boolean {
  if ((l.status !== 'new' && l.status !== 'proposed') || l.amount === 0) return false;
  const admin = world.admins.find((a) => a.id === l.administrationId);
  if (!admin || l.currency.toUpperCase() !== admin.baseCurrency.toUpperCase()) return false;
  if (l.bookingDate < admin.startDate) return false;
  if (openQuestions(world).some((q) => q.bankLineId === l.id)) return false;
  const ownIbans = world.banks
    .filter((b) => b.administrationId === l.administrationId && b.id !== l.bankAccountId)
    .map((b) => b.iban.replace(/\s+/g, '').toUpperCase());
  const lineIban = l.counterpartyIban?.replace(/\s+/g, '').toUpperCase();
  if (lineIban && ownIbans.includes(lineIban)) return false;
  if (l.status === 'new' && !l.proposalId) return true;
  const p = l.proposalId ? world.proposals.find((x) => x.id === l.proposalId && x.status === 'draft') : null;
  if (!p || p.edited || p.version !== 1) return false;
  return p.origin?.kind === 'fallback' || p.origin?.kind === 'answer';
}

/**
 * The waiting payments and the invoices not booked yet that fit each other only, as the box pairs them (core's
 * `paymentPairs`); the fixture world's booked invoices aren't weighed.
 */
function fixturePairs(world: World) {
  const asked = new Set(openQuestions(world).flatMap((q) => (q.bankLineId ? [q.bankLineId] : [])));
  const waiting = world.lines.filter(
    (l) => l.status === 'new' && !l.proposalId && !asked.has(l.id) && fixtureCanPaysItem(world, l),
  );
  return paymentPairs(
    waiting,
    world.dossiers
      .filter((d) => ['needs_review', 'ready', 'proposed'].includes(d.status) && !d.setAside)
      .map((d) => ({
        id: d.id,
        administrationId: d.administrationId,
        kind: d.kind,
        amount: d.fields.totalGross,
        currency: d.fields.currency,
        date: d.fields.issueDate ?? d.createdAt.slice(0, 10),
        counterpartyId: d.counterpartyId,
        counterpartyName: d.kind.startsWith('sales_') ? d.fields.buyer.name : d.fields.supplier.name,
        counterpartyIbans: [],
        invoiceNumber: d.fields.invoiceNumber,
        paymentReference: d.fields.paymentReference,
      })),
  );
}

/**
 * Everything that waits, one item per subject, in To do's order: the box's own placing (core's `placeTodo`) over the
 * fixture world, with each item's objects filled in as the box fills them. A payment that waits only for its invoice
 * waits under that invoice's row, except in the bank lines' own list (`paymentsUnderInvoice` false) and beside a filter
 * (`shows`) that leaves the invoice out.
 */
export function todoItems(
  world: World,
  today = new Date().toISOString().slice(0, 10),
  deadlines?: FixtureDeadlinesStore,
  paymentsUnderInvoice = true,
  excludeDossierIds?: ReadonlySet<string>,
  shows?: (place: TodoPlace) => boolean,
): FinanceTodoItem[] {
  const excluded = excludeDossierIds ?? new Set<string>();
  const questions = openQuestions(world).filter((q) => !q.dossierId || !excluded.has(q.dossierId));
  const differences = world.admins.flatMap((a) =>
    comparisonRows(world, a.id).flatMap((row) =>
      row.status === 'open' && row.differenceId
        ? [
            {
              id: row.differenceId,
              administrationId: a.id,
              period: vatPeriodOf(today, 'quarter'),
              scope: row.scope,
              key: row.key,
              ours: row.ours ?? 0,
              theirs: row.theirs ?? 0,
              status: 'open' as const,
              explanation: null,
              explainedAt: null,
            },
          ]
        : [],
    ),
  );
  const relatedDossierOf = new Map(
    world.lines.flatMap((l) => {
      const d = l.status === 'new' && !l.proposalId ? dossierFor(world, l) : null;
      return d ? [[l.id, d.id] as const] : [];
    }),
  );
  const overdueByKey = new Map<string, FinanceOverdueInvoice>();
  const overdueInputs: Array<{
    administrationId: string;
    itemRef: string;
    dossierId: string | null;
    dueDate: string;
  }> = [];
  const deadlineByKey = new Map<string, FinanceDeadlineReminder>();
  const deadlineInputs: Array<{
    administrationId: string;
    kind: FinanceDeadlineReminder['kind'];
    period: string;
    dueDate: string;
  }> = [];
  if (deadlines) {
    for (const a of world.admins) {
      for (const inv of deadlines.overdueSalesFor(a.id, today)) {
        overdueByKey.set(overdueInvoiceTodoKey(a.id, inv.itemRef, inv.dossierId), inv);
        overdueInputs.push({
          administrationId: a.id,
          itemRef: inv.itemRef,
          dossierId: inv.dossierId,
          dueDate: inv.dueDate,
        });
      }
      for (const rem of deadlines.remindersFor(a.id, today)) {
        deadlineByKey.set(deadlineTodoKey(a.id, rem.kind, rem.period), rem);
        deadlineInputs.push({
          administrationId: a.id,
          kind: rem.kind,
          period: rem.period,
          dueDate: rem.dueDate,
        });
      }
    }
  }
  const endedByAdmin = new Map(world.admins.map((a) => [a.id, a.endedOn ?? null]));
  const openLines = world.lines.filter((l) => {
    const end = endedByAdmin.get(l.administrationId);
    return !end || l.bookingDate <= end;
  });
  // A booked invoice asking how it was paid, its one payment waiting under its row.
  const asks = fixtureStandingAsks(world).filter((a) => !excluded.has(a.facts.dossierId));
  const askOf = new Map(asks.map((a) => [a.facts.key, a]));
  const placed = placeTodo({
    questions,
    dossiers: world.dossiers
      .filter((d) => !excluded.has(d.id))
      .map((d) => ({
        id: d.id,
        administrationId: d.administrationId,
        status: d.status,
        issueDate: d.fields.issueDate,
        createdAt: d.createdAt,
        checksOk: d.checks.every((c) => c.ok),
        problem: !!d.problem,
        setAside: d.setAside,
      })),
    drafts: world.proposals
      .filter((p) => !p.dossierId || !excluded.has(p.dossierId))
      .map((p) => fixtureHeldDraft(world, p)),
    bankLines: openLines,
    differences,
    overdueInvoices: overdueInputs,
    deadlines: deadlineInputs,
    relatedDossierOf,
    paymentsUnderInvoice,
    itemAsks: asks.map((a) => a.facts),
    shows,
  });
  const pairs = fixturePairs(world);
  const readyDraftOf = new Map(
    placed.items.flatMap((i) =>
      i.kind === 'draft' && i.group === 'ready' && i.dossierId && i.proposalId && !i.bankLineId
        ? [[i.dossierId, i.proposalId] as const]
        : [],
    ),
  );
  // A ready invoice draft and its one payment, booked in one tap; on the payment's row too.
  const pairOf = (place: (typeof placed.items)[number]): FinanceTodoPair | null => {
    const dossierId =
      place.kind === 'draft' && place.group === 'ready' && !place.bankLineId
        ? place.dossierId
        : place.kind === 'bank_line' && place.bankLineId
          ? (pairs.invoiceOf.get(place.bankLineId) ?? null)
          : null;
    const lineId = dossierId ? pairs.paymentOf.get(dossierId) : undefined;
    const draft = dossierId ? world.proposals.find((x) => x.id === readyDraftOf.get(dossierId)) : undefined;
    const dossier = world.dossiers.find((x) => x.id === dossierId);
    const payment = world.lines.find((l) => l.id === lineId);
    if (!draft || !dossier || !payment) return null;
    return {
      bankLine: payment,
      dossier: summary(dossier),
      proposal: { id: draft.id, version: draft.version },
      item: null,
    };
  };
  return placed.items.map((place) => {
    const q = questions.find((x) => x.id === place.questionId) ?? null;
    const d = world.dossiers.find((x) => x.id === place.dossierId);
    const line = world.lines.find((l) => l.id === place.bankLineId) ?? null;
    const found = world.proposals.find((x) => x.id === place.proposalId) ?? null;
    // A draft held for its invoice's arrival is refused, and To do says what it waits on.
    const p = found ? fixtureHeldDraft(world, found) : null;
    const waitsOn = found ? fixtureArrivalHold(world, found) : null;
    const relatedDossier = place.relatedDossierId
      ? world.dossiers.find((x) => x.id === place.relatedDossierId)
      : undefined;
    const paidBy = d && place.kind === 'question' ? lineFor(world, d) : null;
    const asked = place.kind === 'item' ? askOf.get(place.key) : undefined;
    const pair = asked && place.paymentsHere ? asked.pair : pairOf(place);
    // “Which business?” names the business whose account paid it.
    const payerLine =
      q?.reason === 'choose_administration' && d
        ? world.lines.find((l) => l.id === pairs.paymentOf.get(d.id))
        : undefined;
    // A payment of an invoice says which: the fixtures read it from the line's words, as the box reads its lines.
    const paid =
      p && line && !p.invoiceNumber
        ? world.dossiers.find((x) => x.fields.invoiceNumber === line.description)
        : undefined;
    const proposal = p && paid ? { ...p, invoiceNumber: paid.fields.invoiceNumber } : p;
    const draftAccount = (() => {
      if (!proposal) return null;
      const chart = world.accounts.filter((a) => a.administrationId === proposal.administrationId);
      const byCode = new Map(chart.map((a) => [a.code, a]));
      const primary = proposal.lines
        .map((l) => (l.placeholder ? undefined : byCode.get(l.accountCode)))
        .find((a) => a && (a.type === 'expense' || a.type === 'revenue'));
      if (primary) return { code: primary.code, name: primary.name };
      const other = proposal.lines
        .map((l) => (l.placeholder ? undefined : byCode.get(l.accountCode)))
        .find((a) => a && a.role !== 'bank');
      return other ? { code: other.code, name: other.name } : null;
    })();
    // The answer a bank line's own words make sure of, as To do's first button.
    const sure = line ? fixtureSureAnswer(world, line) : null;
    return item(place.group, place.key, {
      kind: place.kind,
      administrationId: place.administrationId,
      date: place.date,
      question: q,
      dossier: d ? summary(d) : null,
      bankLine: line
        ? { ...line, canPaysItem: fixtureCanPaysItem(world, line), canAnswer: fixtureCanAnswer(world, line) }
        : null,
      ...(sure ? { sureAnswer: sure } : {}),
      proposal,
      difference: differences.find((x) => x.id === place.differenceId) ?? null,
      checksOk: d ? d.checks.every((c) => c.ok) : null,
      draftAccount,
      // The fixture's lean: Example Print's invoices went to Trading before.
      suggestedAdministrationId: payerLine
        ? payerLine.administrationId
        : q?.reason === 'choose_administration' && d?.fields.supplier.name === 'Example Print B.V.'
          ? TRADE
          : null,
      // The copy it may be: the one booked before it (a made-up dossier in the fixtures).
      duplicateOf:
        q?.reason === 'possible_duplicate' && d
          ? ({
              ...summary(d),
              id: `${d.id}first`,
              status: 'booked',
              openQuestions: 0,
              openReason: null,
            } satisfies FinanceDossierSummary)
          : null,
      related: relatedDossier
        ? { dossier: summary(relatedDossier), bankLine: null }
        : paidBy
          ? { dossier: null, bankLine: paidBy }
          : null,
      ...(pair ? { pair } : {}),
      ...(asked ? { itemAsk: asked.ask } : {}),
      ...(() => {
        const who = q?.reason === 'check_fields' && d ? fixtureWhoFrom(world, d) : null;
        return who ? { whoFrom: who } : {};
      })(),
      ...(place.paymentsHere ? { paymentsHere: place.paymentsHere } : {}),
      ...(waitsOn ? { waitsOn } : {}),
      ...(payerLine
        ? { paidFrom: { administrationId: payerLine.administrationId, bankLine: payerLine } }
        : {}),
      ...(place.kind === 'overdue_invoice' ? { overdueInvoice: overdueByKey.get(place.key) ?? null } : {}),
      ...(place.kind === 'deadline' ? { deadline: deadlineByKey.get(place.key) ?? null } : {}),
      ...(() => {
        if (place.kind !== 'dossier' || !d || d.status !== 'ready') return {};
        const admin = world.admins.find((a) => a.id === d.administrationId);
        if (!admin || !d.fields.currency || d.fields.currency === admin.baseCurrency) return {};
        const suggested = fixtureSuggestedRate(d, admin, world.lines);
        return {
          noDraftReason: {
            code: 'fx_rate' as const,
            currency: d.fields.currency,
            baseCurrency: admin.baseCurrency,
            wantsEcb: d.kind !== 'receipt',
          },
          ...(suggested ? { suggestedRate: suggested } : {}),
        };
      })(),
    });
  });
}

/** To do's answer for a query: one business or staging, one group, a page after the cursor (`p<n>`). */
export function todoAnswer(
  world: World,
  query: URLSearchParams,
  today: string,
  deadlines?: FixtureDeadlinesStore,
  links?: FixtureBankLinks,
  suppliers?: FixtureSupplierCards,
  dismissed: FixtureSetupDismissals = new Map(),
  grouped: ReadonlySet<string> = new Set(),
) {
  const only = query.get('administrationId');
  const staging = query.get('staging') === 'true' || query.get('staging') === '1';
  const group = query.get('group');
  const reasonFilter = query.get('reason');
  const onlyFilter = query.get('only');
  const period = query.get('period');
  const beforeStart = !staging && !reasonFilter ? fixtureBeforeStartGroups(world, only) : [];
  const excludedBeforeStart = new Set(
    beforeStart.flatMap((g) => fixtureBeforeStartDossiers(world, g.administrationId).map((d) => d.id)),
  );
  // The accountant's findings wait beside everything, not beside a return's period.
  const itemsIn = (shows?: (place: TodoPlace) => boolean) =>
    [
      ...todoItems(world, today, deadlines, onlyFilter !== 'bank', excludedBeforeStart, shows),
      ...(shows ? [] : fixtureAccountantTodo(world)),
    ].filter((i) => (!only || i.administrationId === only) && (!staging || i.administrationId === null));
  const scoped = itemsIn();
  // Beside the filter to a period, a payment waits under its invoice only when the period holds the invoice.
  const scopedIn = (p: string) => itemsIn(fixtureInPeriod(world, p));
  // A “Which business?” group's card stands for its questions (`grouped`, beside every business) where it shows: beside
  // everything or that question's own filter, not beside one kind of row or a return's period.
  const inGroup = (i: FinanceTodoItem) =>
    !only && i.question?.reason === 'choose_administration' && !!i.dossier && grouped.has(i.dossier.id);
  const standIn = !onlyFilter && !period && (!reasonFilter || reasonFilter === 'choose_administration');
  const focused = period && query.get('individual') === 'true';
  const counted = (focused ? scopedIn(period) : scoped).filter((i) => !(standIn && inGroup(i)));
  const counts: FinanceTodoCounts = {
    ready: counted.filter((i) => i.group === 'ready').length,
    choice: counted.filter((i) => i.group === 'choice').length,
    look: counted.filter((i) => i.group === 'look').length,
    reading: world.dossiers.filter(
      (d) =>
        d.status === 'new' &&
        d.problem === null &&
        (!only || d.administrationId === only) &&
        (!staging || d.administrationId === null),
    ).length,
  };
  const needs = fixtureNeeds(world, period);
  const rows = (period ? scopedIn(period) : scoped).filter(
    (i) =>
      !(standIn && inGroup(i)) &&
      (!group || i.group === group) &&
      needs(i) &&
      (!onlyFilter ||
        (onlyFilter === 'bank' && i.bankLine !== null && i.question === null) ||
        (onlyFilter === 'overdue' && i.kind === 'overdue_invoice') ||
        (onlyFilter === 'deadlines' && i.kind === 'deadline')),
  );
  const limit = Number(query.get('limit') ?? 50);
  const start = Number(query.get('cursor')?.replace('p', '') ?? 0);
  const strips: FinanceTodoStrip[] = staging
    ? []
    : world.admins
        .filter((a) => !only || a.id === only)
        .filter((a) =>
          scoped.some((i) => i.administrationId === a.id && (i.kind === 'bank_line' || i.kind === 'draft')),
        )
        .flatMap((a): FinanceTodoStrip[] => {
          const needsForm = !a.formKind || !a.vatFiling;
          const chart = world.accounts.filter((x) => x.administrationId === a.id);
          const assigned = new Set(chart.flatMap((x) => (x.role ? [x.role] : [])));
          const skipped = new Set(a.skippedRoles ?? []);
          const missingRoles = needsForm
            ? []
            : stripRolesFor(a.formKind ?? null).filter((r) => !assigned.has(r) && !skipped.has(r));
          if (!needsForm && missingRoles.length === 0) return [];
          const bankMappedCodes = world.banks
            .filter((b) => b.administrationId === a.id)
            .map((b) => b.accountCode);
          return [
            {
              administrationId: a.id,
              name: a.name,
              needsForm,
              vatHeldCount: scoped.filter(
                (i) =>
                  i.administrationId === a.id &&
                  i.proposal?.lookReasons?.some((r) => r.code === 'vat_unconfirmed'),
              ).length,
              missingRoles,
              rolesReady: true,
              vatBlockedCodes: [],
              bankMappedCodes,
            },
          ];
        });
  return {
    items: rows.slice(start, start + limit),
    nextCursor: start + limit < rows.length ? `p${start + limit}` : null,
    counts,
    ...(focused ? {} : { strips, yearEnd: fixtureYearEndTodo(world, only, staging, today) }),
    // Documents from before the books book in none of its returns: not beside the filter to one.
    ...(beforeStart.length > 0 && !period ? { beforeStart } : {}),
    // A bank link that needs the owner, on the first page of a business's or every business's list.
    ...(!focused && links && !staging && start === 0 ? { bankLinks: fixtureTodoLinks(links, only) } : {}),
    // Suppliers waiting for one plain choice, on the first page too. The fixture world keeps no invoices behind a card,
    // so none books in a period: beside the filter to one there are none.
    ...(suppliers && start === 0
      ? { supplierCards: period ? [] : fixtureSupplierCardsAnswer(suppliers, only, staging) }
      : {}),
    // What is missing from the books and the next VAT returns, on the first page too.
    ...(!focused && !staging && start === 0
      ? fixtureTodoTop(world, scopedIn, only, today, dismissed, deadlines, links)
      : {}),
  };
}

/**
 * One business's figures from the fixture world: the bank from its latest statements, the result from its journal
 * this fiscal year, the VAT and what is owed from the fixtures' own VAT return and open items (`vat5g`, `items`).
 */
export function businessFigures(
  world: World,
  adminId: string,
  today: string,
  answers: {
    vat5g: number;
    toReview: number;
    items: readonly OpenItem[];
    deadlines?: FixtureDeadlinesStore;
  },
): FinanceBusinessFigures | null {
  const a = world.admins.find((x) => x.id === adminId);
  if (!a) return null;
  const banks = world.banks.filter((b) => b.administrationId === a.id && b.currency === a.baseCurrency);
  const latest = banks.flatMap((b) => {
    const s = world.statements
      .filter((x) => x.bankAccountId === b.id)
      .sort((x, y) => y.toDate.localeCompare(x.toDate))[0];
    return s ? [s] : [];
  });
  const gaps = latest.filter((s) => s.gap && (!a.endedOn || s.toDate <= a.endedOn));
  const stopped = Boolean(a.endedOn && today > a.endedOn);
  const resultEnd = stopped ? (a.endedOn as string) : today;
  const stoppedBeforeBooks = stopped && resultEnd < a.startDate;
  const year = fiscalYearRange(fiscalYearOf(resultEnd, a.fiscalYearStartMonth), a.fiscalYearStartMonth);
  const from = stoppedBeforeBooks ? resultEnd : year.from < a.startDate ? a.startDate : year.from;
  const result = stoppedBeforeBooks ? 0 : profitAndLoss(trialBalance(world, a.id, from, resultEnd)).result;
  const period = vatPeriodOf(resultEnd, a.vatPeriod);
  const span = periodRange(period);
  const periodScheme = vatSchemeForRange(a.vatSchemes, span.from, span.to, a.vatFiling);
  const omitDue = a.vatFiling === 'unity' || isNoVatScheme(periodScheme);
  const resolved = answers.deadlines?.resolvedFor(a.id, today) ?? null;
  const resolvedVat = resolved?.deadlines.find((d) => d.kind === 'vat' && d.period === period);
  const openStoppedVat =
    stopped &&
    resolved?.deadlines.some(
      (d) =>
        d.kind === 'vat' &&
        d.doneAt === null &&
        d.dueDate !== null &&
        d.dateSource !== 'none' &&
        (d.reminded || d.dueDate >= today),
    );
  const hideVat = stopped && (stoppedBeforeBooks || (!openStoppedVat && today > span.to));
  // As the box: today's period's resolved row (notice date, else standard date), none when it has no return.
  const vatDue = resolved
    ? (resolvedVat?.dueDate ?? undefined)
    : vatReturnAppliesForPeriod(a, period)
      ? (standardVatDueDate(a, period) ?? undefined)
      : undefined;
  const overdueSalesCount = answers.items.filter((i) => isOverdueSalesInvoice(i, today)).length;
  const nextDeadline = answers.deadlines?.nextDeadlineFor(a.id, today) ?? null;
  const side = (s: OpenItem['side']) => {
    const items = answers.items.filter((i) => i.side === s);
    return {
      amount: items.reduce((n, i) => n + i.open, 0),
      invoices: items.length,
      counterparties: new Set(items.map((i) => i.counterpartyId ?? i.counterpartyName)).size,
    };
  };
  return {
    administrationId: a.id,
    currency: a.baseCurrency,
    bank: banks.length
      ? {
          amount: latest.reduce((n, s) => n + s.closingBalance, 0),
          at: latest.length ? (latest.map((s) => s.toDate).sort()[0] as string) : null,
          accounts: banks.length,
          unexplained: gaps.length ? gaps.reduce((n, s) => n + (s.gap?.amount ?? 0), 0) : null,
          withoutStatements: banks.filter((b) => !world.statements.some((s) => s.bankAccountId === b.id))
            .length,
        }
      : null,
    result: {
      from,
      to: resultEnd,
      amount: result,
      lastYear: null,
      waitingPayments: stoppedBeforeBooks
        ? 0
        : world.lines.filter(
            (l) =>
              l.administrationId === a.id &&
              (l.status === 'new' || l.status === 'proposed') &&
              l.bookingDate >= from &&
              l.bookingDate <= resultEnd,
          ).length,
      beforeCorporateTax: !stoppedBeforeBooks && a.formKind === 'bv',
    },
    vat:
      !hideVat && a.baseCurrency === 'EUR'
        ? {
            period,
            amount: answers.vat5g,
            ...(vatDue && !omitDue ? { due: vatDue } : {}),
            toReview: answers.toReview,
            ...(periodScheme ? { scheme: periodScheme } : {}),
          }
        : null,
    receivable: side('receivable'),
    payable: side('payable'),
    overdueSalesCount,
    nextDeadline,
  };
}
