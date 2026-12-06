/**
 * The cards the assistant asks the owner with before it changes their books (docs/architecture/finance.md,
 * “Assistant”): one builder per command, used as that command's `assistant` (`financeCommand`). A card says, in the
 * owner's language, exactly what the yes would do: the booking's date, lines, accounts and amounts; the document, bank
 * line or month it is about; the settings as they would be. Its title and the assistant's line above it say what kind
 * of change it is, with at most the owner's own business's short name; its question names nothing at all (a phone
 * shows it outside Chat); the log keeps only the generic `attempt`.
 *
 * A builder also refuses what the yes would refuse anyway (a draft that changed, a document that is gone), so the
 * assistant hears it now rather than the owner later.
 *
 * Each changed field has a line of its own, so a long name never pushes another change off the card: a name that only
 * says which account or party a line is about is shortened inside its line, and a line that is still too long goes on
 * over the next. Each card also carries its whole facts (`FinanceCard.facts`), which the yes is bound to.
 */
import {
  type AccountRole,
  type AccountType,
  type DraftLookReason,
  type FormKind,
  formatEuro,
  type JsonValue,
  type ProposalLine,
  type RevenueKind,
} from '@whombat/core';
import {
  currencyExponent,
  FORM_SPECIFIC_ROLES,
  hasUnconfirmedAiFields,
  minorToDecimal,
  roleFitsAccountType,
  rolesFor,
  templateForForm,
} from '@whombat/core/finance';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDifferences,
  financeDossiers,
  financeEntries,
  financeProposals,
} from '../../db/schema/index';
import { isEnglish, type ServerMessageKey, tServer } from '../../i18n/catalog';
import { ApiError, badRequest, conflict, notFound } from '../../lib/errors';
import { linkBehindMonth } from '../bank-link/close';
import {
  LEFT_BEHIND_BALANCE_ROLES,
  leftBehindAccountBalances,
  unfittingAnswerDrafts,
} from '../booking/answers';
import { korReasonsHoldingBook } from '../booking/look-kor';
import { proposalView } from '../booking/proposals';
import { normalizeIban } from '../counterparties';
import { monthRange } from '../dates';
import { toFinanceDossierSummary } from '../documents/views';
import { checkDraftFits, checkVatHold } from '../ledger/approve';
import { inSnapshot } from '../ledger/snapshot';
import type { FinanceAsk, FinanceAskContext, FinanceCard } from '../module';
import { financeError, staleError } from '../module';
import { KNOWN_ACCOUNT_ROLES, NEW_RELEASE_B_ROLES, resolveAccountSave, savedRevenueKind } from '../roles';

type Reader = Db | Tx;

type Words = (key: ServerMessageKey, vars?: Record<string, string | number>) => string;

function wordsFor(ask: FinanceAskContext): Words {
  return (key, vars) => tServer(ask.locale, key, vars);
}

/** An amount as the owner reads it: euros as Whombat writes them, another currency by its code. */
export function cardMoney(cents: number, currency = 'EUR'): string {
  return currency === 'EUR'
    ? formatEuro(cents)
    : `${currency} ${minorToDecimal(cents, currencyExponent(currency))}`;
}

/** How much of a name a line keeps when the name only says what the line is about. */
const NAME_MAX = 60;

/** A name shortened inside its own line, so what follows it on the line stays there. */
export function shortName(text: string, max = NAME_MAX): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** A value as the facts keep it: JSON, with nothing left undefined. */
const asFacts = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value ?? null)) as JsonValue;

/**
 * A card's question: one of the fixed `finance.card.*.question` sentences, which take no values. A phone builds its lock
 * screen from an approval's question (older apps too), so the question never names a business, a month, a document or
 * an amount: those are in the title and the lines, which only the card shows.
 */
type QuestionKey = Extract<ServerMessageKey, `finance.card.${string}.question`>;

/** The parts every card shares. */
function card(
  ask: FinanceAskContext,
  t: Words,
  parts: Omit<FinanceCard, 'explainer' | 'target' | 'question'> & {
    business?: string | null;
    question: QuestionKey;
  },
): FinanceCard {
  const { business, question, ...rest } = parts;
  return {
    ...rest,
    question: t(question),
    target: business ?? t('finance.card.finance'),
    explainer: t('finance.card.explainer', { agent: ask.agent }),
  };
}

async function businessName(db: Reader, burrowId: string, adminId: string | null): Promise<string | null> {
  return (await businessOf(db, burrowId, adminId))?.name ?? null;
}

/** A business's short name and the currency its books are kept in. */
async function businessOf(db: Reader, burrowId: string, adminId: string | null) {
  if (!adminId) return null;
  const [row] = await db
    .select({ name: financeAdministrations.name, currency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, burrowId)));
  return row ?? null;
}

async function requireBusiness(db: Reader, burrowId: string, adminId: string) {
  const [row] = await db
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

/**
 * A booking's lines as `4000 Office costs: debit €121,00`, every one of them in the business's own currency, with the
 * amount in another currency and the rate it was turned into the business's at: the card is all the owner sees before
 * their yes posts it.
 */
async function bookingLines(
  db: Reader,
  adminId: string,
  lines: readonly ProposalLine[],
  currency: string,
  t: Words,
): Promise<{ words: string[]; names: Record<string, string> }> {
  const codes = [...new Set(lines.map((l) => l.accountCode))];
  const named = codes.length
    ? await db
        .select({ code: financeAccounts.code, name: financeAccounts.name })
        .from(financeAccounts)
        .where(and(eq(financeAccounts.adminId, adminId), inArray(financeAccounts.code, codes)))
    : [];
  const names = new Map(named.map((a) => [a.code, a.name]));
  const words = lines.map((l) => {
    const account = t('finance.card.account', {
      code: l.accountCode,
      name: shortName(names.get(l.accountCode) ?? ''),
    }).trim();
    const side =
      l.debit > 0
        ? t('finance.card.debit', { account, amount: cardMoney(l.debit, currency) })
        : t('finance.card.credit', { account, amount: cardMoney(l.credit, currency) });
    const fx =
      l.sourceCurrency && l.sourceCurrency !== currency && l.sourceAmount !== null
        ? t('finance.card.fx', {
            line: side,
            source: cardMoney(Math.abs(l.sourceAmount), l.sourceCurrency),
            rate: l.fxRate ?? '',
          })
        : side;
    return l.vatCode ? t('finance.card.vat', { line: fx, code: l.vatCode }) : fx;
  });
  return { words, names: Object.fromEntries(names) };
}

/** A draft booking at the version the assistant read, or refused as the owner would be. */
async function draftAt(db: Reader, burrowId: string, proposalId: string, expectedVersion: number) {
  const [row] = await db
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.id, proposalId), eq(financeProposals.burrowId, burrowId)));
  if (!row) throw notFound('Proposal');
  if (row.version !== expectedVersion)
    throw staleError({ id: row.id, version: row.version, status: row.status });
  if (row.status !== 'draft') throw conflict('Only a draft can be posted or rejected.');
  return row;
}

/** What a card says of a dossier: who, which number, which day, how much. */
interface DossierFacts {
  id: string;
  version: number;
  counterpartyName: string | null;
  invoiceNumber: string | null;
  issueDate: string | null;
  totalGross: number | null;
  currency: string | null;
}

async function dossierFacts(db: Db, burrowId: string, dossierId: string): Promise<DossierFacts> {
  const [row] = await db
    .select({ dossier: financeDossiers, counterparty: financeCounterparties.name })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(and(eq(financeDossiers.id, dossierId), eq(financeDossiers.burrowId, burrowId)));
  if (!row) throw notFound('Dossier');
  const s = toFinanceDossierSummary(row.dossier, row.counterparty, 0);
  return {
    id: row.dossier.id,
    version: row.dossier.version,
    counterpartyName: s.counterpartyName ?? null,
    invoiceNumber: s.invoiceNumber ?? null,
    issueDate: s.issueDate ?? null,
    totalGross: s.totalGross ?? null,
    currency: s.currency ?? null,
  };
}

/** A dossier as one line, its party's name shortened so its number and amount stay on it. */
function dossierLine(d: DossierFacts, t: Words): string {
  const parts = [
    d.counterpartyName ? shortName(d.counterpartyName) : null,
    d.invoiceNumber,
    d.issueDate,
    d.totalGross !== null ? cardMoney(d.totalGross, d.currency ?? 'EUR') : null,
  ].filter((p): p is string => !!p);
  return parts.length ? parts.join(' · ') : t('finance.card.document.none');
}

async function dossierAt(db: Db, burrowId: string, dossierId: string, expectedVersion: number) {
  const [row] = await db
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.id, dossierId), eq(financeDossiers.burrowId, burrowId)));
  if (!row) throw notFound('Dossier');
  if (row.version !== expectedVersion)
    throw staleError({ id: row.id, version: row.version, status: row.status });
  return row;
}

/* Booking ---------------------------------------------------------------------------------------------------------- */

/** One plain line on a posting card for a live `look` reason (non-refusal reasons; refusals fail in `checkDraftFits`). */
function lookCardLine(reason: DraftLookReason, t: Words, locale: string | null | undefined): string[] {
  switch (reason.code) {
    case 'another_draft_first':
      return [t('finance.card.look.another_draft_first')];
    case 'two_documents':
      return [
        reason.documentCount === 2
          ? t('finance.card.look.two_documents')
          : t('finance.card.look.many_documents', { count: reason.documentCount }),
      ];
    case 'batch_line':
      return [t('finance.card.look.batch_line', { count: reason.transactionCount })];
    case 'fee_names_party':
      return [t('finance.card.look.fee_names_party', { party: shortName(reason.partyName) })];
    case 'other_counterparty_iban':
      return [t('finance.card.look.other_counterparty_iban', { party: shortName(reason.counterpartyName) })];
    case 'other_counterparty_name':
      return [t('finance.card.look.other_counterparty_name', { party: shortName(reason.counterpartyName) })];
    case 'same_amount_other_item':
      return [t('finance.card.look.same_amount_other_item')];
    case 'part_payment_unlinked':
      return [t('finance.card.look.part_payment_unlinked')];
    case 'overpayment_suspense':
      return [t('finance.card.look.overpayment_suspense')];
    case 'vat_unconfirmed':
      return [t('finance.card.look.vat_unconfirmed')];
    case 'vat_no_returns':
      return [t('finance.card.look.vat_no_returns')];
    case 'vat_before_returns':
      return [t('finance.card.look.vat_before_returns')];
    case 'vat_unity':
      return [t('finance.card.look.vat_unity')];
    case 'vat_cash_scheme':
      return [t('finance.card.look.vat_cash_scheme')];
    case 'transfer_already_booked':
      return [
        t('finance.card.look.transfer_already_booked', {
          account: shortName(reason.bankAccountName),
          entry: reason.entryNumber,
        }),
      ];
    case 'transfer_other_leg_booked':
      return [t('finance.card.look.transfer_other_leg_booked')];
    case 'document_unbooked':
      return [t('finance.card.look.document_unbooked')];
    case 'invoice_booked_use_pays':
      return [t('finance.card.look.invoice_booked_use_pays')];
    case 'vat_not_eur':
      return [t('finance.card.look.vat_not_eur')];
    case 'vat_no_returns_answer':
      return [t('finance.card.look.vat_no_returns_answer')];
    case 'vat_period_before_start':
      return [t('finance.card.look.vat_period_before_start')];
    case 'vat_incomplete':
      return [t('finance.card.look.vat_incomplete', { period: reason.period })];
    case 'vat_already_paid':
      return [t('finance.card.look.vat_already_paid')];
    case 'vat_amount_differs':
      return [t('finance.card.look.vat_amount_differs', { period: reason.period })];
    case 'current_account_limit':
      return [
        t('finance.card.look.current_account_limit', { limit: cardMoney(reason.limit, reason.currency) }),
      ];
    case 'payroll_another_draft_first':
      return [t('finance.card.look.payroll_another_draft_first')];
    case 'payroll_period_paid':
      return [t(`finance.card.look.payroll_period_paid.${reason.part}`)];
    case 'payroll_period_exceeds':
      return [t('finance.card.look.payroll_period_exceeds', { period: reason.period })];
    case 'vat_sale_in_no_returns':
      return [t('finance.card.look.vat_sale_in_no_returns')];
    case 'vat_eu_goods_threshold':
      return [t('finance.card.look.vat_eu_goods_threshold')];
    case 'vat_gross_in_returns':
      return [t('finance.card.look.vat_gross_in_returns')];
    case 'vat_credit_note_scheme':
      return [
        t(
          reason.why === 'booked_with_vat'
            ? 'finance.card.look.vat_credit_note_booked_with_vat'
            : 'finance.card.look.vat_credit_note_unknown',
        ),
      ];
    case 'kor_threshold_crossed': {
      const vars = {
        limit: cardMoney(reason.limit, 'EUR'),
        date: cardDay(reason.effectiveFrom, locale),
        entry: reason.crossingEntryNumber ?? '',
      };
      if (reason.crossing === 'later') return [t('finance.card.look.kor_threshold_crossed.later', vars)];
      if (reason.crossing === 'after') {
        return [
          t(
            reason.taxed
              ? 'finance.card.look.kor_threshold_crossed.after_taxed'
              : 'finance.card.look.kor_threshold_crossed.after_untaxed',
            vars,
          ),
        ];
      }
      return [
        t(
          reason.taxed
            ? 'finance.card.look.kor_threshold_crossed.taxed'
            : 'finance.card.look.kor_threshold_crossed.untaxed',
          vars,
        ),
      ];
    }
    case 'kor_ended_no_vat':
      return [t('finance.card.look.kor_ended_no_vat', { date: cardDay(reason.endedOn, locale) })];
    case 'vat_credit_note_booking':
      return [
        t(
          reason.why === 'booked_with_vat'
            ? 'finance.card.look.vat_credit_note_booked_with_vat'
            : reason.why === 'vat_due'
              ? 'finance.card.look.vat_credit_note_vat_due'
              : 'finance.card.look.vat_credit_note_booked_without_vat',
        ),
      ];
    default:
      return [];
  }
}

/** Posting a draft into the journal. */
export const askPost: FinanceAsk<{ proposalId: string; expectedVersion: number }> = async (input, ask) => {
  const t = wordsFor(ask);
  return inSnapshot(ask.db, async (snap) => {
    const row = await draftAt(snap, ask.burrowId, input.proposalId, input.expectedVersion);
    // A draft that can't be posted gets no card: the owner's yes would only fail. The assistant hears what is wrong,
    // as posting would say it, and fixes the draft first.
    const [view, admin, books] = await Promise.all([
      proposalView(snap, row),
      businessOf(snap, ask.burrowId, row.adminId),
      requireBusiness(snap, ask.burrowId, row.adminId),
    ]);
    if (view.problems.length)
      throw financeError('proposal_problems', 'This booking can’t be posted yet.', {
        problems: view.problems,
      });
    const currency = admin?.currency ?? 'EUR';
    // Nor one that no longer fits its invoice, its bank line or what is open: the assistant drafts it again first. Nor
    // one its VAT holds.
    await checkDraftFits(snap, row, currency);
    await checkVatHold(snap, row);
    const business = admin?.name ?? null;
    const lookReasons = view.lookReasons ?? [];
    // Nor one held for VAT from the KOR crossing on or after KOR ended, on approval's basis (*Book* refuses it too):
    // the assistant adds the VAT first.
    const held = await korReasonsHoldingBook(snap, row, books);
    if (held.length > 0) {
      throw financeError('needs_look', 'This sale needs VAT before it can be booked.', {
        reasons: held as unknown as JsonValue,
      });
    }
    const lookLines = lookReasons.flatMap((r) => lookCardLine(r, t, ask.locale));
    const booked = await bookingLines(snap, row.adminId, row.lines, currency, t);
    return card(ask, t, {
      attempt: 'post a booking in Finance',
      act: 'post',
      business,
      title: t('finance.card.post.title', { business: business ?? '' }),
      question: 'finance.card.post.question',
      whatHappens: [
        t('finance.card.booking', {
          date: row.entryDate,
          description: row.description || t('finance.card.noDescription'),
        }),
        // The yes posts exactly this version of the draft: a later change asks again.
        t('finance.card.version', { version: row.version }),
        ...booked.words,
        ...lookLines,
        t('finance.card.post.after'),
      ],
      cardText: t('finance.card.post.ask'),
      facts: draftFacts(row, business, currency, booked.names, lookReasons),
    });
  });
};

/** A draft as its card states it: which version of which draft, its day, words, lines, account names and look reasons. */
function draftFacts(
  row: {
    id: string;
    adminId: string;
    version: number;
    entryDate: string;
    description: string;
    lines: unknown;
  },
  business: string | null,
  currency: string,
  names: Record<string, string>,
  lookReasons?: readonly DraftLookReason[],
): JsonValue {
  return asFacts({
    proposalId: row.id,
    administrationId: row.adminId,
    business,
    currency,
    version: row.version,
    entryDate: row.entryDate,
    description: row.description,
    lines: row.lines,
    accounts: names,
    ...(lookReasons !== undefined ? { lookReasons } : {}),
  });
}

/** Rejecting a draft. */
export const askReject: FinanceAsk<{
  proposalId: string;
  expectedVersion: number;
  reason?: string | undefined;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  const row = await draftAt(ask.db, ask.burrowId, input.proposalId, input.expectedVersion);
  const admin = await businessOf(ask.db, ask.burrowId, row.adminId);
  const business = admin?.name ?? null;
  const currency = admin?.currency ?? 'EUR';
  const booked = await bookingLines(ask.db, row.adminId, row.lines, currency, t);
  return card(ask, t, {
    attempt: 'reject a draft booking in Finance',
    act: 'reject',
    business,
    title: t('finance.card.reject.title', { business: business ?? '' }),
    question: 'finance.card.reject.question',
    whatHappens: [
      t('finance.card.booking', {
        date: row.entryDate,
        description: row.description || t('finance.card.noDescription'),
      }),
      t('finance.card.version', { version: row.version }),
      ...booked.words,
      ...(input.reason ? [t('finance.card.why', { reason: input.reason })] : []),
      t('finance.card.reject.after'),
    ],
    cardText: t('finance.card.reject.ask'),
    facts: asFacts({
      draft: draftFacts(row, business, currency, booked.names),
      reason: input.reason ?? null,
    }),
  });
};

/** Reversing a posted entry. */
export const askReverse: FinanceAsk<{ entryId: string; entryDate: string; reason: string }> = async (
  input,
  ask,
) => {
  const t = wordsFor(ask);
  const [entry] = await ask.db
    .select()
    .from(financeEntries)
    .where(and(eq(financeEntries.id, input.entryId), eq(financeEntries.burrowId, ask.burrowId)));
  if (!entry) throw notFound('Entry');
  const business = await businessName(ask.db, ask.burrowId, entry.adminId);
  return card(ask, t, {
    attempt: 'reverse a booking in Finance',
    act: 'reverse',
    business,
    title: t('finance.card.reverse.title', { business: business ?? '' }),
    question: 'finance.card.reverse.question',
    whatHappens: [
      t('finance.card.reverse.entry', {
        number: entry.number,
        date: entry.entryDate,
        description: entry.description || t('finance.card.noDescription'),
      }),
      t('finance.card.reverse.on', { date: input.entryDate }),
      t('finance.card.why', { reason: input.reason }),
      t('finance.card.reverse.after'),
    ],
    cardText: t('finance.card.reverse.ask'),
    facts: asFacts({
      entryId: entry.id,
      administrationId: entry.adminId,
      business,
      number: entry.number,
      entryDate: entry.entryDate,
      description: entry.description,
      reversedOn: input.entryDate,
      reason: input.reason,
    }),
  });
};

/** Setting a bank line aside or bringing it back; asking Whombat for its draft needs no card. */
export const askBankLine: FinanceAsk<{
  bankLineId: string;
  act: { action: 'ignore' | 'restore' | 'propose' };
}> = async (input, ask) => {
  const action = input.act.action;
  if (action === 'propose') return null;
  const t = wordsFor(ask);
  const [line] = await ask.db
    .select()
    .from(financeBankLines)
    .where(and(eq(financeBankLines.id, input.bankLineId), eq(financeBankLines.burrowId, ask.burrowId)));
  if (!line) throw notFound('Bank line');
  const business = await businessName(ask.db, ask.burrowId, line.adminId);
  return card(ask, t, {
    attempt: action === 'ignore' ? 'set a bank line aside in Finance' : 'bring back a bank line in Finance',
    act: action,
    business,
    title: t(action === 'ignore' ? 'finance.card.ignore.title' : 'finance.card.restore.title'),
    question: action === 'ignore' ? 'finance.card.ignore.question' : 'finance.card.restore.question',
    whatHappens: [
      t('finance.card.bankLine', {
        date: line.bookingDate,
        party: line.counterpartyName ? shortName(line.counterpartyName) : t('finance.card.bankLine.noParty'),
        amount: cardMoney(line.amount, line.currency),
      }),
      ...(line.description ? [line.description] : []),
      t(action === 'ignore' ? 'finance.card.ignore.after' : 'finance.card.restore.after'),
    ],
    cardText: t('finance.card.bank.ask'),
    facts: asFacts({
      bankLineId: line.id,
      administrationId: line.adminId,
      business,
      action,
      bookingDate: line.bookingDate,
      party: line.counterpartyName,
      amount: line.amount,
      currency: line.currency,
      description: line.description,
    }),
  });
};

/* Documents -------------------------------------------------------------------------------------------------------- */

/** Putting a dossier in a business. */
export const askRoute: FinanceAsk<{
  dossierId: string;
  expectedVersion: number;
  administrationId: string;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  await dossierAt(ask.db, ask.burrowId, input.dossierId, input.expectedVersion);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  const dossier = await dossierFacts(ask.db, ask.burrowId, input.dossierId);
  return card(ask, t, {
    attempt: 'put a document in a business in Finance',
    act: 'route',
    business: admin.name,
    title: t('finance.card.route.title', { business: admin.name }),
    question: 'finance.card.route.question',
    whatHappens: [dossierLine(dossier, t), t('finance.card.route.after', { business: admin.name })],
    cardText: t('finance.card.document.ask'),
    facts: asFacts({ dossier, administrationId: admin.id, business: admin.name }),
  });
};

type DossierAct =
  | { action: 'ready'; expectedVersion: number; fxRate?: string }
  | { action: 'not_invoice' | 'private' | 'not_duplicate' | 'reopen'; expectedVersion: number }
  | { action: 'duplicate'; expectedVersion: number; of: string }
  | { action: 'link'; expectedVersion: number; relatedDossierId: string | null };

/** A dossier's action: ready, not an invoice, private, a duplicate or not, a credit note's invoice, reopen. */
export const askDossierAct: FinanceAsk<{ dossierId: string; act: DossierAct }> = async (input, ask) => {
  const t = wordsFor(ask);
  const act = input.act;
  // The yes drafts at this rate: one that isn't above zero would only be refused after it.
  if (act.action === 'ready' && act.fxRate !== undefined && !(Number(act.fxRate) > 0))
    throw badRequest('The rate must be above zero.');
  const row = await dossierAt(ask.db, ask.burrowId, input.dossierId, act.expectedVersion);
  // What AI read waits for the owner on the document's own page: a card's yes would book what nobody looked at.
  if (act.action === 'ready' && hasUnconfirmedAiFields(row))
    throw financeError('not_ready', 'Confirm the AI-read fields yourself first.');
  const admin = await businessOf(ask.db, ask.burrowId, row.adminId);
  const business = admin?.name ?? null;
  const title =
    act.action === 'link'
      ? t(act.relatedDossierId ? 'finance.card.link.title' : 'finance.card.unlink.title')
      : t(`finance.card.${act.action}.title` as ServerMessageKey);
  const extra: string[] = [];
  const other =
    act.action === 'duplicate'
      ? await dossierFacts(ask.db, ask.burrowId, act.of)
      : act.action === 'link' && act.relatedDossierId
        ? await dossierFacts(ask.db, ask.burrowId, act.relatedDossierId)
        : null;
  if (act.action === 'duplicate' && other)
    extra.push(t('finance.card.duplicate.of', { document: dossierLine(other, t) }));
  if (act.action === 'link' && other)
    extra.push(t('finance.card.link.to', { document: dossierLine(other, t) }));
  // The rate is used only for an invoice in another currency than the books': the owner sees the one the yes uses.
  const currency = row.fields.currency;
  const rate =
    act.action === 'ready' && act.fxRate && admin && currency && currency !== admin.currency
      ? act.fxRate
      : null;
  if (act.action === 'ready') {
    extra.push(
      rate
        ? t('finance.card.ready.afterAtRate', { rate, base: admin?.currency ?? '', currency: currency ?? '' })
        : t('finance.card.ready.after'),
    );
  }
  if (act.action === 'not_invoice' || act.action === 'duplicate')
    extra.push(t('finance.card.not_invoice.after'));
  if (act.action === 'private') extra.push(t('finance.card.private.after'));
  if (act.action === 'reopen') extra.push(t('finance.card.reopen.after'));
  const dossier = await dossierFacts(ask.db, ask.burrowId, input.dossierId);
  return card(ask, t, {
    attempt: 'decide on a document in Finance',
    act: act.action,
    business,
    title,
    question:
      act.action === 'link'
        ? act.relatedDossierId
          ? 'finance.card.link.question'
          : 'finance.card.unlink.question'
        : `finance.card.${act.action}.question`,
    whatHappens: [dossierLine(dossier, t), ...extra],
    cardText: t('finance.card.document.ask'),
    facts: asFacts({
      dossier,
      administrationId: row.adminId,
      business,
      act,
      other,
      rate,
      currency,
      base: admin?.currency ?? null,
    }),
  });
};

/* Reports ---------------------------------------------------------------------------------------------------------- */

/** Explaining a difference with the accountant's figures. */
export const askExplain: FinanceAsk<{
  differenceId: string;
  ours: number;
  theirs: number;
  explanation: string;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  const [row] = await ask.db
    .select()
    .from(financeDifferences)
    .where(and(eq(financeDifferences.id, input.differenceId), eq(financeDifferences.burrowId, ask.burrowId)));
  if (!row) throw notFound('Difference');
  const admin = await businessOf(ask.db, ask.burrowId, row.adminId);
  const business = admin?.name ?? null;
  const currency = admin?.currency ?? 'EUR';
  return card(ask, t, {
    attempt: 'explain a difference in Finance',
    act: 'explain',
    business,
    title: t('finance.card.explain.title'),
    question: 'finance.card.explain.question',
    whatHappens: [
      t(row.scope === 'vat_rubric' ? 'finance.card.explain.vat' : 'finance.card.explain.account', {
        key: row.key,
        period: row.periodKey,
      }),
      t('finance.card.explain.amounts', {
        ours: cardMoney(input.ours, currency),
        theirs: cardMoney(input.theirs, currency),
      }),
      t('finance.card.explain.text', { text: input.explanation }),
    ],
    cardText: t('finance.card.explain.ask'),
    facts: asFacts({
      differenceId: row.id,
      administrationId: row.adminId,
      business,
      scope: row.scope,
      key: row.key,
      period: row.periodKey,
      currency,
      ours: input.ours,
      theirs: input.theirs,
      explanation: input.explanation,
    }),
  });
};

/* Settings --------------------------------------------------------------------------------------------------------- */

/** A value as one short line: lists joined, an address's parts, nothing as “empty”. */
function plain(value: unknown, t: Words): string {
  if (value === null || value === undefined || value === '') return t('finance.card.field.empty');
  if (Array.isArray(value))
    return value.length ? value.map((v) => plain(v, t)).join('; ') : t('finance.card.field.empty');
  if (typeof value === 'object')
    return (
      Object.values(value as Record<string, unknown>)
        .filter((v) => typeof v === 'string' || typeof v === 'number')
        .join(', ') || t('finance.card.field.empty')
    );
  return String(value);
}

const FIELD_LABELS = [
  'name',
  'legalName',
  'legalForm',
  'formKind',
  'vatFiling',
  'vatSchemes',
  'vatCashScheme',
  'country',
  'registrationId',
  'vatId',
  'vatTaxNumber',
  'tradeNames',
  'addresses',
  'formerNames',
  'baseCurrency',
  'fiscalYearStartMonth',
  'startDate',
  'endedOn',
  'vatPeriod',
  'icpPeriod',
  'icpYearlyPermit',
  'icpYearlyPermitDue',
  'euKor',
  'euKorCountries',
  'distanceSalesForeignVat',
  'distanceSalesOptedForeign',
  'officialFiler',
  'officialFilerNote',
] as const;

const blank = (v: unknown) => v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** A day of the books as the owner reads it (“1 April 2026”, “1 april 2026”). */
export function cardDay(day: string, locale: string | null | undefined): string {
  const at = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return day;
  return at.toLocaleDateString(isEnglish(locale) ? 'en-GB' : 'nl-NL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function fieldValue(
  field: (typeof FIELD_LABELS)[number],
  value: unknown,
  t: Words,
  locale: string | null | undefined,
): string {
  if (field === 'formKind' && typeof value === 'string') {
    return t(`finance.card.formKind.${value}` as ServerMessageKey);
  }
  if (field === 'vatFiling' && typeof value === 'string') {
    return t(`finance.card.vatFiling.${value}` as ServerMessageKey);
  }
  if (field === 'vatSchemes' && Array.isArray(value)) {
    const formatted = value
      .filter(
        (v): v is { startsOn: string; endsOn: string | null; scheme: string } =>
          typeof v === 'object' && v !== null && typeof (v as { startsOn?: unknown }).startsOn === 'string',
      )
      .map((p) => {
        const name = t(`finance.card.vatScheme.${p.scheme}` as ServerMessageKey);
        const from = cardDay(p.startsOn, locale);
        return p.endsOn ? `${name} (${from} – ${cardDay(p.endsOn, locale)})` : `${name} (${from} →)`;
      });
    return formatted.length > 0 ? formatted.join(', ') : t('finance.card.field.empty');
  }
  if (
    (field === 'vatCashScheme' ||
      field === 'icpYearlyPermit' ||
      field === 'euKor' ||
      field === 'distanceSalesForeignVat' ||
      field === 'distanceSalesOptedForeign') &&
    typeof value === 'boolean'
  ) {
    return t(value ? 'finance.card.yes' : 'finance.card.no');
  }
  if (field === 'icpPeriod' && typeof value === 'string') {
    return t(`finance.card.period.${value}` as ServerMessageKey);
  }
  if ((field === 'icpYearlyPermitDue' || field === 'endedOn') && typeof value === 'string') {
    return cardDay(value, locale);
  }
  if (field === 'euKorCountries' && Array.isArray(value)) {
    return value.length > 0 ? value.join(', ') : t('finance.card.field.empty');
  }
  return plain(value, t);
}

/**
 * A business's details as `Label: value` lines, in the order the settings screen shows them. A new business lists only
 * what it is given (`skipBlank`); a change also says what it empties.
 */
function fieldLines(
  values: Record<string, unknown>,
  t: Words,
  locale: string | null | undefined,
  skipBlank = false,
): string[] {
  return FIELD_LABELS.filter(
    (f) => f in values && values[f] !== undefined && !(skipBlank && blank(values[f])),
  ).map((f) =>
    t('finance.card.field', {
      label: t(`finance.card.field.${f}` as ServerMessageKey),
      value: fieldValue(f, values[f], t, locale),
    }),
  );
}

const settingsCard = (
  ask: FinanceAskContext,
  t: Words,
  parts: {
    act: string;
    business: string | null;
    title: string;
    question: QuestionKey;
    whatHappens: string[];
    facts: unknown;
  },
) =>
  card(ask, t, {
    ...parts,
    facts: asFacts(parts.facts),
    attempt: 'change Finance settings',
    cardText: t('finance.card.settings.ask'),
  });

/** Adding a business. */
export const askAddAdministration: FinanceAsk<
  Record<string, unknown> & { name: string; chart?: string; formKind?: FormKind | null }
> = async (input, ask) => {
  const t = wordsFor(ask);
  const resolvedChart = input.chart === 'empty' ? 'empty' : templateForForm(input.formKind ?? null);
  const chartLine =
    resolvedChart === 'empty'
      ? t('finance.card.add.empty')
      : resolvedChart === 'nl_small_business'
        ? t('finance.card.add.chartNamed', { template: t('finance.card.template.nl_small_business') })
        : resolvedChart === 'nl_eenmanszaak'
          ? t('finance.card.add.chartNamed', { template: t('finance.card.template.nl_eenmanszaak') })
          : t('finance.card.add.chart');
  return settingsCard(ask, t, {
    act: 'add_administration',
    business: input.name,
    title: t('finance.card.add.title', { business: input.name }),
    question: 'finance.card.add.question',
    whatHappens: [...fieldLines(input, t, ask.locale, true), chartLine],
    // When `chart` is omitted ("the template for its form"), hash with the previous runtime's Zod default
    // (`nl_small_business`) so a pending card passes `cardStillTrue` cleanly after a rollback.
    facts: {
      input: input.chart === undefined ? { ...input, chart: 'nl_small_business' } : input,
    },
  });
};

/** Changing a business's details. */
export const askUpdateAdministration: FinanceAsk<{
  administrationId: string;
  expectedVersion: number;
  changes: Record<string, unknown>;
  effectiveFrom?: string | undefined;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  if (admin.version !== input.expectedVersion) throw staleError({ id: admin.id, version: admin.version });
  const nextFormKind =
    input.changes.formKind !== undefined
      ? ((input.changes.formKind as FormKind | null) ?? null)
      : ((admin.formKind as FormKind | null) ?? null);
  let freedAnswerDrafts = 0;
  if (nextFormKind !== ((admin.formKind as FormKind | null) ?? null)) {
    const accounts = await ask.db.select().from(financeAccounts).where(eq(financeAccounts.adminId, admin.id));
    freedAnswerDrafts = (await unfittingAnswerDrafts(ask.db, admin.id, nextFormKind, accounts)).length;
  }
  return settingsCard(ask, t, {
    act: 'update_administration',
    business: admin.name,
    title: t('finance.card.update.title', { business: admin.name }),
    question: 'finance.card.update.question',
    whatHappens: [
      ...fieldLines(input.changes, t, ask.locale),
      ...(input.effectiveFrom
        ? [t('finance.card.update.from', { date: cardDay(input.effectiveFrom, ask.locale) })]
        : []),
      ...(freedAnswerDrafts > 0 ? [t('finance.card.freedAnswers', { count: freedAnswerDrafts })] : []),
    ],
    facts: {
      administrationId: admin.id,
      business: admin.name,
      version: admin.version,
      changes: input.changes,
      effectiveFrom: input.effectiveFrom ?? null,
      freedAnswerDrafts,
    },
  });
};

/** The fields of an account a card shows, in the order the settings screen has them. */
const ACCOUNT_FIELDS = [
  'name',
  'type',
  'role',
  'revenueKind',
  'defaultVatCode',
  'rgsCode',
  'activeFrom',
  'activeUntil',
] as const;
type AccountField = (typeof ACCOUNT_FIELDS)[number];
type AccountValues = { code: string; name: string; type: string } & Partial<
  Record<Exclude<AccountField, 'name' | 'type'>, string | null>
>;

/** One field of an account as the owner reads it: its kind and role in words, nothing as “empty”. */
export function accountValue(field: AccountField, value: string | null | undefined, t: Words): string {
  if (field === 'type' && value) return t(`finance.card.kind.${value}` as ServerMessageKey);
  if (field === 'revenueKind') return t(`finance.card.revenueKind.${value ?? 'none'}` as ServerMessageKey);
  if (field === 'role') {
    if (!value) return t('finance.card.role.none');
    return t(
      KNOWN_ACCOUNT_ROLES.has(value)
        ? (`finance.card.role.${value}` as ServerMessageKey)
        : 'finance.card.role.other',
    );
  }
  return value || t('finance.card.field.empty');
}

type AccountNow = AccountValues & Record<AccountField, string | null>;

/**
 * What saving an account does, a line for each field: a new account with its kind, then whatever else it is given; a
 * changed one with each field from what it is to what it becomes (a field left out is emptied, so that shows too). The
 * account's name at the start of a line only says which account it is about, so it is shortened there; a name it is
 * given or changed to is written in full on its own line.
 */
function accountLines(
  given: AccountValues,
  now: AccountNow | undefined,
  t: Words,
  keptHiddenRole = false,
): string[] {
  const label = (f: AccountField) => t(`finance.card.accountField.${f}` as ServerMessageKey);
  const field = (account: string, f: AccountField, value: string | null | undefined) =>
    t('finance.card.account.changes', {
      account,
      changes: t('finance.card.field', { label: label(f), value: accountValue(f, value, t) }),
    });
  if (!now) {
    const account = t('finance.card.account', { code: given.code, name: shortName(given.name) });
    return [
      t('finance.card.account.new', {
        account,
        details: t('finance.card.field', {
          label: label('type'),
          value: accountValue('type', given.type, t),
        }),
      }),
      ...(shortName(given.name) !== given.name ? [field(account, 'name', given.name)] : []),
      ...ACCOUNT_FIELDS.filter((f) => f !== 'name' && f !== 'type' && given[f]).map((f) =>
        field(account, f, given[f]),
      ),
    ];
  }
  const account = t('finance.card.account', { code: now.code, name: shortName(now.name) });
  const changes = ACCOUNT_FIELDS.filter((f) => (given[f] ?? null) !== (now[f] ?? null)).map((f) =>
    t('finance.card.account.changes', {
      account,
      changes: t('finance.card.change', {
        label: label(f),
        from: accountValue(f, now[f], t),
        to: accountValue(f, given[f], t),
      }),
    }),
  );
  const lines = changes.length ? changes : [t('finance.card.account.same', { account })];
  return keptHiddenRole ? [...lines, t('finance.card.account.roleStays', { account })] : lines;
}

/** An account as a card's facts keep it: each field it shows, in full. */
const accountFacts = (a: Partial<AccountNow> & { code: string }) =>
  Object.fromEntries(['code', ...ACCOUNT_FIELDS].map((f) => [f, a[f as AccountField] ?? null]));

/** Adding or changing accounts: every one of them, as it is now and as it would be. */
export const askAccounts: FinanceAsk<{
  administrationId: string;
  expectedVersion: number;
  accounts: readonly AccountValues[];
  effectiveFrom?: string | undefined;
  protocolMinor?: number | undefined;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  if (admin.version !== input.expectedVersion) throw staleError({ id: admin.id, version: admin.version });
  const allAccounts = await ask.db
    .select()
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, admin.id));
  const byCode = new Map(allAccounts.map((a) => [a.code, a]));
  const resolved = input.accounts.map((a) => {
    const now = byCode.get(a.code);
    const revenueKind = savedRevenueKind(
      a.revenueKind as RevenueKind | null | undefined,
      now,
      input.protocolMinor,
    );
    return { now, ...resolveAccountSave({ ...a, revenueKind }, now, input.protocolMinor) };
  });
  const adminFormKind = (admin.formKind as FormKind | null) ?? null;
  const allowedForForm = new Set(rolesFor(adminFormKind));
  let rolesReady: boolean | null = null;
  for (const { account: a, now } of resolved) {
    const roleChanged = !now || now.role !== a.role;
    const typeChanged = Boolean(now && now.type !== a.type);
    if (a.role === null || (!roleChanged && !typeChanged)) continue;
    if (roleChanged && NEW_RELEASE_B_ROLES.has(a.role)) {
      rolesReady ??= await ask.rolesReady();
      if (!rolesReady) {
        throw financeError('not_built', 'This role comes with the next update.', {
          reason: 'roles_not_ready',
          accountCode: a.code,
          role: a.role,
        });
      }
    }
    if (!roleFitsAccountType(a.role as AccountRole, a.type as AccountType)) {
      throw new ApiError('bad_request', `An account of kind ${a.type} can’t hold the ${a.role} role.`, {
        details: { code: 'invalid_role', reason: 'role_account_type', accountCode: a.code, role: a.role },
      });
    }
    if (adminFormKind === null && FORM_SPECIFIC_ROLES.has(a.role as AccountRole)) {
      throw financeError('in_use', 'Confirm this business’s legal form first before setting this role.', {
        reason: 'form_unconfirmed',
        accountCode: a.code,
        role: a.role,
      });
    }
    if (!allowedForForm.has(a.role as AccountRole)) {
      throw new ApiError('bad_request', 'This role isn’t used for this business’s legal form.', {
        details: { code: 'invalid_role', reason: 'role_not_for_form', accountCode: a.code, role: a.role },
      });
    }
  }
  // Build the resulting full chart so we can check freed answer drafts (including 1760/1770 renames/closes) and
  // balances left behind when moving current_account, vat_settlement or transit.
  const nextChartMap = new Map(
    allAccounts.map((a) => [
      a.code,
      {
        code: a.code,
        name: a.name,
        type: a.type,
        role: a.role,
        activeFrom: a.activeFrom,
        activeUntil: a.activeUntil,
      },
    ]),
  );
  for (const { account: a, now } of resolved) {
    nextChartMap.set(a.code, {
      code: a.code,
      name: a.name,
      type: a.type as AccountType,
      role: a.role,
      activeFrom: a.activeFrom ?? now?.activeFrom ?? null,
      activeUntil: a.activeUntil ?? now?.activeUntil ?? null,
    });
  }
  const losingBalanceWatch = resolved.flatMap(({ account: a, now }) =>
    now?.role && LEFT_BEHIND_BALANCE_ROLES.has(now.role as AccountRole) && a.role !== now.role
      ? [{ accountId: now.id, code: now.code, name: a.name, role: now.role as AccountRole }]
      : [],
  );
  const [unfitting, leftBehindBalances] = await Promise.all([
    unfittingAnswerDrafts(ask.db, admin.id, adminFormKind, [...nextChartMap.values()]),
    leftBehindAccountBalances(ask.db, admin.id, losingBalanceWatch),
  ]);
  const freedAnswerDrafts = unfitting.length;
  return settingsCard(ask, t, {
    act: 'upsert_accounts',
    business: admin.name,
    title: t('finance.card.accounts.title', { business: admin.name }),
    question: 'finance.card.accounts.question',
    whatHappens: [
      ...resolved.flatMap(({ account: a, now, keptHiddenRole }) => accountLines(a, now, t, keptHiddenRole)),
      ...leftBehindBalances.map((b) =>
        t('finance.card.leftBehind', {
          account: t('finance.card.account', { code: b.accountCode, name: shortName(b.accountName) }),
          amount: cardMoney(Math.abs(b.balance), admin.baseCurrency),
        }),
      ),
      ...(freedAnswerDrafts > 0 ? [t('finance.card.freedAnswers', { count: freedAnswerDrafts })] : []),
      ...(input.effectiveFrom
        ? [t('finance.card.update.from', { date: cardDay(input.effectiveFrom, ask.locale) })]
        : []),
    ],
    facts: {
      administrationId: admin.id,
      business: admin.name,
      version: admin.version,
      effectiveFrom: input.effectiveFrom ?? null,
      accounts: resolved.map(({ account: a, now }) => ({
        given: accountFacts(a),
        now: now ? accountFacts(now) : null,
      })),
      freedAnswerDrafts,
      leftBehindBalances,
    },
  });
};

/** The fields of a bank account a card shows. */
const BANK_FIELDS = ['name', 'iban', 'currency', 'account'] as const;

/** Adding or changing a bank account: a new one in full, a changed one from what it is to what it becomes. */
export const askBankAccount: FinanceAsk<{
  administrationId: string;
  id?: string | undefined;
  name: string;
  iban: string;
  currency: string;
  accountCode: string;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  const [before] = input.id
    ? await ask.db
        .select({ bank: financeBankAccounts, code: financeAccounts.code, accountName: financeAccounts.name })
        .from(financeBankAccounts)
        .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
        .where(and(eq(financeBankAccounts.id, input.id), eq(financeBankAccounts.adminId, admin.id)))
    : [];
  if (input.id && !before) throw notFound('Bank account');
  const [ledger] = await ask.db
    .select({ code: financeAccounts.code, name: financeAccounts.name })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, admin.id), eq(financeAccounts.code, input.accountCode)));
  const after = {
    name: input.name,
    // As it is saved: without spaces, in capitals.
    iban: normalizeIban(input.iban),
    currency: input.currency,
    account: t('finance.card.account', { code: input.accountCode, name: ledger?.name ?? '' }).trim(),
  };
  const now = before
    ? {
        name: before.bank.name,
        iban: before.bank.iban,
        currency: before.bank.currency,
        account: t('finance.card.account', { code: before.code, name: before.accountName }).trim(),
      }
    : null;
  let lines: string[];
  if (!now) lines = [t('finance.card.bankAccount.line', after)];
  else {
    // A line for each field it changes, the bank account named by its name as it is now.
    const account = shortName(now.name);
    const changes = BANK_FIELDS.filter((f) => now[f] !== after[f]).map((f) =>
      t('finance.card.account.changes', {
        account,
        changes: t('finance.card.change', {
          label: t(`finance.card.bankField.${f}` as ServerMessageKey),
          from: now[f],
          to: after[f],
        }),
      }),
    );
    lines = changes.length ? changes : [t('finance.card.account.same', { account })];
  }
  return settingsCard(ask, t, {
    act: 'upsert_bank_account',
    business: admin.name,
    title: t('finance.card.bankAccount.title', { business: admin.name }),
    question: 'finance.card.bankAccount.question',
    whatHappens: lines,
    facts: {
      administrationId: admin.id,
      business: admin.name,
      bankAccountId: input.id ?? null,
      before: before
        ? {
            name: before.bank.name,
            iban: before.bank.iban,
            currency: before.bank.currency,
            accountCode: before.code,
            accountName: before.accountName,
          }
        : null,
      after: {
        name: after.name,
        iban: after.iban,
        currency: after.currency,
        accountCode: input.accountCode,
        accountName: ledger?.name ?? null,
      },
    },
  });
};

/** Closing a month. */
export const askCloseMonth: FinanceAsk<{ administrationId: string; period: string }> = async (input, ask) => {
  const t = wordsFor(ask);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  const vars = { month: input.period, business: admin.name };
  // The bank link may still bring lines into the month: the card says so, and the owner's yes to it is their
  // confirmation. The day is in its facts, so a yes after the link moved on is asked again.
  const through = await linkBehindMonth(ask.db, ask.burrowId, admin.id, monthRange(input.period).endsOn);
  const link =
    through === undefined
      ? []
      : [
          through === null
            ? t('finance.card.close.linkNotYet', vars)
            : t('finance.card.close.linkBehind', { ...vars, day: through }),
        ];
  return settingsCard(ask, t, {
    act: 'close_month',
    business: admin.name,
    title: t('finance.card.close.title', vars),
    question: 'finance.card.close.question',
    whatHappens: [t('finance.card.close.after', vars), ...link],
    facts: { administrationId: admin.id, ...vars, ...(through === undefined ? {} : { linkBehind: through }) },
  });
};

/** Reopening a month. */
export const askReopenMonth: FinanceAsk<{
  administrationId: string;
  period: string;
  reason: string;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  const vars = { month: input.period, business: admin.name };
  return settingsCard(ask, t, {
    act: 'reopen_month',
    business: admin.name,
    title: t('finance.card.reopen_month.title', vars),
    question: 'finance.card.reopen_month.question',
    whatHappens: [
      t('finance.card.reopen_month.after', vars),
      t('finance.card.why', { reason: input.reason }),
    ],
    facts: { administrationId: admin.id, ...vars, reason: input.reason },
  });
};
