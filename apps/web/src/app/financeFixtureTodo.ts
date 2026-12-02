/**
 * To do and the overview's figures in fixture mode (Whombat finance.md), read from the fixture world
 * (`financeFixtureWorld.ts`). The grouping here is a small stand-in for the box's own (core's `finance/todo.ts`, which
 * the server uses): the same rules, kept short, until the fixtures can call core's directly.
 *
 * i18n-ignore-file: the fixture world's own made-up documents, like packages/fixtures.
 */
import type {
  FinanceBankLine,
  FinanceBusinessFigures,
  FinanceDossier,
  FinanceDossierSummary,
  FinanceProposal,
  FinanceTodoCounts,
  FinanceTodoItem,
  OpenItem,
  TodoGroup,
} from '@whombat/core';
import { fiscalYearOf, fiscalYearRange, profitAndLoss, vatDueDate, vatPeriodOf } from '@whombat/core/finance';
import {
  comparisonRows,
  openQuestions,
  summary,
  TRADE,
  trialBalance,
  type World,
} from './financeFixtureWorld';

const GROUPS: readonly TodoGroup[] = ['ready', 'choice', 'look'];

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

/** The dossier a bank line pays: the same business and amount, its number in the line's words or its supplier's name. */
function dossierFor(world: World, line: FinanceBankLine): FinanceDossier | null {
  const found = world.dossiers.filter(
    (d) =>
      d.administrationId === line.administrationId &&
      !settled(d) &&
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

/** Everything that waits, one item per subject, in To do's order: ready, choice, look; oldest first within each. */
export function todoItems(world: World): FinanceTodoItem[] {
  const out: FinanceTodoItem[] = [];
  const asked = new Set<string>();
  for (const q of openQuestions(world)) {
    const d = world.dossiers.find((x) => x.id === q.dossierId);
    const line = world.lines.find((l) => l.id === q.bankLineId) ?? null;
    if (d) asked.add(d.id);
    if (line) asked.add(line.id);
    const base = {
      kind: 'question' as const,
      administrationId: q.administrationId,
      date: d?.fields.issueDate ?? line?.bookingDate ?? q.createdAt.slice(0, 10),
      question: q,
      dossier: d ? summary(d) : null,
      bankLine: line,
      checksOk: d ? d.checks.every((c) => c.ok) : null,
    };
    const paidBy = d ? lineFor(world, d) : null;
    const related = paidBy ? { dossier: null, bankLine: paidBy } : null;
    if (q.reason === 'choose_administration')
      out.push(
        item('choice', `q:${q.id}`, {
          ...base,
          // The fixture's lean: Example Print's invoices went to Trading before.
          suggestedAdministrationId: d?.fields.supplier.name === 'Example Print B.V.' ? TRADE : null,
        }),
      );
    else if (q.reason === 'possible_duplicate' && d)
      out.push(
        item('choice', `q:${q.id}`, {
          ...base,
          related,
          // The copy it may be: the one booked before it (a made-up dossier in the fixtures).
          duplicateOf: {
            ...summary(d),
            id: `${d.id}first`,
            status: 'booked',
            openQuestions: 0,
            openReason: null,
          } satisfies FinanceDossierSummary,
        }),
      );
    else out.push(item('look', `q:${q.id}`, { ...base, related }));
  }
  for (const d of world.dossiers) {
    if (asked.has(d.id) || settled(d)) continue;
    const ok = d.checks.every((c) => c.ok);
    const base = {
      administrationId: d.administrationId,
      date: d.fields.issueDate ?? d.createdAt.slice(0, 10),
      dossier: summary(d),
      checksOk: ok,
    };
    if (d.status === 'needs_review')
      out.push(item(ok ? 'choice' : 'look', `d:${d.id}`, { ...base, kind: 'dossier' }));
    else if (d.status === 'error') out.push(item('look', `d:${d.id}`, { ...base, kind: 'dossier' }));
  }
  for (const p of world.proposals) {
    if (p.status !== 'draft') continue;
    const d = world.dossiers.find((x) => x.id === p.dossierId);
    const line = world.lines.find((l) => l.id === p.bankLineId) ?? null;
    if ((d && asked.has(d.id)) || (line && asked.has(line.id))) continue;
    const clean = p.problems.length === 0 && (!d || d.checks.every((c) => c.ok));
    // A payment of an invoice says which: the stand-in reads it from the line's words, as the box reads its lines.
    const paid =
      line && !p.invoiceNumber
        ? world.dossiers.find((x) => x.fields.invoiceNumber === line.description)
        : null;
    const proposal: FinanceProposal = paid ? { ...p, invoiceNumber: paid.fields.invoiceNumber } : p;
    out.push(
      item(clean ? 'ready' : 'look', `p:${p.id}`, {
        kind: 'draft',
        administrationId: p.administrationId,
        date: p.entryDate,
        dossier: d ? summary(d) : null,
        bankLine: line,
        proposal,
        checksOk: d ? d.checks.every((c) => c.ok) : null,
      }),
    );
  }
  for (const l of world.lines) {
    if (l.status !== 'new' || asked.has(l.id)) continue;
    const d = dossierFor(world, l);
    out.push(
      item(d ? 'look' : 'choice', `b:${l.id}`, {
        kind: 'bank_line',
        administrationId: l.administrationId,
        date: l.bookingDate,
        bankLine: l,
        related: d ? { dossier: summary(d), bankLine: null } : null,
      }),
    );
  }
  for (const a of world.admins)
    for (const row of comparisonRows(world, a.id)) {
      if (row.status !== 'open' || !row.differenceId) continue;
      const period = vatPeriodOf(new Date().toISOString().slice(0, 10), 'quarter');
      out.push(
        item('look', `f:${row.differenceId}`, {
          kind: 'difference',
          administrationId: a.id,
          date: null,
          difference: {
            id: row.differenceId,
            administrationId: a.id,
            period,
            scope: row.scope,
            key: row.key,
            ours: row.ours ?? 0,
            theirs: row.theirs ?? 0,
            status: 'open',
            explanation: null,
            explainedAt: null,
          },
        }),
      );
    }
  const rank = (i: FinanceTodoItem) => GROUPS.indexOf(i.group);
  return out.sort(
    (a, b) =>
      rank(a) - rank(b) || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.key.localeCompare(b.key),
  );
}

/** To do's answer for a query: one business or staging, one group, a page after the cursor (`p<n>`). */
export function todoAnswer(world: World, query: URLSearchParams) {
  const only = query.get('administrationId');
  const staging = query.get('staging') === 'true' || query.get('staging') === '1';
  const group = query.get('group');
  const scoped = todoItems(world).filter(
    (i) => (!only || i.administrationId === only) && (!staging || i.administrationId === null),
  );
  const counts: FinanceTodoCounts = {
    ready: scoped.filter((i) => i.group === 'ready').length,
    choice: scoped.filter((i) => i.group === 'choice').length,
    look: scoped.filter((i) => i.group === 'look').length,
    reading: world.dossiers.filter(
      (d) =>
        d.status === 'new' &&
        d.problem === null &&
        (!only || d.administrationId === only) &&
        (!staging || d.administrationId === null),
    ).length,
  };
  const rows = scoped.filter((i) => !group || i.group === group);
  const limit = Number(query.get('limit') ?? 50);
  const start = Number(query.get('cursor')?.replace('p', '') ?? 0);
  return {
    items: rows.slice(start, start + limit),
    nextCursor: start + limit < rows.length ? `p${start + limit}` : null,
    counts,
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
  answers: { vat5g: number; toReview: number; items: readonly OpenItem[] },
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
  const gaps = latest.filter((s) => s.gap);
  const year = fiscalYearRange(fiscalYearOf(today, a.fiscalYearStartMonth), a.fiscalYearStartMonth);
  const from = year.from < a.startDate ? a.startDate : year.from;
  const result = profitAndLoss(trialBalance(world, a.id, from, today)).result;
  const period = vatPeriodOf(today, a.vatPeriod);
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
        }
      : null,
    result: { from, to: today, amount: result, lastYear: null },
    vat:
      a.baseCurrency === 'EUR'
        ? { period, amount: answers.vat5g, due: vatDueDate(period), toReview: answers.toReview }
        : null,
    receivable: side('receivable'),
    payable: side('payable'),
  };
}
