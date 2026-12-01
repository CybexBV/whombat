/**
 * The cards the assistant asks the owner with before it changes their books (docs/architecture/finance.md,
 * “Assistant”): one builder per command, used as that command's `assistant` (`financeCommand`). A card says, in the
 * owner's language, exactly what the yes would do: the booking's date, lines, accounts and amounts; the document, bank
 * line or month it is about; the settings as they would be. Its title and the assistant's line above it say what kind
 * of change it is, with at most the owner's own business's short name; the log keeps only the generic `attempt`.
 *
 * A builder also refuses what the yes would refuse anyway (a draft that changed, a document that is gone), so the
 * assistant hears it now rather than the owner later.
 */
import { formatEuro, type ProposalLine } from '@whombat/core';
import { currencyExponent, minorToDecimal } from '@whombat/core/finance';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client';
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
import { type ServerMessageKey, tServer } from '../../i18n/catalog';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { proposalView } from '../booking/proposals';
import { normalizeIban } from '../counterparties';
import { toFinanceDossierSummary } from '../documents/views';
import { checkDraftFits } from '../ledger/approve';
import type { FinanceAsk, FinanceAskContext, FinanceCard } from '../module';
import { financeError, staleError } from '../module';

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

/** The parts every card shares. */
function card(
  ask: FinanceAskContext,
  t: Words,
  parts: Omit<FinanceCard, 'explainer' | 'target'> & { business?: string | null },
): FinanceCard {
  const { business, ...rest } = parts;
  return {
    ...rest,
    target: business ?? t('finance.card.finance'),
    explainer: t('finance.card.explainer', { agent: ask.agent }),
  };
}

async function businessName(db: Db, burrowId: string, adminId: string | null): Promise<string | null> {
  return (await businessOf(db, burrowId, adminId))?.name ?? null;
}

/** A business's short name and the currency its books are kept in. */
async function businessOf(db: Db, burrowId: string, adminId: string | null) {
  if (!adminId) return null;
  const [row] = await db
    .select({ name: financeAdministrations.name, currency: financeAdministrations.baseCurrency })
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, adminId), eq(financeAdministrations.burrowId, burrowId)));
  return row ?? null;
}

async function requireBusiness(db: Db, burrowId: string, adminId: string) {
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
  db: Db,
  adminId: string,
  lines: readonly ProposalLine[],
  currency: string,
  t: Words,
): Promise<string[]> {
  const codes = [...new Set(lines.map((l) => l.accountCode))];
  const named = codes.length
    ? await db
        .select({ code: financeAccounts.code, name: financeAccounts.name })
        .from(financeAccounts)
        .where(and(eq(financeAccounts.adminId, adminId), inArray(financeAccounts.code, codes)))
    : [];
  const names = new Map(named.map((a) => [a.code, a.name]));
  return lines.map((l) => {
    const account = t('finance.card.account', {
      code: l.accountCode,
      name: names.get(l.accountCode) ?? '',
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
}

/** A draft booking at the version the assistant read, or refused as the owner would be. */
async function draftAt(db: Db, burrowId: string, proposalId: string, expectedVersion: number) {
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

/** A dossier as one line: who, which number, how much. */
async function dossierLine(db: Db, burrowId: string, dossierId: string, t: Words): Promise<string> {
  const [row] = await db
    .select({ dossier: financeDossiers, counterparty: financeCounterparties.name })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(and(eq(financeDossiers.id, dossierId), eq(financeDossiers.burrowId, burrowId)));
  if (!row) throw notFound('Dossier');
  const s = toFinanceDossierSummary(row.dossier, row.counterparty, 0);
  const parts = [
    s.counterpartyName,
    s.invoiceNumber,
    s.issueDate,
    s.totalGross !== null ? cardMoney(s.totalGross, s.currency ?? 'EUR') : null,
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

/** Posting a draft into the journal. */
export const askPost: FinanceAsk<{ proposalId: string; expectedVersion: number }> = async (input, ask) => {
  const t = wordsFor(ask);
  const row = await draftAt(ask.db, ask.burrowId, input.proposalId, input.expectedVersion);
  // A draft that can't be posted gets no card: the owner's yes would only fail. The assistant hears what is wrong, as
  // posting would say it, and fixes the draft first.
  const { problems } = await proposalView(ask.db, row);
  if (problems.length)
    throw financeError('proposal_problems', 'This booking can’t be posted yet.', { problems });
  const admin = await businessOf(ask.db, ask.burrowId, row.adminId);
  // Nor one that no longer fits its invoice, its bank line or what is open: the assistant drafts it again first.
  await checkDraftFits(ask.db, row, admin?.currency ?? 'EUR');
  const business = admin?.name ?? null;
  return card(ask, t, {
    attempt: 'post a booking in Finance',
    act: 'post',
    business,
    title: t('finance.card.post.title', { business: business ?? '' }),
    question: t('finance.card.post.question'),
    whatHappens: [
      t('finance.card.booking', {
        date: row.entryDate,
        description: row.description || t('finance.card.noDescription'),
      }),
      // The yes posts exactly this version of the draft: a later change asks again.
      t('finance.card.version', { version: row.version }),
      ...(await bookingLines(ask.db, row.adminId, row.lines, admin?.currency ?? 'EUR', t)),
      t('finance.card.post.after'),
    ],
    cardText: t('finance.card.post.ask'),
  });
};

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
  return card(ask, t, {
    attempt: 'reject a draft booking in Finance',
    act: 'reject',
    business,
    title: t('finance.card.reject.title', { business: business ?? '' }),
    question: t('finance.card.reject.question'),
    whatHappens: [
      t('finance.card.booking', {
        date: row.entryDate,
        description: row.description || t('finance.card.noDescription'),
      }),
      t('finance.card.version', { version: row.version }),
      ...(await bookingLines(ask.db, row.adminId, row.lines, admin?.currency ?? 'EUR', t)),
      ...(input.reason ? [t('finance.card.why', { reason: input.reason })] : []),
      t('finance.card.reject.after'),
    ],
    cardText: t('finance.card.reject.ask'),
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
    question: t('finance.card.reverse.question'),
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
    question: `${t(action === 'ignore' ? 'finance.card.ignore.title' : 'finance.card.restore.title')}?`,
    whatHappens: [
      t('finance.card.bankLine', {
        date: line.bookingDate,
        party: line.counterpartyName || t('finance.card.bankLine.noParty'),
        amount: cardMoney(line.amount, line.currency),
      }),
      ...(line.description ? [line.description] : []),
      t(action === 'ignore' ? 'finance.card.ignore.after' : 'finance.card.restore.after'),
    ],
    cardText: t('finance.card.bank.ask'),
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
  return card(ask, t, {
    attempt: 'put a document in a business in Finance',
    act: 'route',
    business: admin.name,
    title: t('finance.card.route.title', { business: admin.name }),
    question: t('finance.card.route.question', { business: admin.name }),
    whatHappens: [
      await dossierLine(ask.db, ask.burrowId, input.dossierId, t),
      t('finance.card.route.after', { business: admin.name }),
    ],
    cardText: t('finance.card.document.ask'),
  });
};

type DossierAct =
  | { action: 'ready'; expectedVersion: number; fxRate?: string }
  | { action: 'not_invoice' | 'not_duplicate' | 'reopen'; expectedVersion: number }
  | { action: 'duplicate'; expectedVersion: number; of: string }
  | { action: 'link'; expectedVersion: number; relatedDossierId: string | null };

/** A dossier's action: ready, not an invoice, a duplicate or not, a credit note's invoice, reopen. */
export const askDossierAct: FinanceAsk<{ dossierId: string; act: DossierAct }> = async (input, ask) => {
  const t = wordsFor(ask);
  const act = input.act;
  // The yes drafts at this rate: one that isn't above zero would only be refused after it.
  if (act.action === 'ready' && act.fxRate !== undefined && !(Number(act.fxRate) > 0))
    throw badRequest('The rate must be above zero.');
  const row = await dossierAt(ask.db, ask.burrowId, input.dossierId, act.expectedVersion);
  const admin = await businessOf(ask.db, ask.burrowId, row.adminId);
  const business = admin?.name ?? null;
  const title =
    act.action === 'link'
      ? t(act.relatedDossierId ? 'finance.card.link.title' : 'finance.card.unlink.title')
      : t(`finance.card.${act.action}.title` as ServerMessageKey);
  const extra: string[] = [];
  if (act.action === 'duplicate')
    extra.push(
      t('finance.card.duplicate.of', { document: await dossierLine(ask.db, ask.burrowId, act.of, t) }),
    );
  if (act.action === 'link' && act.relatedDossierId)
    extra.push(
      t('finance.card.link.to', {
        document: await dossierLine(ask.db, ask.burrowId, act.relatedDossierId, t),
      }),
    );
  if (act.action === 'ready') {
    // The rate is used only for an invoice in another currency than the books': the owner sees the one the yes uses.
    const currency = row.fields.currency;
    const rate = act.fxRate && admin && currency && currency !== admin.currency ? act.fxRate : null;
    extra.push(
      rate
        ? t('finance.card.ready.afterAtRate', { rate, base: admin?.currency ?? '', currency: currency ?? '' })
        : t('finance.card.ready.after'),
    );
  }
  if (act.action === 'not_invoice' || act.action === 'duplicate')
    extra.push(t('finance.card.not_invoice.after'));
  if (act.action === 'reopen') extra.push(t('finance.card.reopen.after'));
  return card(ask, t, {
    attempt: 'decide on a document in Finance',
    act: act.action,
    business,
    title,
    question: `${title}?`,
    whatHappens: [await dossierLine(ask.db, ask.burrowId, input.dossierId, t), ...extra],
    cardText: t('finance.card.document.ask'),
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
    question: t('finance.card.explain.question'),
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
  'vatPeriod',
  'officialFiler',
  'officialFilerNote',
] as const;

const blank = (v: unknown) => v === null || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * A business's details as `Label: value` lines, in the order the settings screen shows them. A new business lists only
 * what it is given (`skipBlank`); a change also says what it empties.
 */
function fieldLines(values: Record<string, unknown>, t: Words, skipBlank = false): string[] {
  return FIELD_LABELS.filter(
    (f) => f in values && values[f] !== undefined && !(skipBlank && blank(values[f])),
  ).map((f) =>
    t('finance.card.field', {
      label: t(`finance.card.field.${f}` as ServerMessageKey),
      value: plain(values[f], t),
    }),
  );
}

const settingsCard = (
  ask: FinanceAskContext,
  t: Words,
  parts: { act: string; business: string | null; title: string; question: string; whatHappens: string[] },
) => card(ask, t, { ...parts, attempt: 'change Finance settings', cardText: t('finance.card.settings.ask') });

/** Adding a business. */
export const askAddAdministration: FinanceAsk<
  Record<string, unknown> & { name: string; chart?: string }
> = async (input, ask) => {
  const t = wordsFor(ask);
  return settingsCard(ask, t, {
    act: 'add_administration',
    business: input.name,
    title: t('finance.card.add.title', { business: input.name }),
    question: t('finance.card.add.question', { business: input.name }),
    whatHappens: [
      ...fieldLines(input, t, true),
      t(input.chart === 'empty' ? 'finance.card.add.empty' : 'finance.card.add.chart'),
    ],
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
  return settingsCard(ask, t, {
    act: 'update_administration',
    business: admin.name,
    title: t('finance.card.update.title', { business: admin.name }),
    question: t('finance.card.update.question'),
    whatHappens: [
      ...fieldLines(input.changes, t),
      ...(input.effectiveFrom ? [t('finance.card.update.from', { date: input.effectiveFrom })] : []),
    ],
  });
};

/** The fields of an account a card shows, in the order the settings screen has them. */
const ACCOUNT_FIELDS = [
  'name',
  'type',
  'role',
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
function accountValue(field: AccountField, value: string | null | undefined, t: Words): string {
  if (field === 'type' && value) return t(`finance.card.kind.${value}` as ServerMessageKey);
  if (field === 'role')
    return t(value ? (`finance.card.role.${value}` as ServerMessageKey) : 'finance.card.role.none');
  return value || t('finance.card.field.empty');
}

/**
 * What saving an account does, as one line: a new account with its kind and whatever else it is given, a changed one
 * with each field from what it is to what it becomes (a field left out is emptied, so that shows too).
 */
function accountLine(
  given: AccountValues,
  now: (AccountValues & Record<AccountField, string | null>) | undefined,
  t: Words,
): string {
  const label = (f: AccountField) => t(`finance.card.accountField.${f}` as ServerMessageKey);
  if (!now) {
    const details = ACCOUNT_FIELDS.filter((f) => f !== 'name' && (f === 'type' || given[f])).map((f) =>
      t('finance.card.field', { label: label(f), value: accountValue(f, given[f], t) }),
    );
    return t('finance.card.account.new', {
      account: t('finance.card.account', { code: given.code, name: given.name }),
      details: details.join(' · '),
    });
  }
  const account = t('finance.card.account', { code: now.code, name: now.name });
  const changes = ACCOUNT_FIELDS.filter((f) => (given[f] ?? null) !== (now[f] ?? null)).map((f) =>
    t('finance.card.change', {
      label: label(f),
      from: accountValue(f, now[f], t),
      to: accountValue(f, given[f], t),
    }),
  );
  return changes.length
    ? t('finance.card.account.changes', { account, changes: changes.join('; ') })
    : t('finance.card.account.same', { account });
}

/** Adding or changing accounts: every one of them, as it is now and as it would be. */
export const askAccounts: FinanceAsk<{
  administrationId: string;
  expectedVersion: number;
  accounts: readonly AccountValues[];
  effectiveFrom?: string | undefined;
}> = async (input, ask) => {
  const t = wordsFor(ask);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  if (admin.version !== input.expectedVersion) throw staleError({ id: admin.id, version: admin.version });
  const codes = input.accounts.map((a) => a.code);
  const existing = codes.length
    ? await ask.db
        .select()
        .from(financeAccounts)
        .where(and(eq(financeAccounts.adminId, admin.id), inArray(financeAccounts.code, codes)))
    : [];
  const byCode = new Map(existing.map((a) => [a.code, a]));
  return settingsCard(ask, t, {
    act: 'upsert_accounts',
    business: admin.name,
    title: t('finance.card.accounts.title', { business: admin.name }),
    question: t('finance.card.accounts.question'),
    whatHappens: [
      ...input.accounts.map((a) => accountLine(a, byCode.get(a.code), t)),
      ...(input.effectiveFrom ? [t('finance.card.update.from', { date: input.effectiveFrom })] : []),
    ],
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
  let line: string;
  if (!before) line = t('finance.card.bankAccount.line', after);
  else {
    const now = {
      name: before.bank.name,
      iban: before.bank.iban,
      currency: before.bank.currency,
      account: t('finance.card.account', { code: before.code, name: before.accountName }).trim(),
    };
    const changes = BANK_FIELDS.filter((f) => now[f] !== after[f]).map((f) =>
      t('finance.card.change', {
        label: t(`finance.card.bankField.${f}` as ServerMessageKey),
        from: now[f],
        to: after[f],
      }),
    );
    line = changes.length
      ? t('finance.card.account.changes', { account: now.name, changes: changes.join('; ') })
      : t('finance.card.account.same', { account: now.name });
  }
  return settingsCard(ask, t, {
    act: 'upsert_bank_account',
    business: admin.name,
    title: t('finance.card.bankAccount.title', { business: admin.name }),
    question: t('finance.card.bankAccount.question'),
    whatHappens: [line],
  });
};

/** Closing a month. */
export const askCloseMonth: FinanceAsk<{ administrationId: string; period: string }> = async (input, ask) => {
  const t = wordsFor(ask);
  const admin = await requireBusiness(ask.db, ask.burrowId, input.administrationId);
  const vars = { month: input.period, business: admin.name };
  return settingsCard(ask, t, {
    act: 'close_month',
    business: admin.name,
    title: t('finance.card.close.title', vars),
    question: t('finance.card.close.question', vars),
    whatHappens: [t('finance.card.close.after', vars)],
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
    question: t('finance.card.reopen_month.question', vars),
    whatHappens: [
      t('finance.card.reopen_month.after', vars),
      t('finance.card.why', { reason: input.reason }),
    ],
  });
};
