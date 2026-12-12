/**
 * The assistant's Finance tools (docs/architecture/finance.md, “Assistant”; contracts `mcp-finance.ts`). Served only in
 * the owner's own turns while Finance is on (`financeServedIn`, the MCP selection's `finance`); each handler checks it
 * again, and every change runs the command the owner's own screen runs, as the assistant, through the commit
 * pipeline. Reads use the same queries as the screens (`../reads`). The commands decide what needs the owner's card
 * (`assistant` on each `financeCommand`), so an act answers `pending_approval` until the owner says yes.
 */
import { createHash } from 'node:crypto';
import {
  AccountRole,
  FINANCE_LIST_MAX,
  FINANCE_TOOL_TEXT_MAX,
  type FinanceDossier,
  type FinanceProposal,
  type FinanceToolName,
  InvoiceFields,
  type JsonValue,
  type MCP_TOOLS,
  type McpToolOutput,
  type VatFiling,
} from '@whombat/core';
import { periodRange, rangeIncludesKor, vatSchemeForRange } from '@whombat/core/finance';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { CommandDef, CommitOptions, CommitResult } from '../../commit/types';
import { burrows, financeAccounts, financeProposals, financeQuestions } from '../../db/schema/index';
import { badRequest, conflict } from '../../lib/errors';
import type { ToolContext } from '../../mcp/tools';
import { entryWithTrail, listEntries } from '../booking/entries';
import { listProposals, proposalView } from '../booking/proposals';
import {
  financeApproveProposal,
  financeBankAct,
  financeCreateProposal,
  financeRejectProposal,
  financeReverseEntry,
  financeUpdateProposal,
} from '../commands/booking';
import { financeClosePeriod, financeReopenPeriod } from '../commands/periods';
import { financeExplainDifference, financeTrackDifferences } from '../commands/reports';
import {
  financeCreateAdministration,
  financeUpdateAdministration,
  financeUpsertAccounts,
  financeUpsertBankAccount,
} from '../commands/settings';
import { dayIn } from '../dates';
import { financeActOnDossier, financeRouteDossier, financeUpdateDossierFields } from '../documents/commands';
import { amountsInCurrency } from '../documents/currency';
import { toFinanceDossier } from '../documents/views';
import { financeEnabled, financeError, financeServedIn, staleError } from '../module';
import {
  administrationOf,
  documentContent,
  dossierOf,
  ledgerOf,
  listAccounts,
  listBankAccounts,
  listBankLines,
  listDossiers,
  listPeriods,
  openItemsOf,
} from '../reads';
import { accountantReport } from '../reports/accountant';
import { fiscalYearStart, trialBalance } from '../reports/balances';
import {
  compareFigures,
  comparisonView,
  differenceChanges,
  storedDifferences,
  toFinanceDifference,
} from '../reports/comparison';
import { vatFilingReportNote } from '../reports/csv';
import { icpReport } from '../reports/icp';
import { vatThresholdsReport } from '../reports/thresholds';
import { vatReport } from '../reports/vat';
import { financeStatus } from '../status';
import { loadAdminVatSchemes } from '../vat-schemes';
import { toFinanceAdministration, toFinanceProposal } from '../views';
import { addDocument } from './add-document';
import { financeAnswerBatch, readyAnswers } from './answers';
import { todoDigest } from './digest';
import { testMailbox } from './mail-test';
import { moneySummary } from './money';
import { answerInScope, outsideThread, scopeFor, scopeWaiting, threadScope } from './scope';
import { showQuestion } from './show-question';

type In<N extends FinanceToolName> = z.output<(typeof MCP_TOOLS)[N]['input']>;
type Out<N extends FinanceToolName> = McpToolOutput<N>;

/** Rows a read gives when the assistant names no number. */
const DEFAULT_ROWS = 20;
/** Pages of a document's text when the assistant names no number. */
const DEFAULT_PAGES = 3;

/** Finance is on and this is the owner's own turn; refused otherwise, as it is never served there. */
async function ownTurn(ctx: ToolContext): Promise<void> {
  const db = ctx.services.db;
  if (!(await financeEnabled(db, ctx.burrowId)))
    throw financeError('finance_off', 'Finance is off on this Whombat.');
  if (ctx.dispatch.agentId !== ctx.agentId || !(await financeServedIn(db, ctx.burrowId, ctx.dispatch)))
    throw financeError('owner_only', 'Finance is only for the owner’s own conversation with you.');
}

/**
 * A read answers only when Finance was still on after it read, as the owner's screens do: switched off meanwhile,
 * nothing it read leaves. A change already committed while Finance was on, so its answer stands.
 */
function read<I, O>(
  handler: (ctx: ToolContext, input: I) => Promise<O>,
): (ctx: ToolContext, input: I) => Promise<O> {
  return async (ctx, input) => {
    const answer = await handler(ctx, input);
    if (!(await financeEnabled(ctx.services.db, ctx.burrowId)))
      throw financeError('finance_off', 'Finance is off on this Whombat.');
    return answer;
  };
}

function commit<S extends z.ZodType, R>(ctx: ToolContext, command: CommandDef<S, R>, input: z.input<S>) {
  const options: CommitOptions = { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf };
  return ctx.services.pipeline.commit(command, input, options);
}

type Outcome<O> =
  | ({ status: 'ok' } & O)
  | {
      status: 'pending_approval';
      approvalId: string;
      approvalNumber: number;
      eventId: string;
      message: string;
    }
  | { status: 'blocked'; keyNeeded: never; eventId: string; message: string };

/** A commit's outcome as a tool answers it: the result's view when it went through, else the card or the refusal. */
async function outcome<R, O extends object>(
  res: CommitResult<R>,
  view: (r: R) => Promise<O> | O,
): Promise<Outcome<O>> {
  if (res.status === 'ok') return { status: 'ok', ...(await view(res.result)) };
  if (res.status === 'pending_approval')
    return {
      status: 'pending_approval',
      approvalId: res.approvalId,
      approvalNumber: res.approvalNumber,
      eventId: res.eventId,
      message: res.message,
    };
  return { status: 'blocked', keyNeeded: res.keyNeeded as never, eventId: res.eventId, message: res.message };
}

/** A stable key for one act on one version: two cards for the same booking post it once. */
function actKey(...parts: (string | number)[]): string {
  return `as${createHash('sha256').update(parts.join('|')).digest('base64url').slice(0, 40)}`;
}

function today(ctx: ToolContext, timeZone: string): string {
  return dayIn(ctx.services.clock(), timeZone);
}

async function burrowTimeZone(ctx: ToolContext): Promise<string> {
  const [row] = await ctx.services.db
    .select({ timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, ctx.burrowId));
  return row?.timeZone ?? 'Europe/Amsterdam';
}

/* Reads ------------------------------------------------------------------------------------------------------------ */

async function overview(ctx: ToolContext, input: In<'finance_overview'>): Promise<Out<'finance_overview'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  const [status, questions] = await Promise.all([
    financeStatus(ctx.services, ctx.burrowId),
    db
      .select({ adminId: financeQuestions.adminId, reason: financeQuestions.reason, n: count() })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.burrowId, ctx.burrowId), eq(financeQuestions.status, 'open')))
      .groupBy(financeQuestions.adminId, financeQuestions.reason),
  ]);
  let administration: Out<'finance_overview'>['administration'] = null;
  if (input.administrationId) {
    const admin = await administrationOf(db, ctx.burrowId, input.administrationId);
    const day = today(ctx, await burrowTimeZone(ctx));
    const [accounts, bankAccounts, periods, schemes] = await Promise.all([
      listAccounts(db, admin, day, { active: true, limit: FINANCE_LIST_MAX }),
      listBankAccounts(db, ctx.burrowId, admin.id),
      listPeriods(db, admin, day),
      loadAdminVatSchemes(db, admin),
    ]);
    administration = {
      administration: toFinanceAdministration(admin, undefined, schemes),
      accounts: accounts.accounts,
      bankAccounts,
      periods: periods.periods,
    };
  }
  return {
    administrations: status.administrations,
    staging: status.staging,
    openQuestions: questions.map((q) => ({
      administrationId: q.adminId,
      reason: q.reason as Out<'finance_overview'>['openQuestions'][number]['reason'],
      count: Number(q.n),
    })),
    administration,
  };
}

async function mailTest(ctx: ToolContext, input: In<'finance_mail_test'>): Promise<Out<'finance_mail_test'>> {
  await ownTurn(ctx);
  return testMailbox(ctx.services, ctx.burrowId, input);
}

async function dossiers(ctx: ToolContext, input: In<'finance_dossiers'>): Promise<Out<'finance_dossiers'>> {
  await ownTurn(ctx);
  return listDossiers(ctx.services.db, ctx.burrowId, { ...input, limit: input.limit ?? DEFAULT_ROWS });
}

async function dossier(ctx: ToolContext, input: In<'finance_dossier'>): Promise<Out<'finance_dossier'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  const row = await dossierOf(db, ctx.burrowId, input.dossierId);
  const [booking] = await db
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, row.id), eq(financeProposals.burrowId, ctx.burrowId)))
    .orderBy(desc(financeProposals.createdAt))
    .limit(1);
  return {
    dossier: await toFinanceDossier(db, row),
    proposal: booking ? await proposalView(db, booking) : null,
  };
}

async function documentText(
  ctx: ToolContext,
  input: In<'finance_document_text'>,
): Promise<Out<'finance_document_text'>> {
  await ownTurn(ctx);
  return documentContent(
    ctx.services.db,
    ctx.burrowId,
    input.documentId,
    { fromPage: input.fromPage ?? 1, pages: input.pages ?? DEFAULT_PAGES },
    FINANCE_TOOL_TEXT_MAX,
  );
}

async function proposals(
  ctx: ToolContext,
  input: In<'finance_proposals'>,
): Promise<Out<'finance_proposals'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  if (input.proposalId) {
    const [row] = await db
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.id, input.proposalId), eq(financeProposals.burrowId, ctx.burrowId)));
    return { proposals: row ? [await proposalView(db, row)] : [], nextCursor: null };
  }
  return listProposalsFor(ctx, input);
}

async function listProposalsFor(ctx: ToolContext, input: In<'finance_proposals'>) {
  return listProposals(ctx.services.db, ctx.burrowId, {
    ...(input.administrationId ? { administrationId: input.administrationId } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.dossierId ? { dossierId: input.dossierId } : {}),
    ...(input.bankLineId ? { bankLineId: input.bankLineId } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
    limit: input.limit ?? DEFAULT_ROWS,
  });
}

async function entries(ctx: ToolContext, input: In<'finance_entries'>): Promise<Out<'finance_entries'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  if (input.entryId) {
    const one = await entryWithTrail(db, ctx.burrowId, input.entryId);
    return { entries: [one.entry], nextCursor: null, trail: one.trail };
  }
  if (!input.administrationId)
    throw badRequest('Name the business (administrationId) or one entry (entryId).');
  const page = await listEntries(db, ctx.burrowId, {
    administrationId: input.administrationId,
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
    ...(input.accountCode ? { accountCode: input.accountCode } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
    limit: input.limit ?? DEFAULT_ROWS,
  });
  return { ...page, trail: null };
}

async function bankLines(
  ctx: ToolContext,
  input: In<'finance_bank_lines'>,
): Promise<Out<'finance_bank_lines'>> {
  await ownTurn(ctx);
  return listBankLines(ctx.services.db, ctx.burrowId, { ...input, limit: input.limit ?? DEFAULT_ROWS });
}

async function report(ctx: ToolContext, input: In<'finance_report'>): Promise<Out<'finance_report'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  const admin = await administrationOf(db, ctx.burrowId, input.administrationId);
  const day = today(ctx, await burrowTimeZone(ctx));
  const from = input.from ?? fiscalYearStart(day, admin.fiscalYearStartMonth);
  const to = input.to ?? day;
  const limit = input.limit ?? DEFAULT_ROWS;
  switch (input.report) {
    case 'trial_balance':
      return { report: 'trial_balance', trialBalance: await trialBalance(db, admin, from, to) };
    case 'ledger': {
      if (!input.accountCode) throw badRequest('A ledger needs accountCode.');
      return {
        report: 'ledger',
        ledger: await ledgerOf(db, admin, {
          accountCode: input.accountCode,
          from,
          to,
          limit,
          ...(input.cursor ? { cursor: input.cursor } : {}),
        }),
      };
    }
    case 'open_items': {
      const openItems = await openItemsOf(db, admin, {
        at: input.at ?? day,
        limit,
        ...(input.side ? { side: input.side } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
      });
      const hasReceipts = openItems.items.some((i) => i.documentKind === 'receipt');
      return {
        report: 'open_items',
        openItems,
        ...(hasReceipts
          ? {
              note: 'Items with documentKind "receipt" are receipts without a payment yet (they may already have been paid in cash or privately), not unpaid bills.',
            }
          : {}),
      };
    }
    case 'vat': {
      if (!input.period) throw badRequest('A VAT return needs period.');
      const filing = (admin.vatFiling as VatFiling | null) ?? null;
      const [vat, schemes] = await Promise.all([
        vatReport(db, admin, input.period, input.cursor),
        loadAdminVatSchemes(db, admin),
      ]);
      const periodScheme = vatSchemeForRange(schemes, vat.from, vat.to, filing, admin.startDate);
      const hasKor = rangeIncludesKor(schemes, vat.from, vat.to, filing, admin.startDate);
      const deducts = (vat.rubrics.find((r) => r.rubric === '5b')?.vat ?? 0) !== 0;
      const note = vatFilingReportNote(filing, admin.vatCashScheme, periodScheme, hasKor, deducts);
      return {
        report: 'vat',
        vat,
        vatFiling: filing,
        vatScheme: periodScheme,
        ...(note ? { note } : {}),
      };
    }
    case 'comparison': {
      const period = input.period;
      if (!period) throw badRequest('A comparison needs period.');
      let figures = await compareFigures(db, admin, period);
      let stored = await storedDifferences(db, admin.id, period);
      // As on the owner's screen: a new or changed difference is kept first, so it can be explained.
      if (!figures.waiting && differenceChanges(figures.rows, stored) > 0) {
        const tracked = await commit(ctx, financeTrackDifferences, { administrationId: admin.id, period });
        if (tracked.status === 'ok') {
          figures = tracked.result.figures;
          stored = tracked.result.differences;
        }
      }
      return { report: 'comparison', comparison: comparisonView(admin.id, period, figures, stored) };
    }
    case 'accountant': {
      const span = input.period ? periodRange(input.period) : { from, to };
      return {
        report: 'accountant',
        accountant: await accountantReport(db, ctx.burrowId, admin, span.from, span.to, day),
      };
    }
    case 'icp': {
      if (!input.period) throw badRequest('An ICP listing needs period.');
      return {
        report: 'icp',
        icp: await icpReport(db, admin, input.period),
      };
    }
    case 'thresholds': {
      return {
        report: 'thresholds',
        thresholds: await vatThresholdsReport(db, admin, {
          ...(input.year !== undefined ? { year: input.year } : {}),
          ...(input.quarter !== undefined ? { quarter: input.quarter } : {}),
          today: day,
        }),
      };
    }
  }
}

/* Proposals -------------------------------------------------------------------------------------------------------- */

/** Sets one value at a field path (`supplier.name`, `vat.0.base`), making the objects and list items on the way. */
function setPath(fields: Record<string, unknown>, path: string, value: JsonValue): void {
  const keys = path.split('.');
  let at: Record<string, unknown> | unknown[] = fields;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i] as string;
    const next = keys[i + 1] as string;
    const index = Array.isArray(at) ? Number(key) : key;
    let inner = (at as Record<string | number, unknown>)[index];
    if (inner === null || inner === undefined || typeof inner !== 'object') {
      inner = /^\d+$/.test(next) ? [] : {};
      (at as Record<string | number, unknown>)[index] = inner;
    }
    at = inner as Record<string, unknown> | unknown[];
  }
  const last = keys.at(-1) as string;
  (at as Record<string | number, unknown>)[Array.isArray(at) ? Number(last) : last] = value;
}

/** Whether `path` is the field or inside it. */
const within = (path: string, field: string) => path === field || path.startsWith(`${field}.`);

async function setFields(
  ctx: ToolContext,
  input: In<'finance_set_fields'>,
): Promise<Out<'finance_set_fields'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  const row = await dossierOf(db, ctx.burrowId, input.dossierId);
  if (row.version !== input.expectedVersion)
    throw staleError((await toFinanceDossier(db, row)) as unknown as JsonValue);
  // What the owner settled stays theirs: the assistant asks them instead.
  const owners = Object.entries(row.evidence)
    .filter(([, e]) => e.source === 'person')
    .map(([path]) => path);
  // Another currency is one change to the currency and its amounts: those not given with it keep their value in the
  // new currency's decimals, as the amounts it read the invoice in.
  const currency = input.values.find((v) => v.field === 'currency');
  const restated = (path: string) => input.values.some((v) => within(path, v.field));
  const moved = currency
    ? amountsInCurrency(
        row.fields,
        row.fields.currency,
        typeof currency.value === 'string' ? currency.value : null,
        restated,
      )
    : { fields: row.fields, moved: [] };
  if ('cannot' in moved)
    throw badRequest(
      `${moved.cannot} has decimals the new currency can’t hold: give it again in that currency with the currency.`,
    );
  const touched = [...input.values.map((v) => v.field), ...moved.moved];
  const taken = touched.find((field) => owners.some((p) => within(p, field) || within(field, p)));
  if (taken) throw conflict(`The owner set ${taken} themselves. Ask them before changing it.`);
  const fields = structuredClone(moved.fields) as unknown as Record<string, unknown>;
  for (const v of input.values) setPath(fields, v.field, v.value);
  const parsed = InvoiceFields.safeParse(fields);
  if (!parsed.success)
    throw badRequest(
      `Those values don’t fit: ${parsed.error.issues
        .slice(0, 3)
        .map((i) => i.path.join('.'))
        .join(', ')}.`,
    );
  const sources: Record<string, { documentId: string; page: number | null; text: string | null }> = {};
  for (const v of input.values)
    if (v.evidence)
      sources[v.field] = {
        documentId: v.evidence.documentId,
        page: v.evidence.page ?? null,
        text: v.evidence.text ?? null,
      };
  // The amounts the currency moved were read where the currency was.
  const fromCurrency = sources.currency;
  if (fromCurrency) for (const path of moved.moved) sources[path] ??= fromCurrency;
  const res = await commit(ctx, financeUpdateDossierFields, {
    dossierId: row.id,
    expectedVersion: input.expectedVersion,
    fields: parsed.data,
    ...(input.kind ? { kind: input.kind } : {}),
    ...(Object.keys(sources).length ? { sources } : {}),
  });
  return outcome(res, (d: FinanceDossier) => ({ dossier: d })) as Promise<Out<'finance_set_fields'>>;
}

async function propose(ctx: ToolContext, input: In<'finance_propose'>): Promise<Out<'finance_propose'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  const view = async (row: Parameters<typeof proposalView>[1]) => ({ proposal: await proposalView(db, row) });
  if (input.proposalId) {
    if (input.expectedVersion === undefined) throw badRequest('Changing a draft needs expectedVersion.');
    const res = await commit(ctx, financeUpdateProposal, {
      proposalId: input.proposalId,
      expectedVersion: input.expectedVersion,
      ...(input.entryDate !== undefined ? { entryDate: input.entryDate } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.counterpartyId !== undefined ? { counterpartyId: input.counterpartyId } : {}),
      ...(input.invoiceNumber !== undefined ? { invoiceNumber: input.invoiceNumber } : {}),
      ...(input.lines !== undefined ? { lines: input.lines } : {}),
    });
    return outcome(res, view) as Promise<Out<'finance_propose'>>;
  }
  if (!input.administrationId || !input.kind || !input.entryDate || !input.lines)
    throw badRequest('A new draft needs administrationId, kind, entryDate and lines.');
  const res = await commit(ctx, financeCreateProposal, {
    administrationId: input.administrationId,
    kind: input.kind,
    entryDate: input.entryDate,
    description: input.description ?? '',
    lines: input.lines,
    counterpartyId: input.counterpartyId ?? null,
    invoiceNumber: input.invoiceNumber ?? null,
    dossierId: input.dossierId ?? null,
    bankLineId: input.bankLineId ?? null,
  });
  return outcome(res, view) as Promise<Out<'finance_propose'>>;
}

/* Acts ------------------------------------------------------------------------------------------------------------- */

async function post(ctx: ToolContext, input: In<'finance_post'>): Promise<Out<'finance_post'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  if (input.decision === 'reject') {
    const res = await commit(ctx, financeRejectProposal, {
      proposalId: input.proposalId,
      expectedVersion: input.expectedVersion,
      ...(input.reason ? { reason: input.reason } : {}),
    });
    return outcome(res, async (row) => ({
      proposal: await proposalView(db, row),
      entryId: null,
    })) as Promise<Out<'finance_post'>>;
  }
  const res = await commit(ctx, financeApproveProposal, {
    proposalId: input.proposalId,
    expectedVersion: input.expectedVersion,
    idempotencyKey: actKey('post', input.proposalId, input.expectedVersion),
  });
  return outcome(res, (out) => ({
    // A posted booking has nothing left in its way.
    proposal: toFinanceProposal(out.proposal, []) as FinanceProposal,
    entryId: out.entryId,
  })) as Promise<Out<'finance_post'>>;
}

async function routeDossier(ctx: ToolContext, input: In<'finance_route'>): Promise<Out<'finance_route'>> {
  await ownTurn(ctx);
  const res = await commit(ctx, financeRouteDossier, input);
  return outcome(res, (d) => ({ dossier: d })) as Promise<Out<'finance_route'>>;
}

async function dossierAct(
  ctx: ToolContext,
  input: In<'finance_dossier_act'>,
): Promise<Out<'finance_dossier_act'>> {
  await ownTurn(ctx);
  const res = await commit(ctx, financeActOnDossier, input);
  return outcome(res, (d) => ({ dossier: d })) as Promise<Out<'finance_dossier_act'>>;
}

async function bankAct(ctx: ToolContext, input: In<'finance_bank_act'>): Promise<Out<'finance_bank_act'>> {
  await ownTurn(ctx);
  const db = ctx.services.db;
  const res = await commit(ctx, financeBankAct, {
    bankLineId: input.bankLineId,
    act: { action: input.action },
  });
  return outcome(res, async (out) => ({
    proposal: out.proposal ? await proposalView(db, out.proposal) : null,
  })) as Promise<Out<'finance_bank_act'>>;
}

async function reverse(ctx: ToolContext, input: In<'finance_reverse'>): Promise<Out<'finance_reverse'>> {
  await ownTurn(ctx);
  const res = await commit(ctx, financeReverseEntry, {
    ...input,
    // An entry is reversed once: a second card for it replays the first reversal.
    idempotencyKey: actKey('reverse', input.entryId),
  });
  return outcome(res, (out) => ({
    entryId: out.entryId,
    reversedEntryId: out.reversedEntryId,
  })) as Promise<Out<'finance_reverse'>>;
}

async function explainDifference(
  ctx: ToolContext,
  input: In<'finance_explain_difference'>,
): Promise<Out<'finance_explain_difference'>> {
  await ownTurn(ctx);
  const res = await commit(ctx, financeExplainDifference, input);
  return outcome(res, (row) => ({ difference: toFinanceDifference(row) })) as Promise<
    Out<'finance_explain_difference'>
  >;
}

async function settings(ctx: ToolContext, input: In<'finance_settings'>): Promise<Out<'finance_settings'>> {
  await ownTurn(ctx);
  const s = input.setting;
  const id = (administrationId: string) => ({ administrationId });
  let res: Outcome<{ administrationId: string | null }>;
  switch (s.change) {
    case 'add_administration': {
      const a = s.administration;
      // What the assistant doesn't set starts as the settings screen starts it: Dutch, in euros, no addresses yet.
      res = await outcome(
        await commit(ctx, financeCreateAdministration, {
          name: a.name,
          legalName: a.legalName,
          legalForm: a.legalForm ?? null,
          country: 'NL',
          registrationId: a.registrationId ?? null,
          vatId: a.vatId ?? null,
          vatTaxNumber: a.vatTaxNumber ?? null,
          tradeNames: [],
          addresses: [],
          formerNames: [],
          baseCurrency: 'EUR',
          fiscalYearStartMonth: a.fiscalYearStartMonth ?? 1,
          startDate: a.startDate ?? today(ctx, await burrowTimeZone(ctx)),
          ...(a.endedOn !== undefined ? { endedOn: a.endedOn } : {}),
          vatPeriod: a.vatPeriod ?? 'quarter',
          formKind: a.formKind ?? null,
          vatFiling: a.vatFiling ?? null,
          ...(a.vatSchemes !== undefined ? { vatSchemes: a.vatSchemes } : {}),
          vatCashScheme: a.vatCashScheme ?? false,
          ...(a.icpPeriod !== undefined ? { icpPeriod: a.icpPeriod } : {}),
          ...(a.icpYearlyPermit !== undefined ? { icpYearlyPermit: a.icpYearlyPermit } : {}),
          ...(a.icpYearlyPermitDue !== undefined ? { icpYearlyPermitDue: a.icpYearlyPermitDue } : {}),
          ...(a.euKor !== undefined ? { euKor: a.euKor } : {}),
          ...(a.euKorCountries !== undefined ? { euKorCountries: a.euKorCountries } : {}),
          ...(a.distanceSalesForeignVat !== undefined
            ? { distanceSalesForeignVat: a.distanceSalesForeignVat }
            : {}),
          ...(a.distanceSalesOptedForeign !== undefined
            ? { distanceSalesOptedForeign: a.distanceSalesOptedForeign }
            : {}),
          officialFiler: a.officialFiler ?? 'accountant',
          officialFilerNote: null,
          // Leave `chart` unset ("the template for its form") so the current runtime applies `nl_eenmanszaak` while
          // a rollback to the previous runtime defaults cleanly instead of rejecting an unknown template id.
        }),
        (row) => id(row.id),
      );
      break;
    }
    case 'update_administration':
      res = await outcome(
        await commit(ctx, financeUpdateAdministration, {
          administrationId: s.administrationId,
          expectedVersion: s.expectedVersion,
          changes: Object.fromEntries(Object.entries(s.changes).filter(([, v]) => v !== undefined)),
          ...(s.effectiveFrom ? { effectiveFrom: s.effectiveFrom } : {}),
        }),
        (out) => id(out.administration.id),
      );
      break;
    case 'upsert_accounts': {
      // An account the assistant renames keeps its role, reporting code and dates.
      const had = await ctx.services.db
        .select()
        .from(financeAccounts)
        .where(
          and(
            eq(financeAccounts.adminId, s.administrationId),
            inArray(
              financeAccounts.code,
              s.accounts.map((a) => a.code),
            ),
          ),
        );
      const byCode = new Map(had.map((a) => [a.code, a]));
      res = await outcome(
        await commit(ctx, financeUpsertAccounts, {
          administrationId: s.administrationId,
          expectedVersion: s.expectedVersion,
          accounts: s.accounts.map((a) => {
            const old = byCode.get(a.code);
            return {
              code: a.code,
              name: a.name,
              type: a.type,
              rgsCode: old?.rgsCode ?? null,
              defaultVatCode:
                a.defaultVatCode !== undefined ? a.defaultVatCode : (old?.defaultVatCode ?? null),
              revenueKind: a.revenueKind !== undefined ? a.revenueKind : (old?.revenueKind ?? null),
              role: AccountRole.nullable()
                .catch(null)
                .parse(old?.role ?? null),
              activeFrom: old?.activeFrom ?? null,
              activeUntil: old?.activeUntil ?? null,
            };
          }),
        }),
        (out) => id(out.administration.id),
      );
      break;
    }
    case 'upsert_bank_account':
      res = await outcome(
        await commit(ctx, financeUpsertBankAccount, {
          administrationId: s.administrationId,
          ...s.bankAccount,
        }),
        () => id(s.administrationId),
      );
      break;
    case 'close_month':
      res = await outcome(
        await commit(ctx, financeClosePeriod, { administrationId: s.administrationId, period: s.month }),
        () => id(s.administrationId),
      );
      break;
    case 'reopen_month':
      res = await outcome(
        await commit(ctx, financeReopenPeriod, {
          administrationId: s.administrationId,
          period: s.month,
          reason: s.reason,
        }),
        () => id(s.administrationId),
      );
      break;
  }
  return res as Out<'finance_settings'>;
}

/* Helping with To do ----------------------------------------------------------------------------------------------- */

async function moneyNow(
  ctx: ToolContext,
  input: In<'finance_money_summary'>,
): Promise<Out<'finance_money_summary'>> {
  await ownTurn(ctx);
  const timeZone = await burrowTimeZone(ctx);
  return moneySummary(ctx.services.db, ctx.burrowId, today(ctx, timeZone), input, timeZone);
}

async function todoNow(
  ctx: ToolContext,
  input: In<'finance_todo_digest'>,
): Promise<Out<'finance_todo_digest'>> {
  await ownTurn(ctx);
  const now = ctx.services.clock();
  const timeZone = await burrowTimeZone(ctx);
  const day = dayIn(now, timeZone);
  const thread = await threadScope(ctx.services.db, ctx.dispatch);
  return todoDigest(
    { services: ctx.services, burrowId: ctx.burrowId, today: day, now, timeZone },
    input,
    thread,
  );
}

/** An answer outside the selection the thread keeps to, in words the assistant reads. */
const OUTSIDE_SELECTION =
  'that isn’t in the business or VAT period this chat is about; leave it out, or tell the owner they can ask from To do.';

/**
 * Many of To do's answers on one card: each is checked against what waits now first, and a call with any that can't go
 * on it is refused naming each, so the card never holds an answer the yes would only refuse.
 */
async function proposeAnswers(
  ctx: ToolContext,
  input: In<'finance_propose_answers'>,
): Promise<Out<'finance_propose_answers'>> {
  await ownTurn(ctx);
  const now = ctx.services.clock();
  const day = dayIn(now, await burrowTimeZone(ctx));
  const thread = await threadScope(ctx.services.db, ctx.dispatch);
  // In a thread kept to a business or period, only what waits there can be answered: one row at a time within a period.
  if (thread) {
    const waiting = await scopeWaiting(
      { services: ctx.services, burrowId: ctx.burrowId, today: day, now },
      scopeFor(thread, {}),
    );
    const outside = input.answers.flatMap((a, at) => (answerInScope(a, waiting) ? [] : [at]));
    if (outside.length > 0) {
      const named = outside.map((at) => `answer ${at + 1}: ${OUTSIDE_SELECTION}`).join(' ');
      throw outsideThread(`Some answers can’t go on the card. ${named}`.slice(0, 4000));
    }
  }
  const { answers, problems } = await readyAnswers(ctx.services, ctx.burrowId, { today: day, now }, input);
  if (problems.length > 0) {
    // Each by its place in the call (the first is 1), in the words an error's text carries to the assistant.
    const named = problems.map((p) => `answer ${p.at + 1}: ${p.reason}`).join(' ');
    throw financeError(
      'not_ready',
      `Some answers can’t go on the card. Fix or leave out these, then ask again. ${named}`.slice(0, 4000),
      { problems: problems as unknown as JsonValue },
    );
  }
  return outcome(await commit(ctx, financeAnswerBatch, { answers }), (done) => ({ answers: done }));
}

async function addFile(
  ctx: ToolContext,
  input: In<'finance_add_document'>,
): Promise<Out<'finance_add_document'>> {
  await ownTurn(ctx);
  const { res, as } = await addDocument(ctx, input);
  return outcome(res, (r) => ({
    added: r.duplicate ? ('already_there' as const) : ('new' as const),
    as,
    waitsForBusiness: r.waitsForBusiness,
  }));
}

/** One of To do's questions shown in the owner's Chat as a card, with the documents it is about. */
async function showQuestionCard(
  ctx: ToolContext,
  input: In<'finance_show_question'>,
): Promise<Out<'finance_show_question'>> {
  await ownTurn(ctx);
  const now = ctx.services.clock();
  const day = dayIn(now, await burrowTimeZone(ctx));
  const thread = await threadScope(ctx.services.db, ctx.dispatch);
  const res = await showQuestion(
    ctx,
    input,
    { services: ctx.services, burrowId: ctx.burrowId, today: day, now },
    thread,
  );
  return outcome(res, (r) => ({ messageId: r.messageId }));
}

export const FINANCE_TOOL_HANDLERS = {
  finance_overview: read(overview),
  finance_mail_test: read(mailTest),
  finance_dossiers: read(dossiers),
  finance_dossier: read(dossier),
  finance_document_text: read(documentText),
  finance_proposals: read(proposals),
  finance_entries: read(entries),
  finance_bank_lines: read(bankLines),
  finance_report: read(report),
  finance_set_fields: setFields,
  finance_propose: propose,
  finance_post: post,
  finance_route: routeDossier,
  finance_dossier_act: dossierAct,
  finance_bank_act: bankAct,
  finance_reverse: reverse,
  finance_explain_difference: explainDifference,
  finance_settings: settings,
  finance_money_summary: read(moneyNow),
  finance_todo_digest: read(todoNow),
  finance_propose_answers: proposeAnswers,
  finance_add_document: addFile,
  finance_show_question: showQuestionCard,
} as const satisfies { [N in FinanceToolName]: (ctx: ToolContext, input: In<N>) => Promise<Out<N>> };
