/**
 * The fixture world's supplier cards (Whombat finance.md, To do): suppliers whose invoices wait on the suspense account
 * for one plain choice, and the choice that teaches them. The fixture world keeps no drafts behind a card: a choice
 * marks the card chosen, as the box's card shows after one, and says every invoice is ready, or none drafted again when
 * the account stays the same. A card counts the payments that wait under it as a fixed number, as the box counts them.
 */
import type {
  FinanceAccount,
  FinanceSupplierCard,
  FinanceSupplierOption,
  SupplierChoiceKey,
} from '@whombat/core';
import type {
  FinanceSupplierChoiceBody,
  FinanceSupplierChoiceDone,
  FinanceSupplierChoicesBody,
  FinanceSupplierChoicesDone,
} from '@whombat/core/contracts';
import {
  fitsSupplierAccount,
  isPlainSupplierChoice,
  SUPPLIER_CHOICE_ACCOUNTS,
  SUPPLIER_CHOICE_ORDER,
  supplierAccountOpen,
} from '@whombat/core/finance';
import { HOLD, TRADE } from './financeFixtureWorld';

/** The fixture chart's own (English) accounts that stand in for the template's. */
const FIXTURE_CODES: Partial<Record<SupplierChoiceKey, string>> = {
  phone_internet: '4400',
  energy: '4300',
  office: '4120',
};

export interface FixtureSupplierCards {
  cards: FinanceSupplierCard[];
}

/** The choices a card offers in a business with `chart`, as the box gives them: *Private* with no account. */
export function fixtureSupplierOptions(chart: readonly FinanceAccount[]): FinanceSupplierOption[] {
  return SUPPLIER_CHOICE_ORDER.flatMap((choice): FinanceSupplierOption[] => {
    if (isPlainSupplierChoice(choice)) {
      const template = SUPPLIER_CHOICE_ACCOUNTS[choice];
      const own = chart.find((a) => a.code === (FIXTURE_CODES[choice] ?? template.code));
      return [{ choice, accountCode: own?.code ?? null, accountName: own?.name ?? template.name }];
    }
    if (choice === 'private') return [{ choice, accountCode: null, accountName: '' }];
    if (choice !== 'for_accountant') return [];
    const suspense = chart.find((a) => a.role === 'suspense');
    return suspense ? [{ choice, accountCode: suspense.code, accountName: suspense.name }] : [];
  });
}

export function seedSupplierCards(
  accounts: readonly FinanceAccount[],
  seeded: boolean,
): FixtureSupplierCards {
  if (!seeded) return { cards: [] };
  const card = (
    administrationId: string,
    counterpartyId: string,
    name: string,
    documents: number,
    suggested: SupplierChoiceKey | null,
    payments = 0,
  ): FinanceSupplierCard => ({
    administrationId,
    counterpartyId,
    name,
    documents,
    ...(payments > 0 ? { payments } : {}),
    firstDay: '2026-07-01',
    lastDay: '2026-09-15',
    chosen: null,
    suggested,
    suggestedAccountCode: null,
    options: fixtureSupplierOptions(accounts.filter((a) => a.administrationId === administrationId)),
  });
  return {
    cards: [
      // Three of its invoices were paid already: their payments wait under the card.
      card(TRADE, 'fcp_fxcloud', 'Example Cloud Ltd', 24, null, 3),
      card(TRADE, 'fcp_fxtelecom', 'Voorbeeld Telecom B.V.', 3, 'phone_internet'),
      card(HOLD, 'fcp_fxcloud', 'Example Cloud Ltd', 2, null),
    ],
  };
}

/** To do's cards: on the first page of one business's list or every business's, never for what waits for one. */
export function fixtureSupplierCardsAnswer(
  store: FixtureSupplierCards,
  only: string | null,
  staging: boolean,
): FinanceSupplierCard[] {
  return staging ? [] : store.cards.filter((c) => !only || c.administrationId === only);
}

/** A choice on a card: refused as stale when the card shows another choice or account than the one sent as expected. */
export function fixtureSupplierChoice(
  store: FixtureSupplierCards,
  accounts: readonly FinanceAccount[],
  counterpartyId: string,
  body: FinanceSupplierChoiceBody,
): FinanceSupplierChoiceDone | 'stale' | 'bad_account' {
  const card = store.cards.find(
    (c) => c.counterpartyId === counterpartyId && c.administrationId === body.administrationId,
  );
  const shown = card?.chosen ?? null;
  const expected = body.expected;
  if (
    !card ||
    (shown === null || expected === null
      ? shown !== expected
      : shown.choice !== expected.choice || shown.accountCode !== expected.accountCode)
  )
    return 'stale';
  // *Private* takes the invoices out of the business: the card goes.
  if (body.choice === 'private') {
    store.cards = store.cards.filter((c) => c !== card);
    return { redrafted: 0, ready: 0, private: card.documents, card: null };
  }
  let accountCode: string | null;
  let accountName: string | null;
  if (body.choice === 'other') {
    const picked = accounts.find(
      (a) => a.administrationId === body.administrationId && a.code === body.accountCode,
    );
    if (
      !picked ||
      !fitsSupplierAccount(picked) ||
      !supplierAccountOpen(picked, [card.firstDay, card.lastDay])
    )
      return 'bad_account';
    accountCode = picked.code;
    accountName = picked.name;
  } else {
    const option = card.options.find((o) => o.choice === body.choice);
    accountCode = option?.accountCode ?? null;
    accountName = option?.accountName ?? null;
  }
  // As the box: another choice on the account already chosen drafts nothing again.
  const unchanged = shown !== null && shown.accountCode === accountCode;
  card.chosen = { choice: body.choice, accountCode, accountName };
  card.suggested = null;
  const redrafted = unchanged ? 0 : card.documents;
  return { redrafted, ready: redrafted, card };
}

/** *Use all suggestions*: each card's choice as its own card makes it; one that refuses is named and left as it is. */
export function fixtureSupplierChoices(
  store: FixtureSupplierCards,
  accounts: readonly FinanceAccount[],
  body: FinanceSupplierChoicesBody,
): FinanceSupplierChoicesDone {
  const done: FinanceSupplierChoicesDone = { done: 0, redrafted: 0, ready: 0, private: 0, refused: [] };
  for (const { counterpartyId, ...choice } of body.choices) {
    const one = fixtureSupplierChoice(store, accounts, counterpartyId, choice);
    if (one === 'stale' || one === 'bad_account') {
      done.refused.push({
        administrationId: choice.administrationId,
        counterpartyId,
        code: one,
        reason: null,
      });
      continue;
    }
    done.done++;
    done.redrafted += one.redrafted;
    done.ready += one.ready;
    done.private += one.private ?? 0;
  }
  return done;
}
