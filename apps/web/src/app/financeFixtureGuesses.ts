/**
 * Fixture mode's first guesses and answers for many at once (`whombat:fixture-finance-guesses`, or
 * `VITE_FIXTURE_FINANCE_GUESSES=1`), beside the seeded world: supplier cards with a suggestion from each source (a
 * supplier Whombat knows, a word on the invoices, the owner's choice in another business, a supermarket as *Private?*),
 * a group of Trading's receipts asking how they were paid and one still to type, Whombat's reasons on “Which
 * business?”, and bookings whose VAT is a guess for the accountant. Suppliers, shops and amounts are made up.
 *
 * i18n-ignore-file: the fixture world's own made-up documents, like packages/fixtures.
 */
import type {
  AccountantReportItem,
  FinanceAccountantReport,
  FinanceBusinessGroup,
  FinanceBusinessReason,
  FinanceBusinessReasons,
  FinanceDossier,
  FinanceItemAsk,
  FinanceReceiptGroup,
  SupplierChoiceKey,
  SupplierSuggestionSource,
} from '@whombat/core';
import type { FinanceItemAnswersBody, FinanceItemAnswersDone } from '@whombat/core/contracts';
import { addMonths, monthOf } from '@whombat/core/finance';
import { type FixtureSupplierCards, fixtureSupplierOptions } from './financeFixtureSupplierChoice';
import { addDossier, dayOf, HOLD, TRADE, type World } from './financeFixtureWorld';

/** The switch: `localStorage['whombat:fixture-finance-guesses']`. */
export const FINANCE_GUESSES_FIXTURE_KEY = 'whombat:fixture-finance-guesses';

/** `option`, else `VITE_FIXTURE_FINANCE_GUESSES`, else the switch in localStorage, else off. */
export function financeGuessesSeeded(option?: boolean): boolean {
  if (option !== undefined) return option;
  if (import.meta.env.VITE_FIXTURE_FINANCE_GUESSES)
    return import.meta.env.VITE_FIXTURE_FINANCE_GUESSES === '1';
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_GUESSES_FIXTURE_KEY) === '1';
  } catch {
    // Storage may be shut: off.
    return false;
  }
}

export interface FixtureGuesses {
  /** Trading's receipts that ask how they were paid, oldest first, until answered. */
  receipts: FinanceItemAsk[];
}

/** The suggested cards: name, invoices, the suggestion and where it comes from. */
const SUGGESTED: readonly [
  string,
  string,
  string,
  number,
  SupplierChoiceKey,
  SupplierSuggestionSource,
  string?,
][] = [
  [TRADE, 'fcp_fxmobiel', 'Voorbeeld Mobiel B.V.', 12, 'phone_internet', 'known_supplier'],
  [TRADE, 'fcp_fxads', 'Example Ads Ltd', 5, 'marketing', 'invoice_words', 'advertising'],
  [HOLD, 'fcp_fxtank', 'Voorbeeld Tankstation B.V.', 4, 'car', 'invoice_words', 'brandstof'],
  [TRADE, 'fcp_fxsuper', 'Voorbeeld Supermarkt', 3, 'private', 'known_supplier'],
];

/** Trading's receipts asking how they were paid: shop, day of last month, total, fuel's deducted VAT. */
const RECEIPTS: readonly [string, string, number, number, number?][] = [
  ['rg_fuel', 'Voorbeeld Tankstation', 4, 6850, 1189],
  ['rg_lunch', 'Voorbeeld Lunchroom', 9, 2340],
  ['rg_park', 'Voorbeeld Parkeren', 12, 450],
  ['rg_paper', 'Voorbeeld Kantoorboekhandel', 17, 1899],
];

export function seedGuesses(world: World, suppliers: FixtureSupplierCards, now: number): FixtureGuesses {
  for (const [administrationId, counterpartyId, name, documents, suggested, from, word] of SUGGESTED)
    suppliers.cards.push({
      administrationId,
      counterpartyId,
      name,
      documents,
      firstDay: '2026-07-01',
      lastDay: '2026-09-15',
      chosen: null,
      suggested,
      suggestedAccountCode: null,
      suggestedFrom: from,
      ...(word ? { suggestedWord: word } : {}),
      // *Private* sends back the invoices the card listed, as shown.
      ...(suggested === 'private'
        ? {
            dossiers: Array.from({ length: documents }, (_, i) => ({
              id: `fds_${counterpartyId.slice(4)}${i + 1}`,
              version: 1,
            })),
          }
        : {}),
      options: fixtureSupplierOptions(world.accounts.filter((a) => a.administrationId === administrationId)),
    });
  // The telecom supplier's suggestion is what the owner chose for it in Holding.
  for (const c of suppliers.cards) if (c.suggested && !c.suggestedFrom) c.suggestedFrom = 'other_business';
  suppliers.cards.sort((a, b) => b.documents - a.documents || a.name.localeCompare(b.name));

  const last = addMonths(monthOf(new Date(now).toISOString().slice(0, 10)), -1);
  const chart = world.accounts.filter((a) => a.administrationId === TRADE);
  const own = chart.find((a) => a.role === 'current_account' || a.role === 'private_deposits');
  const cash = chart.find((a) => a.role === 'cash');
  const receipts = RECEIPTS.map(([key, shop, day, total, fuelVat]): FinanceItemAsk => {
    addDossier(world, {
      key,
      sup: shop,
      no: null,
      date: dayOf(last, day),
      gross: total,
      rate: '21',
      admin: TRADE,
      status: 'booked',
      kind: 'receipt',
    });
    return {
      itemRef: `receipt:fds_fx${key}`,
      dossierId: `fds_fx${key}`,
      documentKind: 'receipt',
      counterpartyName: shop,
      invoiceNumber: null,
      documentDate: dayOf(last, day),
      dueDate: null,
      open: total,
      currency: 'EUR',
      ownMoney: own
        ? {
            role: own.role === 'private_deposits' ? 'private_deposits' : 'current_account',
            accountCode: own.code,
            accountName: own.name,
          }
        : null,
      ownMoneyBlocked: own ? null : 'no_account',
      cashAccount: cash ? { accountCode: cash.code, accountName: cash.name } : null,
      canNotReceipt: true,
      fuelVat: fuelVat ?? null,
      putOff: false,
      paidBy: null,
    };
  });
  // A photo of a receipt still to be typed, whose form asks how it was paid.
  addDossier(world, {
    key: 'rg_bakery',
    sup: 'Voorbeeld Bakkerij',
    no: null,
    date: dayOf(last, 20),
    gross: 1450,
    rate: '9',
    admin: TRADE,
    status: 'needs_review',
    kind: 'receipt',
  });
  return { receipts };
}

/** To do's receipts' card: on the first page, beside everything or the choices, for Trading or every business. */
export function fixtureReceiptGroups(
  guesses: FixtureGuesses,
  query: URLSearchParams,
): { receiptGroups: FinanceReceiptGroup[] } | Record<string, never> {
  const only = query.get('administrationId');
  const group = query.get('group');
  const shown =
    guesses.receipts.length >= 2 &&
    !query.get('cursor') &&
    !query.get('reason') &&
    !query.get('only') &&
    !query.get('period') &&
    (!group || group === 'choice') &&
    (!only || only === TRADE);
  return shown
    ? {
        receiptGroups: [
          { administrationId: TRADE, count: guesses.receipts.length, receipts: [...guesses.receipts] },
        ],
      }
    : {};
}

/** One answer for many receipts: each as shown, else refused as changed; answered ones leave the card. */
export function fixtureItemAnswers(
  guesses: FixtureGuesses,
  body: FinanceItemAnswersBody,
): FinanceItemAnswersDone {
  const refused: FinanceItemAnswersDone['refused'] = [];
  let done = 0;
  for (const item of body.items) {
    const ask = guesses.receipts.find((r) => r.dossierId === item.dossierId && r.itemRef === item.itemRef);
    if (!ask || ask.open !== item.open) {
      refused.push({ dossierId: item.dossierId, code: 'stale', reason: null });
      continue;
    }
    guesses.receipts = guesses.receipts.filter((r) => r !== ask);
    done++;
  }
  return { done, drafted: body.answer === 'card' ? 0 : done, refused };
}

/** Where the made-up suppliers' earlier invoices went, by supplier name. */
const EARLIER: Record<string, readonly [string, number][]> = {
  'Acme Cloud B.V.': [
    [TRADE, 24],
    [HOLD, 2],
  ],
  'Voorbeeld Telecom B.V.': [[TRADE, 3]],
  'Example Print B.V.': [[HOLD, 2]],
};

const likelyOf = (reasons: readonly FinanceBusinessReason[]): FinanceBusinessReasons['likely'] => {
  const paid = reasons.find((r) => r.why === 'paid_from');
  if (paid?.administrationId) return { to: 'business', administrationId: paid.administrationId };
  const earlier = reasons.filter((r) => r.why === 'earlier_invoices');
  const only = earlier.length === 1 ? earlier[0]?.administrationId : null;
  return only ? { to: 'business', administrationId: only } : null;
};

/** “Which business?”'s groups with Whombat's reasons: who paid them, a person who is none of the businesses. */
export function withFixtureReasons(groups: readonly FinanceBusinessGroup[]): FinanceBusinessGroup[] {
  return groups.map((g) => {
    const paid = new Map<string, number>();
    for (const d of g.dossiers)
      if (d.paidFromAdministrationId)
        paid.set(d.paidFromAdministrationId, (paid.get(d.paidFromAdministrationId) ?? 0) + 1);
    const reasons: FinanceBusinessReason[] = [
      ...[...paid].map(([administrationId, count]) => ({
        administrationId,
        why: 'paid_from' as const,
        count,
      })),
      ...(g.by === 'addressee'
        ? [{ administrationId: null, why: 'addressed_to_person' as const, count: g.waiting }]
        : [{ administrationId: HOLD, why: 'earlier_invoices' as const, count: 2 }]),
    ];
    return { ...g, why: { reasons, likely: likelyOf(reasons) } };
  });
}

/** A document's reasons while it asks which business: who paid it, then where its supplier's invoices went. */
export function fixtureBusinessReasons(
  dossier: FinanceDossier,
  paidBy: string | null,
): FinanceBusinessReasons | null {
  const reasons: FinanceBusinessReason[] = [
    ...(paidBy ? [{ administrationId: paidBy, why: 'paid_from' as const, count: 1 }] : []),
    ...(EARLIER[dossier.fields.supplier.name ?? ''] ?? []).map(([administrationId, count]) => ({
      administrationId,
      why: 'earlier_invoices' as const,
      count,
    })),
  ];
  return reasons.length > 0 ? { reasons, likely: likelyOf(reasons) } : null;
}

/** The VAT return's count of bookings whose VAT is a guess: Trading's two for the accountant. */
export function fixtureVatGuesses(administrationId: string): { vatGuesses: number } | Record<string, never> {
  return administrationId === TRADE ? { vatGuesses: 2 } : {};
}

/**
 * The accountant's list with its first two bookings for the accountant marked as a VAT guess, and their count; Trading's
 * list, which has none, gets a made-up one.
 */
export function withFixtureVatGuesses(report: FinanceAccountantReport): FinanceAccountantReport {
  let marked = 0;
  const items = report.items.map((item): AccountantReportItem => {
    if (item.kind !== 'suspense_open' || item.answer !== 'for_accountant' || marked >= 2) return item;
    marked++;
    return { ...item, vatGuess: true };
  });
  if (marked === 0 && report.administrationId === TRADE) {
    items.unshift({
      kind: 'suspense_open',
      entryId: 'fen_fxvatguess',
      entryNumber: 41,
      entryDate: report.to,
      bankLineId: null,
      accountCode: '1990',
      accountName: 'To sort out',
      debit: 12100,
      credit: 0,
      counterpartyName: 'Example Cloud Ltd',
      description: 'Example Cloud Ltd',
      answer: 'for_accountant',
      isFallback: false,
      vatGuess: true,
    });
    marked = 1;
  }
  return marked > 0 ? { ...report, items, vatGuesses: marked } : report;
}
