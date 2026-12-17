/**
 * Finance in fixture mode (Whombat finance.md; docs/design-handoff/finance), over the real REST contract and kept in
 * memory (`financeFixtureWorld.ts` holds the world). Off by default, so every other screen stays as drawn (Finance then
 * doesn't answer and its place doesn't show). `seeded` is the mock's world, on; `new` is Finance switched off with
 * nothing in it yet.
 */
import type {
  BankPayItemChoice,
  DossierKind,
  FinanceAccount,
  FinanceAdministration,
  FinanceAnswerGroupBody,
  FinanceArchiveFolder,
  FinanceBankAccount,
  FinanceBankPayItemBody,
  FinanceBookPairBody,
  FinanceDeadlineFilerSetBody,
  FinanceDeadlineSetBody,
  FinanceDocument,
  FinanceDossier,
  FinanceImport,
  FinanceMailSource,
  FinanceProposal,
  FinanceSameSupplierBody,
  InvoiceFields,
  JsonValue,
  OpenItem,
  VatCode,
  VatRubricRow,
} from '@whombat/core';
import {
  api,
  type FinanceAdministrationChange,
  type FinanceItemAnswersBody,
  type FinanceSupplierChoiceBody,
  type FinanceSupplierChoicesBody,
  matchPath,
} from '@whombat/core/contracts';
import {
  addDays,
  addMonths,
  currencyExponent,
  fiscalYearOf,
  monthOf,
  periodRange,
  profitAndLoss,
  searchedAmount,
  setupLaterUntil,
  templateForForm,
  VAT_NL_RUBRIC_COVERAGE,
  vatPeriodOf,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { burrow } from '@whombat/fixtures';
import {
  financeAccountantSeeded,
  fixtureAccountant,
  fixtureAccountantUpload,
  seedAccountant,
} from './financeFixtureAccountant';
import { fixtureDossierAiConsent, handleFixtureAiReading, settleFixtureAi } from './financeFixtureAiReading';
import {
  fixtureAccountantReport,
  fixtureApplyBankAnswer,
  fixtureApplyChartTemplate,
  fixtureBankAnswers,
  fixtureCanAnswer,
  syncFixtureAdminVatSchemes,
} from './financeFixtureAnswers';
import { fixtureForget, fixtureLinksAnswer, fixtureSaveLink, seedBankLinks } from './financeFixtureBankLink';
import { createFixtureDeadlines, fixtureOpenItems } from './financeFixtureDeadlines';
import { fixtureAtRate, fixtureEcbRate, fixtureSuggestedRate } from './financeFixtureFx';
import {
  financeGuessesSeeded,
  fixtureBusinessReasons,
  fixtureItemAnswers,
  fixtureReceiptGroups,
  fixtureVatGuesses,
  seedGuesses,
  withFixtureReasons,
  withFixtureVatGuesses,
} from './financeFixtureGuesses';
import {
  fixtureEuKorCsv,
  fixtureIcpCsv,
  fixtureIcpReport,
  fixtureOverviewThresholds,
  fixtureThresholdsReport,
} from './financeFixtureIcpKor';
import {
  aboutInvoices,
  financeInvoiceGroupsSeeded,
  fixtureInvoiceAnswers,
  fixtureInvoiceGroups,
  seedInvoiceGroups,
} from './financeFixtureInvoiceGroups';
import { seedItemPayment } from './financeFixtureItemPayment';
import { fixtureMailTrial } from './financeFixtureMailTrial';
import { enrichFixtureOverviewFigures } from './financeFixtureMoneyPicture';
import { createPaymentRulesFixture, financePaymentRulesSeeded } from './financeFixturePaymentRules';
import { applyReadyCountsFiler } from './financeFixtureReadyCounts';
import {
  fixtureAnswerSameSupplier,
  fixtureSameSupplier,
  fixtureWaitsForBusiness,
} from './financeFixtureSameSupplier';
import {
  financeSameWaySeeded,
  fixtureAnswerSameWay,
  fixtureSameWayOffer,
  seedSameWay,
} from './financeFixtureSameWay';
import { fixtureDossierItem, seedUnpaidItem } from './financeFixtureStanding';
import { applyFixtureStartMode } from './financeFixtureStart';
import {
  fixtureSupplierChoice,
  fixtureSupplierChoices,
  seedSupplierCards,
} from './financeFixtureSupplierChoice';
import {
  financeSupplierHintOn,
  fixtureSupplierHint,
  seedSupplierHintExtras,
} from './financeFixtureSupplierHint';
import {
  businessFigures,
  fixtureBeforeStartDossiers,
  fixtureCanPaysItem,
  isUntouchedRuleDraft,
  todoAnswer,
  todoItems,
} from './financeFixtureTodo';
import type { FixtureSetupDismissals } from './financeFixtureTodoTop';
import { createVatFilingFixture } from './financeFixtureVatFiling';
import { fixtureAnswerGroup, fixtureBusinessGroups, seedWhichBusiness } from './financeFixtureWhichBusiness';
import {
  addDocument,
  addDossier,
  addEntry,
  addProposal,
  archiveListOf,
  archiveTreeOf,
  comparisonRows,
  dayOf,
  type FinanceFixtureKind,
  fixtureArrivalHold,
  fixtureHeldDraft,
  fixturePdf,
  HOLD,
  importSummary,
  line,
  openQuestions,
  periodsOf,
  problemsOf,
  RUBRIC_ROWS,
  seedAiSharedExtras,
  seedWorld,
  statusOf,
  summary,
  TRADE,
  trialBalance,
} from './financeFixtureWorld';
import { fixtureYearEnd } from './financeFixtureYearEnd';

export type { FinanceFixtureKind };

/** The visual suite's and a person's switch: `localStorage['whombat:fixture-finance']`. */
export const FINANCE_FIXTURE_KEY = 'whombat:fixture-finance';

/** Extra waiting documents for shared-source AI reading tests and review shots. */
export const FINANCE_AI_SHARED_FIXTURE_KEY = 'whombat:fixture-finance-ai-shared';

function financeAiSharedOn(option: boolean | undefined): boolean {
  if (option !== undefined) return option;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_AI_SHARED_FIXTURE_KEY) === '1';
  } catch {
    return false;
  }
}

const KINDS: readonly FinanceFixtureKind[] = ['off', 'seeded', 'new'];

/** `option`, else `VITE_FIXTURE_FINANCE`, else the switch in localStorage, else off. */
export function financeFixtureKind(option: FinanceFixtureKind | undefined): FinanceFixtureKind {
  if (option) return option;
  const env = import.meta.env.VITE_FIXTURE_FINANCE;
  if (KINDS.includes(env as FinanceFixtureKind)) return env as FinanceFixtureKind;
  try {
    const kept = typeof localStorage === 'undefined' ? null : localStorage.getItem(FINANCE_FIXTURE_KEY);
    if (KINDS.includes(kept as FinanceFixtureKind)) return kept as FinanceFixtureKind;
  } catch {
    // Storage may be shut: off.
  }
  return 'off';
}

/** The switch for “Which business?”'s groups in the seeded world: `localStorage['whombat:fixture-finance-groups']`. */
export const FINANCE_GROUPS_FIXTURE_KEY = 'whombat:fixture-finance-groups';

/** The switch for a booked invoice with its card payment under its row: `whombat:fixture-finance-item-payment`. */
export const FINANCE_ITEM_PAYMENT_FIXTURE_KEY = 'whombat:fixture-finance-item-payment';

function financeItemPaymentOn(option: boolean | undefined): boolean {
  if (option !== undefined) return option;
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_ITEM_PAYMENT_FIXTURE_KEY) === '1'
    );
  } catch {
    // Storage may be shut: off.
    return false;
  }
}

/** `VITE_FIXTURE_FINANCE_GROUPS`, else the switch in localStorage, else off. */
function financeGroupsSeeded(): boolean {
  if (import.meta.env.VITE_FIXTURE_FINANCE_GROUPS) return import.meta.env.VITE_FIXTURE_FINANCE_GROUPS === '1';
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_GROUPS_FIXTURE_KEY) === '1';
  } catch {
    // Storage may be shut: off.
    return false;
  }
}

const API = `/api/v1`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refuse = (status: number, code: string, financeCode: string, extra: Record<string, unknown> = {}) =>
  json({ error: { code, message: financeCode, details: { code: financeCode, ...extra } } }, status);
const notFound = () => json({ error: { code: 'not_found', message: 'Not here.' } }, 404);

/** Where fixture mode serves an original's bytes (not a box route: the session reads it as `finance-document`). */
export function fixtureOriginalPath(burrowSlug: string, documentId: string): string {
  return `${API}/burrows/${burrowSlug}/finance/documents/${documentId}/original`;
}

/* Answering ------------------------------------------------------------------------------------------------------- */

const f = api.finance;
type Ep = (typeof f)[keyof typeof f];
const ENDPOINTS = Object.values(f) as Ep[];

/** The fixture's address register (`finance.addressFind`): made-up streets. */
const FIXTURE_REGISTER: Record<string, { street: string; city: string }> = {
  '1234AB': { street: 'Voorbeeldstraat', city: 'Utrecht' },
  '1011AA': { street: 'Voorbeeldlaan', city: 'Amsterdam' },
};

export function createFinanceFixtures(
  options: {
    kind?: FinanceFixtureKind;
    now?: number;
    groups?: boolean;
    aiShared?: boolean;
    itemPayment?: boolean;
    supplierHint?: boolean;
    sameWay?: boolean;
    guesses?: boolean;
    invoiceGroups?: boolean;
    paymentRules?: boolean;
    accountant?: boolean;
  } = {},
) {
  const kind = financeFixtureKind(options.kind);
  const startedAt = options.now ?? Date.now();
  const world = seedWorld(startedAt, kind);
  if (kind === 'seeded' && (options.groups ?? financeGroupsSeeded())) seedWhichBusiness(world, startedAt);
  if (kind === 'seeded' && financeAiSharedOn(options.aiShared)) seedAiSharedExtras(world, startedAt);
  if (kind === 'seeded' && financeItemPaymentOn(options.itemPayment)) {
    seedItemPayment(world, startedAt);
    seedUnpaidItem(world, startedAt);
  }
  if (kind === 'seeded' && financeSupplierHintOn(options.supplierHint))
    seedSupplierHintExtras(world, startedAt);
  if (kind === 'seeded' && (options.sameWay ?? financeSameWaySeeded())) seedSameWay(world);
  // The accountant's documents, behind their own switch.
  if (kind === 'seeded' && financeAccountantSeeded(options.accountant)) seedAccountant(world);
  const payRules = createPaymentRulesFixture(
    world,
    kind === 'seeded' && (options.paymentRules ?? financePaymentRulesSeeded()),
    startedAt,
  );
  // Who files before the dates: a business that files itself has no handover date unless someone enters one.
  applyReadyCountsFiler(world);
  const deadlines = createFixtureDeadlines(world, startedAt);
  const links = seedBankLinks(world, startedAt, kind === 'seeded');
  applyFixtureStartMode(world, links);
  const suppliers = seedSupplierCards(world.accounts, kind === 'seeded');
  // First guesses and answers for many at once, behind their own switch.
  const guesses =
    kind === 'seeded' && financeGuessesSeeded(options.guesses)
      ? seedGuesses(world, suppliers, startedAt)
      : null;
  // A supplier's invoices asked together, behind their own switch.
  const invoiceGroups =
    kind === 'seeded' && financeInvoiceGroupsSeeded(options.invoiceGroups)
      ? seedInvoiceGroups(world, startedAt)
      : null;
  const adminChanges = new Map<string, FinanceAdministrationChange[]>();
  const today = () => new Date().toISOString().slice(0, 10);

  async function body<T>(req: Request): Promise<T> {
    const text = await req.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  const adminOf = (id: string | undefined) => world.admins.find((a) => a.id === id);
  const dossierOf = (id: string | undefined) => world.dossiers.find((d) => d.id === id);
  const proposalOf = (id: string | undefined) => world.proposals.find((p) => p.id === id);
  const stale = (current: unknown) => refuse(409, 'conflict', 'stale', { current });
  const bump = (d: FinanceDossier) => {
    d.version += 1;
    d.updatedAt = new Date().toISOString();
  };
  // A VAT line answered from the return: its entry was reversed and copied with the code. The same key answers again.
  const answered = new Set<string>();
  const corrected = new Set<string>();
  const vatAnswers = new Map<string, unknown>();
  const vatFiling = createVatFilingFixture(world);
  // A purchase invoice whose arrival is asked holds its draft, as the box does: To do, its page and approval agree.
  world.arrivalHold = (dossierId) => vatFiling.hold(dossierId, today());
  // What the owner left out of To do's setup list, by business.
  const setupDismissed: FixtureSetupDismissals = new Map();
  /**
   * The bank line that pays a document, as the box finds it: one of its business for the invoice's total, naming its
   * number or its supplier, with that line's draft or booking.
   */
  const paymentOf = (d: FinanceDossier) => {
    const gross = d.fields.totalGross;
    if (!d.administrationId || gross === null) return null;
    const number = d.fields.invoiceNumber;
    const party = (d.kind.startsWith('sales') ? d.fields.buyer.name : d.fields.supplier.name)?.toLowerCase();
    const found = world.lines.filter(
      (l) =>
        l.administrationId === d.administrationId &&
        Math.abs(l.amount) === gross &&
        l.status !== 'ignored' &&
        ((!!number && l.description.includes(number)) ||
          (!!party && l.counterpartyName?.toLowerCase() === party)),
    );
    const [bankLine] = found;
    if (!bankLine || found.length > 1) return null;
    return { bankLine, proposal: proposalOf(bankLine.proposalId ?? undefined) ?? null };
  };
  const answerQuestions = (d: FinanceDossier) => {
    for (const q of d.questions) if (q.status === 'open') q.status = 'answered';
  };
  // The owner's answer to “Which business?”: a business, or private (for none of them).
  const routeTo = (d: FinanceDossier, administrationId: string) => {
    d.administrationId = administrationId;
    d.routing = {
      decision: 'assigned',
      rule: 'person',
      evidence: [],
      candidates: [administrationId],
      reason: null,
    };
    for (const q2 of d.questions) {
      if (q2.reason === 'choose_administration') q2.status = 'answered';
      q2.administrationId = administrationId;
    }
    bump(d);
  };
  // Private leaves the business it was in, if any.
  const putPrivate = (d: FinanceDossier) => {
    d.administrationId = null;
    d.status = 'not_invoice';
    d.setAside = true;
    d.private = true;
    delete d.beforeStart;
    answerQuestions(d);
    bump(d);
  };

  /** The payment To do knows for each invoice, as its items carry it. */
  const paidFromOf = () =>
    new Map(
      todoItems(world, today(), deadlines).flatMap((i) =>
        i.dossier && i.paidFrom ? [[i.dossier.id, i.paidFrom] as const] : [],
      ),
    );

  function post(p: FinanceProposal) {
    const entry = addEntry(world, p.administrationId, p.entryDate, p.kind, p.description, p.lines);
    entry.proposalId = p.id;
    p.status = 'posted';
    p.version += 1;
    p.entryId = entry.id;
    p.approvedAt = new Date().toISOString();
    const d = dossierOf(p.dossierId ?? undefined);
    if (d) {
      d.status = 'booked';
      answerQuestions(d);
      bump(d);
    }
    const l = world.lines.find((x) => x.id === p.bankLineId);
    if (l) l.status = 'booked';
    return entry;
  }

  async function answer(ep: Ep, params: Record<string, string>, query: URLSearchParams, req: Request) {
    const q = (k: string) => query.get(k) ?? undefined;
    switch (ep.id) {
      case f.status.id:
        return json(statusOf(world));
      case f.setEnabled.id: {
        world.enabled = (await body<{ enabled: boolean }>(req)).enabled;
        return json(statusOf(world));
      }
    }
    if (!world.enabled) return refuse(409, 'conflict', 'finance_off');
    switch (ep.id) {
      case f.administrationsList.id:
        return json({ administrations: world.admins });
      case f.administrationsGet.id: {
        const a = adminOf(params.administrationId);
        return a ? json({ administration: a, changes: adminChanges.get(a.id) ?? [] }) : notFound();
      }
      case f.addressFind.id: {
        // A made-up address register: one street at each of two postcodes, every number on it.
        const code = (q('postcode') ?? '').toUpperCase().replace(/\s/g, '');
        const at = FIXTURE_REGISTER[code];
        const address = at
          ? {
              street: `${at.street} ${(q('number') ?? '').trim()}`,
              postcode: `${code.slice(0, 4)} ${code.slice(4)}`,
              city: at.city,
            }
          : null;
        return json({ address });
      }
      case f.administrationsCreate.id: {
        const { chart, ...input } = await body<FinanceAdministration & { chart?: string }>(req);
        if (world.admins.some((a) => a.name === input.name)) return refuse(409, 'conflict', 'name_taken');
        const id = `fad_fxnew${world.next++}`;
        const at = new Date().toISOString();
        const resolvedChart = chart === 'empty' ? null : templateForForm(input.formKind ?? null);
        const a: FinanceAdministration = {
          ...input,
          id,
          version: 1,
          ledgerOfRecord: { kind: 'whombat' },
          chartTemplate: resolvedChart,
          createdAt: at,
          updatedAt: at,
        };
        world.admins.push(a);
        if (resolvedChart) fixtureApplyChartTemplate(world, a, resolvedChart);
        return json({ administration: a }, 201);
      }
      case f.administrationsUpdate.id: {
        const a = adminOf(params.administrationId);
        if (!a) return notFound();
        const b = await body<{
          expectedVersion: number;
          changes: Partial<FinanceAdministration>;
          effectiveFrom?: string;
        }>(req);
        if (b.expectedVersion !== a.version) return stale(a);
        const prevFiling = a.vatFiling ?? null;
        const diff: Record<string, { from: JsonValue; to: JsonValue }> = {};
        for (const [k, to] of Object.entries(b.changes)) {
          if (to === undefined) continue;
          const from = ((a as Record<string, unknown>)[k] ?? null) as JsonValue;
          if (JSON.stringify(from) !== JSON.stringify(to)) diff[k] = { from, to: to as JsonValue };
        }
        const at = new Date().toISOString();
        Object.assign(a, b.changes, { version: a.version + 1, updatedAt: at });
        syncFixtureAdminVatSchemes(a, b.changes, prevFiling, b.effectiveFrom, today());
        if (Object.keys(diff).length > 0) {
          const prev = adminChanges.get(a.id) ?? [];
          adminChanges.set(a.id, [
            {
              id: `fch_fx${world.next++}`,
              administrationId: a.id,
              version: a.version,
              effectiveFrom: b.effectiveFrom ?? null,
              changed: diff,
              at,
            },
            ...prev,
          ]);
        }
        return json({ administration: a });
      }
      case f.accountsList.id: {
        const a = adminOf(params.administrationId);
        if (!a) return notFound();
        // In code order, a page at a time after the cursor's code, as the box lists them.
        const after = q('cursor');
        const limit = Number(q('limit') ?? 200);
        const rest = world.accounts
          .filter((x) => x.administrationId === a.id && (!after || x.code > after))
          .sort((x, y) => x.code.localeCompare(y.code));
        const accounts = rest.slice(0, limit);
        return json({
          administrationVersion: a.version,
          accounts,
          nextCursor: rest.length > limit ? (accounts.at(-1)?.code ?? null) : null,
        });
      }
      case f.accountsUpsert.id:
      case f.accountsApplyTemplate.id: {
        const a = adminOf(params.administrationId);
        if (!a) return notFound();
        const b = await body<{
          expectedVersion: number;
          template?: string;
          accounts?: Omit<FinanceAccount, 'id' | 'administrationId'>[];
        }>(req);
        if (b.expectedVersion !== a.version) return stale(a);
        // The answer names the accounts added or changed, as the box's does: never the whole chart.
        const resolvedTemplate = b.template ? templateForForm(a.formKind ?? null) : null;
        const changed: FinanceAccount[] = resolvedTemplate
          ? fixtureApplyChartTemplate(world, a, resolvedTemplate)
          : [];
        if (resolvedTemplate && changed.length > 0 && !a.chartTemplate) {
          a.chartTemplate = resolvedTemplate;
        }
        for (const input of b.accounts ?? []) {
          const kept = world.accounts.find((x) => x.administrationId === a.id && x.code === input.code);
          if (kept) changed.push(Object.assign(kept, input));
          else {
            const added = { ...input, id: `fac_fx${world.next++}`, administrationId: a.id };
            world.accounts.push(added);
            changed.push(added);
          }
        }
        a.version += 1;
        return json({ administrationVersion: a.version, accounts: changed });
      }
      case f.bankAccountsList.id: {
        const only = q('administrationId');
        return json({ bankAccounts: world.banks.filter((b) => !only || b.administrationId === only) });
      }
      case f.bankAccountsUpsert.id: {
        const b = await body<Omit<FinanceBankAccount, 'administrationId' | 'id'> & { id?: string }>(req);
        if (world.banks.some((x) => x.iban === b.iban && x.id !== b.id))
          return refuse(409, 'conflict', 'iban_taken');
        const kept = world.banks.find((x) => x.id === b.id);
        if (kept) Object.assign(kept, b);
        else
          world.banks.push({
            ...b,
            id: `fbk_fx${world.next++}`,
            administrationId: params.administrationId as string,
          });
        return json({ bankAccount: kept ?? world.banks[world.banks.length - 1] });
      }
      case f.periodsList.id: {
        const a = adminOf(params.administrationId);
        if (!a) return notFound();
        const year = Number(q('year') ?? fiscalYearOf(today(), a.fiscalYearStartMonth));
        return json({ administrationId: a.id, year, periods: periodsOf(world, a, year) });
      }
      case f.periodsClose.id:
      case f.periodsReopen.id: {
        const a = adminOf(params.administrationId);
        const period = params.period as string;
        if (!a) return notFound();
        if (ep.id === f.periodsClose.id) {
          if (world.reopened[a.id]?.period === period) world.reopened[a.id] = null;
          else world.closed[a.id] = period;
        } else {
          const { reason } = await body<{ reason: string }>(req);
          world.reopened[a.id] = { period, at: new Date().toISOString(), reason };
        }
        const p = periodsOf(world, a, fiscalYearOf(`${period}-01`, a.fiscalYearStartMonth)).find(
          (x) => x.period === period,
        );
        return json({ period: p, proposalsToDraft: 0 });
      }
      case f.documentsUpload.id: {
        const b = await body<{
          name: string;
          size: number;
          purpose: 'dossier' | 'import' | 'keep' | 'accountant' | 'accountant_zip';
          administrationId?: string;
        }>(req);
        // The accountant's documents: one of them, or a ZIP held for review.
        const forAccountant = fixtureAccountantUpload(world, b);
        if (forAccountant) return json({ upload: forAccountant });
        const documentId = addDocument(
          world,
          b.name,
          b.name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream',
          'upload',
          null,
        );
        if (b.purpose === 'dossier' || b.purpose === 'keep') {
          // A document to keep is no invoice, in the business it was added in, asking nothing.
          const keep = b.purpose === 'keep';
          addDossier(world, {
            key: `up${world.next++}`,
            sup: b.name.replace(/\.[a-z]+$/i, ''),
            no: null,
            date: today(),
            gross: null,
            rate: null,
            admin: keep ? (b.administrationId ?? null) : null,
            status: keep ? 'not_invoice' : 'new',
            ...(keep ? { kind: 'other' as const } : {}),
          });
          const d = world.dossiers[world.dossiers.length - 1] as FinanceDossier;
          d.documents = [
            {
              document: world.documents.find((x) => x.id === documentId) as FinanceDocument,
              role: 'original',
            },
          ];
        }
        const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
        return json({
          upload: {
            id: `fup_fx${world.next++}`,
            name: b.name,
            size: b.size,
            received: 0,
            status: 'uploading',
            documentId,
            expiresAt,
          },
        });
      }
      case f.documentsGet.id: {
        const document = world.documents.find((x) => x.id === params.documentId);
        if (!document) return notFound();
        return json({
          document,
          sources: [{ source: document.source, name: document.name, seenAt: document.receivedAt }],
          dossierIds: world.dossiers
            .filter((d) => d.documents.some((x) => x.document.id === document.id))
            .map((d) => d.id),
        });
      }
      case f.documentsContent.id: {
        const text = world.texts.get(params.documentId as string);
        return json({
          documentId: params.documentId,
          status: text ? 'read' : 'none',
          pageCount: text ? 1 : null,
          pages: text ? [{ page: 1, text }] : [],
          truncated: false,
        });
      }
      case f.archiveTree.id:
        return json(archiveTreeOf(world));
      case f.archiveList.id: {
        const staging = q('staging') === 'true' || q('staging') === '1';
        const admin = q('administrationId') ?? null;
        if (!admin && !staging) return refuse(400, 'bad_request', 'no_business');
        return json(
          archiveListOf(world, {
            admin: staging ? null : admin,
            year: Number(q('year')),
            folder: q('folder') as FinanceArchiveFolder,
            cursor: Number(q('cursor')?.replace('p', '') ?? 0),
            limit: Number(q('limit') ?? 100),
          }),
        );
      }
      case f.dossiersList.id: {
        const only = q('administrationId');
        const staging = q('staging') === 'true' || q('staging') === '1';
        const st = q('status');
        const todo = q('todo') === 'true' || q('todo') === '1';
        // What is put aside is a list of its own, as on a box.
        const aside = q('aside') === 'true' || q('aside') === '1';
        const typed = (q('q') ?? '').trim().toLowerCase();
        const limit = Number(q('limit') ?? 50);
        const start = Number(q('cursor')?.replace('p', '') ?? 0);
        const inScope = world.dossiers.filter(
          (d) => (!only || d.administrationId === only) && (!staging || d.administrationId === null),
        );
        const scoped = inScope.filter((d) => !d.setAside === !aside);
        const asideCount = inScope.filter((d) => d.setAside).length;
        const settled = (d: FinanceDossier) => ['booked', 'not_invoice', 'duplicate'].includes(d.status);
        // As the box matches what was typed: the name shown, the number, or the total in the invoice's own decimals.
        const matches = (d: FinanceDossier) => {
          const s = summary(d);
          const cents = searchedAmount(typed, currencyExponent(s.currency));
          return (
            (s.counterpartyName ?? '').toLowerCase().includes(typed) ||
            (s.invoiceNumber ?? '').toLowerCase().includes(typed) ||
            (cents !== null && s.totalGross !== null && Math.abs(s.totalGross) === cents)
          );
        };
        const rows = scoped
          .filter((d) => (!st || d.status === st) && (!todo || !settled(d)) && (!typed || matches(d)))
          .sort((a, b) =>
            (b.fields.issueDate ?? b.createdAt).localeCompare(a.fields.issueDate ?? a.createdAt),
          );
        return json({
          dossiers: rows.slice(start, start + limit).map(summary),
          nextCursor: start + limit < rows.length ? `p${start + limit}` : null,
          ...(start === 0
            ? {
                counts: {
                  all: scoped.length,
                  todo: scoped.filter((d) => !settled(d)).length,
                  booked: scoped.filter((d) => d.status === 'booked').length,
                  not: scoped.filter((d) => d.status === 'not_invoice').length,
                  ...(asideCount > 0 ? { aside: asideCount } : {}),
                },
              }
            : {}),
        });
      }
      case f.dossiersGet.id: {
        const d = dossierOf(params.dossierId);
        if (!d) return notFound();
        // The payment To do knows of an invoice that waits for “Which business?”.
        const asks = d.questions.some((x) => x.reason === 'choose_administration' && x.status === 'open');
        const paidFrom = asks ? paidFromOf().get(d.id) : undefined;
        const aiConsent = fixtureDossierAiConsent(d, world.admins, world.mail);
        const admin = adminOf(d.administrationId ?? undefined);
        const supplierHint = fixtureSupplierHint(world, d);
        const item = fixtureDossierItem(world, d, paymentOf(d));
        const businessReasons =
          guesses && asks ? fixtureBusinessReasons(d, paidFrom?.administrationId ?? null) : null;
        return json({
          dossier: d,
          payment: paymentOf(d),
          ecbRate: fixtureEcbRate(d, admin),
          suggestedRate: fixtureSuggestedRate(d, admin, world.lines),
          ...(paidFrom ? { paidFrom } : {}),
          ...(aiConsent ? { aiConsent } : {}),
          ...(supplierHint ? { supplierHint } : {}),
          ...(businessReasons ? { businessReasons } : {}),
          ...(item ? { item } : {}),
        });
      }
      case f.dossiersUpdateFields.id: {
        const d = dossierOf(params.dossierId);
        if (!d) return notFound();
        const b = await body<{ expectedVersion: number; fields: InvoiceFields; kind?: DossierKind }>(req);
        if (b.expectedVersion !== d.version) return stale(d);
        d.fields = b.fields;
        if (b.kind) d.kind = b.kind;
        settleFixtureAi(d, (b as { confirmAi?: boolean }).confirmAi ? 'fields' : null, json);
        for (const c of d.checks) c.ok = true;
        for (const q2 of d.questions)
          if (q2.reason !== 'choose_administration' && q2.status === 'open') q2.status = 'answered';
        bump(d);
        return json({ dossier: d });
      }
      case f.dossiersRoute.id: {
        const d = dossierOf(params.dossierId);
        if (!d) return notFound();
        const b = await body<{ expectedVersion: number; administrationId: string }>(req);
        if (b.expectedVersion !== d.version) return stale(d);
        const waited = fixtureWaitsForBusiness(d);
        routeTo(d, b.administrationId);
        const given = { to: 'business' as const, administrationId: b.administrationId };
        return json({ dossier: d, ...(waited ? fixtureSameSupplier(world.dossiers, d, given) : {}) });
      }
      case f.dossiersSameSupplier.id: {
        const d = dossierOf(params.dossierId);
        if (!d) return notFound();
        const b = await body<FinanceSameSupplierBody>(req);
        const done = fixtureAnswerSameSupplier(world.dossiers, d, b, (one, answer) =>
          answer.to === 'business' ? routeTo(one, answer.administrationId) : putPrivate(one),
        );
        return done ? json(done) : refuse(409, 'conflict', 'not_ready', { reason: 'same_supplier_changed' });
      }
      case f.dossiersAnswerGroup.id: {
        const b = await body<FinanceAnswerGroupBody>(req);
        const done = fixtureAnswerGroup(world, b, (one, answer) =>
          answer.to === 'business' ? routeTo(one, answer.administrationId) : putPrivate(one),
        );
        return done ? json(done) : notFound();
      }
      case f.dossiersAct.id: {
        const d = dossierOf(params.dossierId);
        if (!d) return notFound();
        const b = await body<{ action: string; expectedVersion: number; of?: string }>(req);
        if (b.expectedVersion !== d.version) return stale(d);
        const aiRefused = b.action === 'ready' ? settleFixtureAi(d, 'ready', json) : null;
        if (aiRefused) return aiRefused;
        if (b.action === 'private') {
          // For none of the businesses: put aside as private.
          const waited = fixtureWaitsForBusiness(d);
          putPrivate(d);
          return json({
            dossier: d,
            ...(waited ? fixtureSameSupplier(world.dossiers, d, { to: 'private' }) : {}),
          });
        }
        if (b.action === 'not_invoice') {
          d.status = 'not_invoice';
          delete d.beforeStart;
        } else if (b.action === 'duplicate') {
          d.status = 'duplicate';
          d.duplicateOf = b.of ?? null;
          delete d.beforeStart;
        } else if (b.action === 'ready' || b.action === 'not_duplicate') d.status = 'ready';
        else if (b.action === 'reopen') {
          d.status = 'needs_review';
          delete d.setAside;
          delete d.private;
          delete d.beforeStart;
        }
        if (b.action !== 'reopen') answerQuestions(d);
        bump(d);
        return json({ dossier: d });
      }
      case f.dossiersSetAsideBeforeStart.id: {
        const a = adminOf(params.administrationId);
        if (!a) return notFound();
        const b = await body<{ expectedStartDate: string }>(req);
        if (b.expectedStartDate !== a.startDate) return stale(a);
        const eligible = fixtureBeforeStartDossiers(world, a.id);
        let supersededDrafts = 0;
        for (const d of eligible) {
          const draft = world.proposals.find((p) => p.dossierId === d.id && p.status === 'draft');
          if (draft && isUntouchedRuleDraft(draft)) {
            draft.status = 'superseded';
            draft.version += 1;
            supersededDrafts += 1;
          }
          d.status = 'not_invoice';
          d.beforeStart = true;
          delete d.setAside;
          delete d.private;
          d.proposalId = null;
          answerQuestions(d);
          bump(d);
        }
        const skippedEdited = world.dossiers.filter((d) => {
          if (d.administrationId !== a.id || !d.fields.issueDate || d.fields.issueDate >= a.startDate)
            return false;
          const draft = world.proposals.find((p) => p.dossierId === d.id && p.status === 'draft');
          return !!draft && !isUntouchedRuleDraft(draft);
        }).length;
        return json({
          setAside: eligible.length,
          supersededDrafts,
          skippedEdited,
          remaining: 0,
        });
      }
      case f.questionsList.id: {
        const only = q('administrationId');
        const staging = q('staging') === 'true' || q('staging') === '1';
        const reason = q('reason');
        const questions = openQuestions(world).filter(
          (x) =>
            (!only || x.administrationId === only) &&
            (!staging || x.administrationId === null) &&
            (!reason || x.reason === reason),
        );
        const limit = Number(q('limit') ?? 50);
        const start = Number(q('cursor')?.replace('p', '') ?? 0);
        const page = questions.slice(start, start + limit);
        const named = new Set(page.map((x) => x.bankLineId).filter(Boolean));
        const about = new Set(page.map((x) => x.dossierId).filter(Boolean));
        const admins = [...new Set(questions.map((x) => x.administrationId))];
        return json({
          questions: page,
          nextCursor: start + limit < questions.length ? `p${start + limit}` : null,
          bankLines: world.lines.filter((l) => named.has(l.id)),
          dossiers: world.dossiers.filter((d) => about.has(d.id)).map(summary),
          ...(start === 0
            ? {
                counts: admins.map((id) => ({
                  administrationId: id,
                  count: questions.filter((x) => x.administrationId === id).length,
                })),
              }
            : {}),
        });
      }
      // To do and the overview's figures, from the stand-in in financeFixtureTodo.ts.
      case f.todo.id: {
        // The invoices a group's card stands for, beside every business.
        const grouped = new Set(
          q('administrationId')
            ? []
            : fixtureBusinessGroups(world, () => null).flatMap((g) => g.dossiers.map((d) => d.id)),
        );
        // Payment groups, invoice waits and what the rules booked, behind their own switch.
        const page = {
          ...payRules.todo(
            todoAnswer(world, query, today(), deadlines, links, suppliers, setupDismissed, grouped),
            query,
            today(),
          ),
          ...(guesses ? fixtureReceiptGroups(guesses, query) : {}),
          ...(invoiceGroups ? fixtureInvoiceGroups(invoiceGroups, query) : {}),
        };
        // “Which business?” in groups, on the first page of everything or of that question's own list; not beside the
        // filter to a VAT period.
        const groupsShown =
          !q('cursor') &&
          !q('administrationId') &&
          !q('only') &&
          !q('period') &&
          (!q('group') || q('group') === 'choice') &&
          (!q('reason') || q('reason') === 'choose_administration');
        if (!groupsShown) return json(page);
        const paid = paidFromOf();
        const businessGroups = fixtureBusinessGroups(world, (d) => paid.get(d.id)?.administrationId ?? null);
        return json({
          ...page,
          businessGroups: guesses ? withFixtureReasons(businessGroups) : businessGroups,
        });
      }
      case f.supplierChoices.id:
        return json(
          fixtureSupplierChoices(suppliers, world.accounts, await body<FinanceSupplierChoicesBody>(req)),
        );
      case f.itemAnswers.id: {
        const b = await body<FinanceItemAnswersBody>(req);
        if (invoiceGroups && aboutInvoices(invoiceGroups, b))
          return json(fixtureInvoiceAnswers(invoiceGroups, b));
        return guesses ? json(fixtureItemAnswers(guesses, b)) : notFound();
      }
      case f.supplierChoice.id: {
        const b = await body<FinanceSupplierChoiceBody>(req);
        const done = fixtureSupplierChoice(suppliers, world.accounts, params.counterpartyId ?? '', b);
        if (done === 'stale') return refuse(409, 'conflict', 'stale');
        if (done === 'bad_account') return refuse(400, 'bad_request', 'invalid');
        return json(done);
      }
      case f.overview.id: {
        const only = q('administrationId');
        const day = today();
        const businesses = [];
        for (const a of world.admins) {
          if (only && a.id !== only) continue;
          const read = async (ep: Ep, extra: Record<string, string>) =>
            (await answer(ep, {}, new URLSearchParams({ administrationId: a.id, ...extra }), req)).json();
          const vat = (await read(f.reportsVat, { period: vatPeriodOf(day, a.vatPeriod) })) as {
            rubrics: VatRubricRow[];
            toReview: unknown[];
            vatGuesses?: number;
          };
          const open = (await read(f.reportsOpenItems, {})) as { items: OpenItem[] };
          // Trading claims VAT back this quarter, as the mock has it; Holding pays what its return says.
          const vat5g = a.id === TRADE ? -21400 : (vat.rubrics.find((r) => r.rubric === '5g')?.vat ?? 0);
          const figures = businessFigures(world, a.id, day, {
            vat5g,
            toReview: a.id === TRADE ? 0 : vat.toReview.length,
            items: open.items,
            deadlines,
          });
          const thresholds = fixtureOverviewThresholds(a, day);
          const enriched = figures
            ? enrichFixtureOverviewFigures(
                world,
                a,
                {
                  ...figures,
                  setAside: vatFiling.setAside(a.id, {
                    vat5g,
                    result: figures.result.amount,
                    beforeCorporateTax: figures.result.beforeCorporateTax,
                    today: day,
                  }),
                },
                {
                  today: day,
                  items: open.items,
                  isFiled: (p) => vatFiling.isFiled(a.id, p),
                  toReview: a.id === TRADE ? 0 : vat.toReview.length,
                  ...(vat.vatGuesses !== undefined ? { vatGuesses: vat.vatGuesses } : {}),
                },
              )
            : figures;
          businesses.push(enriched && thresholds.length > 0 ? { ...enriched, thresholds } : enriched);
        }
        return json({ businesses });
      }
      case f.deadlinesList.id:
        return json(deadlines.list(today(), q('administrationId'), q('period')));
      case f.deadlinesSet.id: {
        const b = await body<FinanceDeadlineSetBody>(req);
        const res = deadlines.set(params.administrationId as string, b, today());
        if (!res.ok) {
          return res.status === 404
            ? notFound()
            : refuse(
                400,
                'bad_request',
                res.reason ?? 'invalid',
                res.reason ? { reason: res.reason } : undefined,
              );
        }
        return json(res.data);
      }
      case f.deadlineFilerSet.id: {
        const b = await body<FinanceDeadlineFilerSetBody>(req);
        const res = deadlines.setFiler(params.administrationId as string, b, today());
        return res ? json(res) : notFound();
      }
      case f.proposalsList.id: {
        const only = q('administrationId');
        const st = q('status');
        const proposals = world.proposals.filter(
          (p) =>
            (!only || p.administrationId === only) &&
            (!st || p.status === st) &&
            (!q('dossierId') || p.dossierId === q('dossierId')) &&
            (!q('bankLineId') || p.bankLineId === q('bankLineId')),
        );
        // Newest first, as the box lists them.
        proposals.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const limit = Number(q('limit') ?? 50);
        const start = Number(q('cursor')?.replace('p', '') ?? 0);
        return json({
          proposals: proposals.slice(start, start + limit).map((p) => fixtureHeldDraft(world, p)),
          nextCursor: start + limit < proposals.length ? `p${start + limit}` : null,
          ...(start === 0 ? { total: proposals.length } : {}),
        });
      }
      case f.proposalsGet.id: {
        const p = proposalOf(params.proposalId);
        return p ? json({ proposal: fixtureHeldDraft(world, p) }) : notFound();
      }
      case f.proposalsCreate.id: {
        const b = await body<Omit<FinanceProposal, 'id' | 'status' | 'version' | 'madeBy' | 'problems'>>(req);
        const p = addProposal(world, b.administrationId, b.kind, b.entryDate, b.description, b.lines);
        p.dossierId = b.dossierId ?? null;
        p.bankLineId = b.bankLineId ?? null;
        p.invoiceNumber = b.invoiceNumber ?? null;
        return json({ proposal: p }, 201);
      }
      case f.proposalsUpdate.id: {
        const p = proposalOf(params.proposalId);
        if (!p) return notFound();
        const { expectedVersion, fxRate, ...changes } = await body<
          Partial<FinanceProposal> & { expectedVersion: number; fxRate?: string }
        >(req);
        if (expectedVersion !== p.version) return stale(p);
        if (fxRate !== undefined) {
          // As the box does: every amount in the invoice's currency converted again, the ECB's rate keeping its day.
          const d = dossierOf(p.dossierId ?? undefined);
          const at = d
            ? fixtureAtRate(p, fxRate, fixtureEcbRate(d, adminOf(d.administrationId ?? undefined)))
            : null;
          if (!at || 'refused' in at)
            return refuse(400, 'bad_request', 'fx_rate', at ? { reason: at.refused } : {});
          Object.assign(changes, at, { madeBy: 'person', edited: true });
        } else if (changes.lines && !changes.lines.some((l) => l.fxSource === 'ecb')) changes.fxDate = null;
        Object.assign(p, changes, { version: p.version + 1, updatedAt: new Date().toISOString() });
        p.problems = problemsOf(p.lines);
        return json({ proposal: p });
      }
      case f.proposalsApprove.id: {
        const p = proposalOf(params.proposalId);
        if (!p) return notFound();
        const b = await body<{ expectedVersion: number }>(req);
        if (b.expectedVersion !== p.version) return stale(p);
        if (p.problems.length) return refuse(409, 'conflict', 'proposal_problems', { problems: p.problems });
        const held = fixtureArrivalHold(world, p);
        if (held) return refuse(409, 'conflict', 'not_ready', { reason: held });
        const closed = world.closed[p.administrationId];
        if (
          closed &&
          monthOf(p.entryDate) <= closed &&
          world.reopened[p.administrationId]?.period !== monthOf(p.entryDate)
        )
          return refuse(409, 'conflict', 'closed_period');
        const entry = post(p);
        return json({ proposal: p, entry });
      }
      case f.proposalsReject.id: {
        const p = proposalOf(params.proposalId);
        if (!p) return notFound();
        const b = await body<{ expectedVersion: number; reason?: string }>(req);
        if (b.expectedVersion !== p.version) return stale(p);
        p.status = 'rejected';
        p.version += 1;
        p.rejectReason = b.reason?.trim() ? b.reason.trim().slice(0, 300) : null;
        const d = dossierOf(p.dossierId ?? undefined);
        // As the server does: the dossier lets go of the draft and is ready for another.
        if (d?.proposalId === p.id) {
          d.proposalId = null;
          if (d.status === 'proposed') d.status = 'ready';
          bump(d);
        }
        const l = world.lines.find((x) => x.id === p.bankLineId);
        if (l) {
          l.status = 'new';
          l.proposalId = null;
        }
        return json({ proposal: p });
      }
      case f.entriesList.id: {
        const only = q('administrationId');
        const from = q('from');
        const to = q('to');
        const account = q('accountCode');
        const entries = world.entries
          .filter(
            (e) =>
              e.administrationId === only &&
              (!from || e.entryDate >= from) &&
              (!to || e.entryDate <= to) &&
              (!account || e.lines.some((l) => l.accountCode === account)),
          )
          .sort((a, b) => b.number - a.number);
        const limit = Number(q('limit') ?? 50);
        const start = Number(q('cursor')?.replace('p', '') ?? 0);
        return json({
          entries: entries.slice(start, start + limit),
          nextCursor: start + limit < entries.length ? `p${start + limit}` : null,
          ...(start === 0 ? { total: entries.length } : {}),
        });
      }
      case f.entriesGet.id: {
        const e = world.entries.find((x) => x.id === params.entryId);
        if (!e) return notFound();
        // Where it came from, as the box works it out: the draft, its document, its bank line and statement.
        const p = world.proposals.find((x) => x.entryId === e.id) ?? null;
        const d = dossierOf(p?.dossierId ?? undefined);
        const bankLine = world.lines.find((l) => l.id === p?.bankLineId);
        const statement = world.statements.find((x) => x.id === bankLine?.statementId);
        return json({
          entry: e,
          trail: {
            proposal: p,
            dossierId: p?.dossierId ?? null,
            documentIds: [
              ...(d?.documents.map((x) => x.document.id) ?? []),
              ...(statement ? [statement.documentId] : []),
            ],
            bankLineIds: bankLine ? [bankLine.id] : [],
            approval:
              p?.approvedAt && p.version > 1
                ? { at: p.approvedAt, by: null, decisionRef: null, version: p.version - 1 }
                : null,
            importId: e.importId,
          },
        });
      }
      case f.entriesReverse.id: {
        const e = world.entries.find((x) => x.id === params.entryId);
        if (!e) return notFound();
        const b = await body<{ entryDate: string; reason: string }>(req);
        const reversal = addEntry(
          world,
          e.administrationId,
          b.entryDate,
          e.kind,
          e.description,
          e.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
        );
        reversal.reversesEntryId = e.id;
        reversal.reason = b.reason.slice(0, 300);
        e.reversedByEntryId = reversal.id;
        return json({ entry: e, reversal });
      }
      case f.entriesSetVat.id: {
        const e = world.entries.find((x) => x.id === params.entryId);
        if (!e) return notFound();
        const b = await body<{ lineId: string; vatCode: VatCode; idempotencyKey: string }>(req);
        const again = vatAnswers.get(b.idempotencyKey);
        if (again) return json(again);
        if (!e.lines.some((l) => l.id === b.lineId) || e.reversedByEntryId) return stale({ entry: e });
        const month = monthOf(e.entryDate);
        const closed = world.closed[e.administrationId];
        if (closed && month <= closed) return refuse(409, 'conflict', 'closed_period');
        const plain = e.lines.map((l) => ({ ...l, id: undefined, lineNo: undefined }));
        const reversal = addEntry(
          world,
          e.administrationId,
          e.entryDate,
          e.kind,
          e.description,
          plain.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
        );
        reversal.reversesEntryId = e.id;
        reversal.reversesNumber = e.number;
        reversal.reason = 'VAT code changed';
        e.reversedByEntryId = reversal.id;
        e.reversedByNumber = reversal.number;
        const correction = addEntry(
          world,
          e.administrationId,
          e.entryDate,
          e.kind,
          e.description,
          e.lines.map((l) => ({
            ...l,
            vatCode: l.id === b.lineId ? b.vatCode : l.vatCode,
            vatRate: l.id === b.lineId && b.vatCode === 'none' ? null : l.vatRate,
          })),
        );
        corrected.add(correction.id);
        answered.add(e.id);
        const answer = { entry: e, reversal, correction };
        vatAnswers.set(b.idempotencyKey, answer);
        return json(answer);
      }
      case f.bankStatements.id: {
        const only = q('administrationId');
        return json({
          statements: world.statements.filter((s) => !only || s.administrationId === only),
          nextCursor: null,
        });
      }
      case f.bankLines.id: {
        const only = q('administrationId');
        const lineId = q('bankLineId');
        const st = q('status');
        const open = q('open') === 'true';
        const lines = world.lines.filter(
          (l) =>
            (!only || l.administrationId === only) &&
            (!lineId || l.id === lineId) &&
            (!st || l.status === st) &&
            (!open || l.status !== 'booked'),
        );
        if (!open) return json({ lines, nextCursor: null });
        // The queue, as the box answers it: not booked yet, a page at a time, with true counts and the page's drafts.
        const limit = Number(q('limit') ?? 200);
        const start = Number(q('cursor')?.replace('p', '') ?? 0);
        const page = lines.slice(start, start + limit).map((l) => ({
          ...l,
          canPaysItem: fixtureCanPaysItem(world, l),
          canAnswer: fixtureCanAnswer(world, l),
        }));
        const waits = lines.filter((l) => l.status === 'new' || l.status === 'proposed');
        return json({
          lines: page,
          nextCursor: start + limit < lines.length ? `p${start + limit}` : null,
          waiting: [...new Set(waits.map((l) => l.bankAccountId))].map((id) => ({
            bankAccountId: id,
            count: waits.filter((l) => l.bankAccountId === id).length,
          })),
          proposals: world.proposals.filter(
            (p) => p.status === 'draft' && page.some((l) => l.proposalId === p.id),
          ),
          hints: payRules.hints(page),
        });
      }
      case f.bankAct.id: {
        const l = world.lines.find((x) => x.id === params.bankLineId);
        if (!l) return notFound();
        const b = await body<{ action: 'ignore' | 'restore' | 'propose' }>(req);
        let proposal: FinanceProposal | null = null;
        if (b.action === 'ignore') l.status = 'ignored';
        else if (b.action === 'restore') l.status = 'new';
        else {
          proposal = addProposal(
            world,
            l.administrationId,
            'bank',
            l.bookingDate,
            `${l.counterpartyName ?? ''} · ${l.description}`,
            // Nothing matched: the money goes to suspense as Whombat's guess, for the owner to place.
            [{ ...line('1990', -l.amount), placeholder: true }, line('1100', l.amount)],
          );
          proposal.bankLineId = l.id;
          proposal.madeBy = 'person';
          proposal.origin = { kind: 'fallback' };
          l.status = 'proposed';
          l.proposalId = proposal.id;
        }
        return json({ line: { ...l, canPaysItem: fixtureCanPaysItem(world, l) }, proposal });
      }
      case f.bankPayItems.id: {
        const l = world.lines.find((x) => x.id === params.bankLineId);
        if (!l) return notFound();
        const adm = adminOf(l.administrationId);
        if (!adm || !fixtureCanPaysItem(world, l)) return refuse(409, 'conflict', 'not_allowed');
        const last = addMonths(monthOf(today()), -1);
        const currentDraftRow = l.proposalId
          ? (world.proposals.find((p) => p.id === l.proposalId && p.status === 'draft') ?? null)
          : null;
        const bookedFromDossiers: Array<{
          itemRef: string;
          side: 'receivable' | 'payable';
          counterpartyName: string | null;
          invoiceNumber: string | null;
          dossierId: string | null;
          documentKind: DossierKind | null;
          documentDate: string | null;
          entryDate: string;
          dueDate: string | null;
          open: number;
        }> = world.dossiers
          .filter(
            (d) => d.administrationId === l.administrationId && d.status === 'booked' && d.fields.totalGross,
          )
          .map((d) => {
            const isSale = d.kind === 'sales_invoice' || d.kind === 'sales_credit_note';
            const isCredit = d.kind === 'purchase_credit_note' || d.kind === 'sales_credit_note';
            const party = isSale ? d.fields.buyer.name : d.fields.supplier.name;
            const no = d.fields.invoiceNumber ?? d.id;
            const amt = Math.abs(d.fields.totalGross ?? 0);
            return {
              itemRef: `${party ?? d.id}:${no}`,
              side: isSale ? 'receivable' : 'payable',
              counterpartyName: party,
              invoiceNumber: d.fields.invoiceNumber,
              dossierId: d.id,
              documentKind: d.kind,
              documentDate: d.fields.issueDate,
              entryDate: d.fields.issueDate ?? dayOf(last, 10),
              dueDate: d.fields.dueDate ?? addDays(d.fields.issueDate ?? dayOf(last, 10), 30),
              open: isCredit ? -amt : amt,
            };
          });
        const seededStatic: typeof bookedFromDossiers =
          l.administrationId === HOLD
            ? [
                {
                  itemRef: `Voorbeeld Energie B.V.:88123`,
                  side: 'payable',
                  counterpartyName: 'Voorbeeld Energie B.V.',
                  invoiceNumber: '88123',
                  dossierId: null,
                  documentKind: 'purchase_invoice',
                  documentDate: dayOf(last, 3),
                  entryDate: dayOf(last, 3),
                  dueDate: addDays(dayOf(last, 3), 30),
                  open: 24810,
                },
                {
                  itemRef: `Acme Supplies B.V.:${last.slice(0, 4)}-0412`,
                  side: 'payable',
                  counterpartyName: 'Acme Supplies B.V.',
                  invoiceNumber: `${last.slice(0, 4)}-0412`,
                  dossierId: null,
                  documentKind: 'purchase_invoice',
                  documentDate: dayOf(last, 9),
                  entryDate: dayOf(last, 9),
                  dueDate: addDays(dayOf(last, 9), 30),
                  open: 139150,
                },
                {
                  itemRef: `Example Hosting B.V.:HOST-5000`,
                  side: 'payable',
                  counterpartyName: 'Example Hosting B.V.',
                  invoiceNumber: 'HOST-5000',
                  dossierId: null,
                  documentKind: 'purchase_invoice',
                  documentDate: dayOf(last, 1),
                  entryDate: dayOf(last, 1),
                  dueDate: addDays(dayOf(last, 1), 30),
                  open: 500000,
                },
              ]
            : [
                {
                  itemRef: `Example Lease B.V.:L-${last}`,
                  side: 'payable',
                  counterpartyName: 'Example Lease B.V.',
                  invoiceNumber: `L-${last}`,
                  dossierId: null,
                  documentKind: 'purchase_invoice',
                  documentDate: dayOf(last, 2),
                  entryDate: dayOf(last, 2),
                  dueDate: addDays(dayOf(last, 2), 30),
                  open: 72600,
                },
              ];
        const allCandidates = [...bookedFromDossiers];
        for (const s of seededStatic) {
          if (!allCandidates.some((x) => x.itemRef === s.itemRef && x.side === s.side)) {
            allCandidates.push(s);
          }
        }
        const searchText = (q('q') ?? '').trim().toLowerCase();
        const searchAmt = searchText ? searchedAmount(searchText, currencyExponent(adm.baseCurrency)) : null;
        const choices: BankPayItemChoice[] = [];
        for (const item of allCandidates) {
          const settles = item.side === 'receivable' ? l.amount : -l.amount;
          if (settles === 0 || Math.sign(settles) !== Math.sign(item.open)) continue;
          // *Add receipt* lists only receipts of the line's amount, as the box does.
          if (
            q('receipts') === 'true' &&
            (item.documentKind !== 'receipt' || Math.abs(item.open) !== Math.abs(l.amount))
          )
            continue;
          // Check pending proposals on other bank lines reserving this item.
          const holder = world.proposals.find(
            (p) =>
              p.status === 'draft' &&
              p.bankLineId !== l.id &&
              (p.lines.some((pl) => pl.itemRef === item.itemRef) ||
                (item.invoiceNumber !== null &&
                  p.invoiceNumber === item.invoiceNumber &&
                  p.lines.some((pl) => pl.accountCode === '1600' || pl.accountCode === '1300')) ||
                (item.invoiceNumber !== null &&
                  p.description.includes(item.invoiceNumber) &&
                  p.lines.some((pl) => pl.accountCode === '1600' || pl.accountCode === '1300'))),
          );
          const reserved = holder
            ? holder.lines
                .filter(
                  (pl) =>
                    pl.itemRef === item.itemRef || pl.accountCode === '1600' || pl.accountCode === '1300',
                )
                .reduce(
                  (s, pl) => s + (item.side === 'receivable' ? pl.credit - pl.debit : pl.debit - pl.credit),
                  0,
                )
            : 0;
          const remaining = Math.abs(reserved) >= Math.abs(item.open) ? 0 : item.open - reserved;
          const takenByDraft =
            remaining === 0 && holder ? { proposalId: holder.id, entryDate: holder.entryDate } : null;
          if (searchText) {
            const matchName = item.counterpartyName?.toLowerCase().includes(searchText);
            const matchInv = item.invoiceNumber?.toLowerCase().includes(searchText);
            const matchAmt =
              searchAmt !== null && (Math.abs(remaining) === searchAmt || Math.abs(item.open) === searchAmt);
            if (!matchName && !matchInv && !matchAmt) continue;
          }
          const applied = takenByDraft ? 0 : Math.abs(settles) > Math.abs(remaining) ? remaining : settles;
          const overpayment = takenByDraft ? 0 : Math.max(0, Math.abs(settles) - Math.abs(applied));
          const lookReasons: BankPayItemChoice['lookReasons'] = [];
          const readyNotes: BankPayItemChoice['readyNotes'] = [];
          if (!takenByDraft) {
            if (!l.counterpartyIban) {
              readyNotes.push({
                code: 'unseen_account',
                side: item.side,
                direction: l.amount < 0 ? 'to' : 'from',
              });
            }
            if (overpayment > 0) {
              lookReasons.push({ code: 'overpayment_suspense' });
            }
          }
          choices.push({
            itemRef: item.itemRef,
            side: item.side,
            counterpartyId: null,
            counterpartyName: item.counterpartyName,
            invoiceNumber: item.invoiceNumber,
            dossierId: item.dossierId,
            documentKind: item.documentKind,
            documentDate: item.documentDate,
            entryDate: item.entryDate,
            dueDate: item.dueDate,
            journalOpen: item.open,
            open: remaining,
            applied,
            overpayment,
            documentCount: 1,
            takenByDraft,
            lookReasons,
            readyNotes,
          });
        }
        return json({
          bankLineId: l.id,
          currency: adm.baseCurrency,
          currentDraft: currentDraftRow ? { id: currentDraftRow.id, version: currentDraftRow.version } : null,
          items: choices.slice(0, 20),
          total: choices.length,
        });
      }
      case f.bankPayItem.id: {
        const l = world.lines.find((x) => x.id === params.bankLineId);
        if (!l) return notFound();
        const b = await body<FinanceBankPayItemBody>(req);
        const currentDraftRow = l.proposalId
          ? (world.proposals.find((p) => p.id === l.proposalId && p.status === 'draft') ?? null)
          : null;
        const matchesDraft =
          b.replacesDraft === null
            ? !currentDraftRow
            : currentDraftRow !== null &&
              currentDraftRow.id === b.replacesDraft.id &&
              currentDraftRow.version === b.replacesDraft.version;
        if (!matchesDraft) return stale({ line: l, proposal: currentDraftRow });
        if (currentDraftRow) {
          currentDraftRow.status = 'superseded';
          currentDraftRow.version += 1;
        }
        const itemAcc = b.side === 'receivable' ? '1300' : '1600';
        const itemSigned = b.side === 'payable' ? b.applied : -b.applied;
        const suspenseSigned = -l.amount - itemSigned;
        const invNo = b.itemRef.includes(':') ? b.itemRef.slice(b.itemRef.indexOf(':') + 1) : b.itemRef;
        const pLines = [
          { ...line('1100', l.amount), bankLineId: l.id },
          { ...line(itemAcc, itemSigned), itemRef: b.itemRef, bankLineId: l.id },
          ...(suspenseSigned !== 0
            ? [{ ...line('1990', suspenseSigned), bankLineId: l.id, placeholder: true }]
            : []),
        ];
        const proposal = addProposal(
          world,
          l.administrationId,
          'bank',
          l.bookingDate,
          `${l.counterpartyName ?? ''} · ${invNo}`,
          pLines,
        );
        proposal.bankLineId = l.id;
        proposal.madeBy = 'person';
        proposal.origin = { kind: 'pays_item' };
        proposal.edited = false;
        proposal.invoiceNumber = invNo;
        proposal.problems = problemsOf(proposal.lines);
        proposal.lookReasons = suspenseSigned !== 0 ? [{ code: 'overpayment_suspense' }] : [];
        proposal.readyNotes = !l.counterpartyIban
          ? [{ code: 'unseen_account', side: b.side, direction: l.amount < 0 ? 'to' : 'from' }]
          : [];
        l.status = 'proposed';
        l.proposalId = proposal.id;
        return json({ line: { ...l, canPaysItem: false }, proposal });
      }
      case f.bookPair.id: {
        // A payment and the one invoice it pays, booked together: the invoice's draft first, then the payment in full.
        const l = world.lines.find((x) => x.id === params.bankLineId);
        if (!l) return notFound();
        const b = await body<FinanceBookPairBody>(req);
        if (l.status !== 'new' || l.proposalId) return stale({ line: l, proposal: null });
        const invoice = b.proposal ? proposalOf(b.proposal.id) : null;
        if (b.proposal && !invoice) return notFound();
        if (invoice && invoice.version !== b.proposal?.expectedVersion) return stale(invoice);
        if (invoice) post(invoice);
        const itemRef = b.item?.itemRef ?? invoice?.lines.find((x) => x.itemRef)?.itemRef ?? null;
        const number = invoice?.invoiceNumber ?? itemRef?.slice(itemRef.indexOf(':') + 1) ?? '';
        const payment = addProposal(
          world,
          l.administrationId,
          'bank',
          l.bookingDate,
          `${l.counterpartyName ?? ''} · ${number}`,
          [
            { ...line('1100', l.amount), bankLineId: l.id },
            { ...line(l.amount < 0 ? '1600' : '1300', -l.amount), itemRef, bankLineId: l.id },
          ],
        );
        payment.bankLineId = l.id;
        payment.madeBy = 'person';
        payment.origin = { kind: 'pays_item' };
        payment.problems = problemsOf(payment.lines);
        post(payment);
        l.proposalId = payment.id;
        return json({ invoice, payment, line: l });
      }
      case f.bankAnswers.id: {
        const res = fixtureBankAnswers(world, params.bankLineId as string);
        return res ? json(res) : notFound();
      }
      case f.bankAnswer.id: {
        const b = await body<Parameters<typeof fixtureApplyBankAnswer>[2]>(req);
        const res = fixtureApplyBankAnswer(world, params.bankLineId as string, b);
        if (res.status === 404) return notFound();
        if (res.status === 409) {
          return res.error === 'stale'
            ? stale(res.current)
            : refuse(409, 'conflict', 'in_use', { reason: 'missing_transit_role' });
        }
        return json({ ...res.data, ...fixtureSameWayOffer(world, params.bankLineId as string, b) });
      }
      case f.bankAnswerGroup.id: {
        const b = await body<Parameters<typeof payRules.answerGroup>[1]>(req);
        const res = payRules.answerGroup(params.bankLineId as string, b);
        if (!('data' in res))
          return res.status === 404
            ? notFound()
            : refuse(409, 'conflict', 'not_ready', { reason: 'cannot_answer' });
        return json(res.data);
      }
      case f.bankRules.id:
        return json(payRules.listRules(q('administrationId')));
      case f.bankRuleAdd.id: {
        const rule = payRules.ruleAdd(await body<Parameters<typeof payRules.ruleAdd>[0]>(req));
        return rule ? json(rule) : refuse(400, 'bad_request', 'invalid');
      }
      case f.bankRuleStop.id: {
        const rule = payRules.ruleStop(params.ruleId as string);
        return rule ? json(rule) : notFound();
      }
      case f.bankRuleBooked.id:
        return json(payRules.booked(q('administrationId'), q('since')));
      case f.bankRuleUndo.id: {
        const bankLine = payRules.undo(params.proposalId as string);
        return bankLine
          ? json({ bankLine })
          : refuse(409, 'conflict', 'not_ready', { reason: 'period_closed' });
      }
      case f.missingInvoices.id:
        return json({
          invoices: payRules.missing(q('administrationId') ?? '', q('from') ?? '', q('to') ?? '', today()),
        });
      case f.bankAnswerSame.id: {
        const b = await body<Parameters<typeof fixtureAnswerSameWay>[2]>(req);
        const done = fixtureAnswerSameWay(world, params.bankLineId as string, b);
        return done ? json(done) : refuse(409, 'conflict', 'not_ready', { reason: 'same_way_changed' });
      }
      case f.importsList.id: {
        const only = q('administrationId');
        const imports = world.imports
          .filter((i) => (!only || i.administrationId === only) && (!q('kind') || i.kind === q('kind')))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return json({ imports: imports.slice(0, Number(q('limit') ?? 50)), nextCursor: null });
      }
      case f.importsGet.id: {
        const i = world.imports.find((x) => x.id === params.importId);
        if (!i) return notFound();
        // A running import moves on each time it is read, so its progress bar fills by itself.
        if (i.status === 'running') {
          i.progress = {
            ...i.progress,
            done: Math.min(i.progress.total, i.progress.done + Math.ceil(i.progress.total / 3)),
          };
          if (i.progress.done >= i.progress.total) {
            i.status = 'done';
            i.finishedAt = new Date().toISOString();
            const c = i.preview?.counts;
            i.summary = importSummary({
              statements: c?.statements ?? 0,
              bankLines: c?.bankLinesNew ?? 0,
              bankLinesSkipped: (c?.bankLines ?? 0) - (c?.bankLinesNew ?? 0),
            });
          }
        }
        return json({ import: i });
      }
      case f.importsPreview.id: {
        const b = await body<{
          administrationId: string;
          kind: FinanceImport['kind'];
          documentId: string;
          target: 'books' | 'reference';
        }>(req);
        const last = addMonths(monthOf(today()), -1);
        // A bank statement for one of the business's accounts comes with its balances, as the server gives them.
        const account =
          b.kind === 'camt053'
            ? world.banks.find((x) => x.administrationId === b.administrationId)
            : undefined;
        const i: FinanceImport = {
          id: `fim_fx${world.next++}`,
          administrationId: b.administrationId,
          kind: b.kind,
          target: b.target,
          status: 'previewed',
          documentId: b.documentId,
          preview: {
            from: dayOf(last, 11),
            to: addDays(dayOf(last, 1), 26),
            counts: {
              accounts: 0,
              accountsNew: 0,
              entries: 0,
              lines: 23,
              openItems: 0,
              statements: 1,
              bankLines: 23,
              bankLinesNew: 21,
              payrollRuns: 0,
            },
            totals: account ? { debit: 121000, credit: 209480 } : { debit: 1245000, credit: 1302500 },
            problems: account ? [] : [{ code: 'duplicate', at: 'lines 4, 9', blocking: false }],
            bank: account
              ? {
                  iban: account.iban,
                  opening: 693525,
                  closing: 605045,
                  linesIn: 2,
                  linesOut: 21,
                  followsOn: true,
                  addsUp: true,
                }
              : null,
          },
          progress: { done: 0, total: 21 },
          error: null,
          summary: null,
          createdAt: new Date().toISOString(),
          finishedAt: null,
        };
        world.imports.push(i);
        return json({ import: i }, 201);
      }
      case f.importsRun.id: {
        const i = world.imports.find((x) => x.id === params.importId);
        if (!i) return notFound();
        i.status = 'running';
        return json({ import: i });
      }
      case f.payrollRuns.id:
        return json({
          runs: [
            {
              id: 'fpr_fxrun1',
              administrationId: TRADE,
              provider: 'Example Payroll',
              runRef: 'RUN-0042',
              period: addMonths(monthOf(today()), -1),
              importId: world.imports[0]?.id ?? 'fim_fx1',
              proposalId: null,
            },
          ],
          nextCursor: null,
        });
      case f.reportsTrialBalance.id:
        return json(
          trialBalance(world, q('administrationId') as string, q('from') as string, q('to') as string),
        );
      case f.reportsLedger.id: {
        const admin = q('administrationId') as string;
        const code = q('accountCode') as string;
        const from = q('from') as string;
        const to = q('to') as string;
        const account = world.accounts.find((a) => a.administrationId === admin && a.code === code);
        if (!account) return notFound();
        let balance = trialBalance(world, admin, from, to).rows.find((r) => r.code === code)?.opening ?? 0;
        const opening = balance;
        const rows = world.entries
          .filter((e) => e.administrationId === admin && e.entryDate >= from && e.entryDate <= to)
          .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.number - b.number)
          .flatMap((e) =>
            e.lines
              .filter((l) => l.accountCode === code)
              .map((l) => {
                balance += l.debit - l.credit;
                return {
                  entryId: e.id,
                  entryNumber: e.number,
                  entryDate: e.entryDate,
                  lineId: l.id,
                  description: e.description,
                  debit: l.debit,
                  credit: l.credit,
                  balance,
                  documentId: null,
                  dossierId: null,
                  bankLineId: null,
                };
              }),
          );
        return json({ account, opening, rows, nextCursor: null });
      }
      case f.reportsOpenItems.id:
        return json({ items: fixtureOpenItems(q('administrationId'), today()), nextCursor: null });
      case f.reportsVat.id: {
        const period = q('period') as string;
        const range = periodRange(period);
        const adminId = q('administrationId') as string;
        const admin = adminOf(adminId);
        const closed = world.closed[adminId];
        const rubrics: VatRubricRow[] = RUBRIC_ROWS.map(([rubric, base, vat]) => ({
          rubric,
          base,
          vat,
          baseWhole: base === null ? null : Math.floor(base / 100),
          vatWhole: vat === null ? null : rubric === '5b' ? Math.ceil(vat / 100) : Math.floor(vat / 100),
          lineCount: base || vat ? 3 : 0,
          coverage: VAT_NL_RUBRIC_COVERAGE[rubric],
        }));
        const vatScheme = vatSchemeForRange(admin?.vatSchemes, range.from, range.to, admin?.vatFiling);
        return json({
          administrationId: adminId,
          period,
          from: range.from,
          to: range.to,
          ...(vatScheme ? { vatScheme } : {}),
          ...(guesses ? fixtureVatGuesses(adminId) : {}),
          rubrics,
          // Two of the business's purchase lines, as the mock's review card has them.
          // Lines answered from the page leave it: their entry is reversed and its corrected copy is fine.
          toReview: world.entries
            .filter(
              (e) =>
                e.administrationId === q('administrationId') && !e.reversesEntryId && !corrected.has(e.id),
            )
            .flatMap((e) => (e.lines[0] ? [{ entry: e, line: e.lines[0] }] : []))
            .slice(-2)
            .map(({ entry, line }, i) => ({
              lineId: line.id,
              entryId: entry.id,
              reason: i === 0 ? ('no_code' as const) : ('review_code' as const),
            }))
            .filter((r) => !answered.has(r.entryId)),
          closed: closed !== undefined && closed !== null && monthOf(range.to) <= closed,
        });
      }
      case f.reportsAccountant.id: {
        const rep = fixtureAccountantReport(
          world,
          q('administrationId') as string,
          q('from') as string,
          q('to') as string,
        );
        return rep ? json(guesses ? withFixtureVatGuesses(rep) : rep) : notFound();
      }
      case f.reportsIcp.id: {
        const admin = adminOf(q('administrationId') as string);
        return admin ? json(fixtureIcpReport(admin, q('period') as string)) : notFound();
      }
      case f.reportsThresholds.id: {
        const admin = adminOf(q('administrationId') as string);
        if (!admin) return notFound();
        const day = today();
        const qParam = q('quarter') as string | undefined;
        const year = qParam ? Number(qParam.slice(0, 4)) : Number(q('year') ?? day.slice(0, 4));
        const quarter = (qParam ?? vatPeriodOf(day, 'quarter')) as `${number}-Q${1 | 2 | 3 | 4}`;
        return json(fixtureThresholdsReport(admin, year, quarter, day));
      }
      case f.reportsComparison.id: {
        const admin = q('administrationId') as string;
        const period = q('period') as string;
        const scope = q('scope');
        const rows = comparisonRows(world, admin).filter((r) => !scope || r.scope === scope);
        return json({
          administrationId: admin,
          period,
          hasReference: { balances: admin === HOLD, vat: admin === HOLD },
          rows,
        });
      }
      case f.differencesExplain.id: {
        const b = await body<{ ours: number; theirs: number; explanation: string }>(req);
        const id = params.differenceId as string;
        const [, short, key] = /^fdf_fx(.+)_(.+)$/.exec(id) ?? [];
        const admin = world.admins.find((a) => a.id.slice(6) === short);
        if (!admin || !key) return notFound();
        const at = new Date().toISOString();
        world.explained.set(`${admin.id}:${key}`, { explanation: b.explanation, at });
        return json({
          difference: {
            id,
            administrationId: admin.id,
            period: vatPeriodOf(today(), 'quarter'),
            scope: /^\d/.test(key) && key.length === 4 ? 'account' : 'vat_rubric',
            key,
            ours: b.ours,
            theirs: b.theirs,
            status: 'explained',
            explanation: b.explanation,
            explainedAt: at,
          },
        });
      }
      case f.exportsCsv.id: {
        const csv = (text: string) =>
          new Response(text, { status: 200, headers: { 'content-type': 'text/csv' } });
        if (q('report') === 'accountant') return csv('date,kind,account,reference,amount,note\n');
        if (q('report') === 'icp') {
          const admin = adminOf(q('administrationId') as string);
          return admin
            ? csv(fixtureIcpCsv(admin, q('period') ?? vatPeriodOf(today(), 'quarter')))
            : notFound();
        }
        if (q('report') === 'eu_kor') {
          const admin = adminOf(q('administrationId') as string);
          const period = (q('period') ?? vatPeriodOf(today(), 'quarter')) as `${number}-Q${1 | 2 | 3 | 4}`;
          return admin ? csv(fixtureEuKorCsv(admin, period, today())) : notFound();
        }
        if (q('report') !== 'profit_loss') return csv('code,name,debit,credit\n');
        const pl = profitAndLoss(
          trialBalance(world, q('administrationId') as string, q('from') as string, q('to') as string),
        );
        const cents = (n: number) => (n / 100).toFixed(2);
        return csv(
          [
            'code,name,type,amount',
            ...[...pl.revenue, ...pl.expenses].map(
              (r) => `${r.code},"${r.name}",${r.type},${cents(r.amount)}`,
            ),
            `,Revenue,total,${cents(pl.totalRevenue)}`,
            `,Expenses,total,${cents(pl.totalExpenses)}`,
            `,Result,result,${cents(pl.result)}`,
          ].join('\n') + '\n',
        );
      }
      case f.exportsPackage.id: {
        const period = q('period') ?? vatPeriodOf(today(), 'quarter');
        // Minimal valid empty ZIP archive (22-byte EOCD) for fixture downloads.
        const emptyZip = new Uint8Array([
          0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ]);
        return new Response(emptyZip, {
          status: 200,
          headers: {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="finance-package-fixture-${period}.zip"`,
          },
        });
      }
      case f.mailSourcesList.id:
        return json({ sources: world.mail });
      case f.mailSourcesFolders.id:
        return json({
          folders: [
            { id: 'INBOX', name: 'Inbox' },
            { id: 'whombat:received', name: 'All received mail (inbox and archive)' },
            { id: 'Label_invoices', name: 'Invoices' },
            { id: 'Label_receipts', name: 'Receipts' },
          ],
        });
      case f.mailSourcesUpsert.id: {
        const b = await body<
          Omit<
            FinanceMailSource,
            'id' | 'provider' | 'lastAttemptAt' | 'lastSuccessAt' | 'problem' | 'counts'
          > & { id?: string }
        >(req);
        const kept = world.mail.find((m) => m.id === b.id);
        if (kept) Object.assign(kept, b);
        else
          world.mail.push({
            ...b,
            id: `fml_fx${world.next++}`,
            provider: 'google',
            lastAttemptAt: null,
            lastSuccessAt: null,
            problem: null,
            counts: { stored: 0, waiting: 0 },
          });
        return json({ source: kept ?? world.mail[world.mail.length - 1] });
      }
      case f.mailSourcesRemove.id: {
        world.mail = world.mail.filter((m) => m.id !== params.mailSourceId);
        return new Response(null, { status: 204 });
      }
      case f.mailSourcesBackfill.id: {
        const m = world.mail.find((x) => x.id === params.mailSourceId);
        return m ? json({ source: m }) : notFound();
      }
      case f.mailSourcesTrial.id:
        return json({ trialId: `fmt_fx${world.next++}` });
      case f.mailSourcesTrialGet.id:
        return json({ trial: fixtureMailTrial(params.trialId as string, startedAt) });
      case f.mailSourcesTrialStop.id:
        return json({ ok: true });
      // The bank link, from financeFixtureBankLink.ts.
      case f.bankLinks.id:
        return json(fixtureLinksAnswer(links));
      case f.bankLinkSave.id: {
        const b = await body<{ clientId: string; linkId?: string }>(req);
        return json(fixtureSaveLink(world, links, b, Date.now()));
      }
      case f.bankLinkRead.id: {
        const link = links.links.find((l) => l.id === params.linkId);
        if (!link) return notFound();
        link.lastReadAt = new Date().toISOString();
        return json(link);
      }
      case f.bankLinkRemove.id: {
        links.links = links.links.filter((l) => l.id !== params.linkId);
        return json({ ok: true });
      }
      case f.setupDismiss.id: {
        const a = adminOf(params.administrationId);
        if (!a) return notFound();
        const { key, later } = await body<{ key: string; later?: true }>(req);
        const left = setupDismissed.get(a.id) ?? new Map<string, string | null>();
        setupDismissed.set(a.id, left);
        // As the box: left out for good stays so, and *Later* puts it off four weeks from today.
        if (left.get(key) !== null) left.set(key, later ? setupLaterUntil(today()) : null);
        const until = left.get(key);
        return json({ administrationId: a.id, key, ...(until ? { until } : {}) });
      }
      case f.bankLinkAccountRemove.id:
        return ((link) => (link ? json(link) : notFound()))(fixtureForget(links, params));
      // The VAT return, from financeFixtureVatFiling.ts.
      case f.vatFiling.id: {
        const adminId = q('administrationId') as string;
        const period = q('period') as string;
        // The checklist's VAT lines to decide are the return's own, counted as the overview counts them.
        const vat = (await (
          await answer(f.reportsVat, {}, new URLSearchParams({ administrationId: adminId, period }), req)
        ).json()) as { toReview?: unknown[]; vatGuesses?: number };
        const toReview = adminId === TRADE ? 0 : (vat.toReview?.length ?? 0);
        const v = vatFiling.view(adminId, period, today(), toReview, vat.vatGuesses);
        return v ? json(v) : notFound();
      }
      case f.vatFile.id:
        return json(vatFiling.file(await body(req)));
      case f.vatFilingUndo.id: {
        const b = await body<{ administrationId: string; period: string }>(req);
        return vatFiling.undo(b.administrationId, b.period) ? json({ ok: true }) : notFound();
      }
      case f.taxAssessments.id: {
        const r = vatFiling.taxAssessments(q('administrationId') as string, today());
        return r ? json(r) : notFound();
      }
      case f.taxAssessmentSet.id: {
        const r = vatFiling.setAssessment(await body(req), today());
        return r ? json(r) : notFound();
      }
      case f.dossierArrival.id: {
        const r = vatFiling.arrival(q('dossierId') as string, today());
        return r ? json(r) : notFound();
      }
      case f.dossierArrivalSet.id: {
        const r = vatFiling.setArrival(await body(req), today());
        return r ? json(r) : notFound();
      }
      default: {
        const accountant = await fixtureAccountant(world, ep.id, params, query, req, json, notFound, stale);
        if (accountant) return accountant;
        const ai = await handleFixtureAiReading({
          epId: ep.id,
          params,
          req,
          admins: world.admins,
          dossiers: world.dossiers,
          mail: world.mail,
          json,
          notFound,
          stale,
        });
        if (ai) return ai;
        return (
          (await fixtureYearEnd(world, ep.id, query, req, today())) ??
          refuse(501, 'not_implemented', 'not_built')
        );
      }
    }
  }

  return {
    kind,
    async handle(req: Request): Promise<Response | null> {
      if (kind === 'off') return null;
      const url = new URL(req.url, 'http://fixtures.local');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      if (!path.startsWith(`/burrows/${burrow.slug}/finance`)) return null;
      const original = /^\/burrows\/[^/]+\/finance\/documents\/([^/]+)\/original$/.exec(path);
      if (original && req.method === 'GET') {
        const text = world.texts.get(original[1] as string);
        if (!text) return notFound();
        return new Response(fixturePdf(text), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      for (const ep of ENDPOINTS) {
        if (ep.method !== req.method) continue;
        const params = matchPath(ep.path, path);
        if (!params) continue;
        return answer(ep, params as Record<string, string>, url.searchParams, req);
      }
      return null;
    },
  };
}
