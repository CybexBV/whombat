import type { FinanceDossierItem, FinanceItemAsk } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  type DossierStanding,
  dossierStanding,
  type StandingFacts,
  standingLine,
  standingWords,
} from './standing';

const BIZ = 'Voorbeeld B.V.';

const facts = (over: Partial<StandingFacts> = {}): StandingFacts => ({
  status: 'booked',
  kind: 'purchase_invoice',
  reason: null,
  asksBusiness: false,
  arrivalAsked: false,
  checksOk: true,
  draft: 'none',
  business: BIZ,
  ...over,
});

const ask = (over: Partial<FinanceItemAsk> = {}): FinanceItemAsk => ({
  itemRef: 'cp_0001:2027-0412',
  dossierId: 'fds_0000000000000000000001',
  documentKind: 'purchase_invoice',
  counterpartyName: 'Voorbeeld Hosting',
  invoiceNumber: '2027-0412',
  documentDate: '2026-07-20',
  dueDate: null,
  open: 4150,
  currency: 'EUR',
  ownMoney: { role: 'current_account', accountCode: '1700', accountName: 'Current account' },
  ownMoneyBlocked: null,
  cashAccount: null,
  canNotReceipt: false,
  fuelVat: null,
  putOff: false,
  paidBy: null,
  statementsThrough: '2026-12-03',
  ...over,
});

const item = (over: Partial<FinanceDossierItem> = {}): FinanceDossierItem => ({
  side: 'payable',
  open: 4150,
  currency: 'EUR',
  paymentDrafted: false,
  paid: null,
  ask: null,
  pair: null,
  ...over,
});

/** The facts a sentence names, with plain markers for money and days so each fact shows as given. */
const fmt = {
  locale: 'en-GB',
  money: (cents: number, currency?: string | null) => `${currency ?? ''}:${cents}`,
  day: (date: string) => `day:${date}`,
};

describe('where a booked document stands', () => {
  it('names the payment that isn’t found, the party, the business and the statements’ last day', () => {
    const standing = dossierStanding(facts({ item: item({ ask: ask() }) }));
    expect(standing).toEqual({
      kind: 'how_paid',
      business: BIZ,
      amount: 4150,
      currency: 'EUR',
      party: 'Voorbeeld Hosting',
      statementsThrough: '2026-12-03',
      said: null,
    });
    const words = standingWords(standing as DossierStanding, fmt);
    expect(words.lead).toContain(BIZ);
    for (const fact of ['EUR:4150', 'Voorbeeld Hosting', BIZ, 'day:2026-12-03'])
      expect(words.rest).toContain(fact);
  });

  it('leaves out the party when there is none, and the statements when the owner said how', () => {
    const noParty = dossierStanding(facts({ item: item({ ask: ask({ counterpartyName: '  ' }) }) }));
    expect(noParty).toMatchObject({ kind: 'how_paid', party: null });
    expect(standingWords(noParty as DossierStanding, fmt).rest).toContain('day:2026-12-03');

    const said = dossierStanding(
      facts({ item: item({ ask: ask({ said: 'own_money', statementsThrough: undefined }) }) }),
    );
    expect(said).toMatchObject({ kind: 'how_paid', said: 'own_money', statementsThrough: null });
    expect(standingWords(said as DossierStanding, fmt).rest).not.toContain('day:');
  });

  it('names a payment that looks like it, by the card’s own day', () => {
    const paidBy = {
      id: 'fbl_0000000000000000000001',
      administrationId: 'fad_0000000000000000000001',
      bookingDate: '2026-03-06',
      amount: -12875,
      currency: 'EUR',
      counterpartyName: null,
      description: 'VOORBEELD HOSTING 04-03-2026 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001',
    };
    const standing = dossierStanding(
      facts({ item: item({ open: 12875, ask: ask({ open: 12875, paidBy }) }) }),
    );
    expect(standing).toEqual({
      kind: 'looks_paid',
      business: BIZ,
      line: { amount: 12875, currency: 'EUR', on: '2026-03-04', card: true },
    });
    const rest = standingWords(standing as DossierStanding, fmt).rest;
    expect(rest).toContain('EUR:12875');
    expect(rest).toContain('day:2026-03-04');
  });

  it('says paid with the day and how, and nothing left', () => {
    const bank = dossierStanding(facts({ item: item({ open: 0, paid: { on: '2026-03-04', by: 'bank' } }) }));
    expect(bank).toEqual({ kind: 'paid', business: BIZ, on: '2026-03-04', by: 'bank' });
    expect(standingWords(bank as DossierStanding, fmt).lead).toContain('day:2026-03-04');

    const own = dossierStanding(
      facts({ item: item({ open: 0, paid: { on: '2026-07-20', by: 'own_money' } }) }),
    );
    const ownWords = standingWords(own as DossierStanding, fmt);
    expect(ownWords.lead).not.toContain('day:');
    expect(ownWords.rest).not.toBe('');
  });

  it('tells a payment waiting as a draft, an open item that doesn’t ask yet, and an older box apart', () => {
    expect(dossierStanding(facts({ item: item({ open: 0, paymentDrafted: true }) }))?.kind).toBe(
      'payment_drafted',
    );
    expect(dossierStanding(facts({ item: item() }))?.kind).toBe('not_paid_yet');
    expect(dossierStanding(facts({ item: undefined }))).toEqual({ kind: 'booked', business: BIZ });
    expect(standingLine({ kind: 'booked', business: BIZ }, fmt)).toContain(BIZ);
  });
});

describe('where a document not booked yet stands', () => {
  const kindOf = (over: Partial<StandingFacts>) => dossierStanding(facts({ status: 'ready', ...over }))?.kind;

  it('names the one thing it waits for, the first that holds', () => {
    expect(kindOf({ status: 'new' })).toBe('reading');
    expect(kindOf({ status: 'error', problem: 'pdf_broken' })).toBe('unreadable');
    expect(kindOf({ status: 'needs_review', problem: 'no_text', asksBusiness: true })).toBe('unreadable');
    expect(kindOf({ asksBusiness: true, reason: 'check_fields' })).toBe('which_business');
    expect(kindOf({ kind: 'receipt', typeFirst: true, reason: 'check_fields' })).toBe('type_receipt');
    expect(kindOf({ reason: 'possible_duplicate' })).toBe('copy');
    expect(kindOf({ reason: 'unknown_vat' })).toBe('vat');
    expect(kindOf({ status: 'needs_review' })).toBe('check_fields');
    expect(kindOf({ checksOk: false, draft: 'bookable' })).toBe('check_fields');
    expect(kindOf({ arrivalAsked: true, draft: 'bookable' })).toBe('arrival');
    expect(kindOf({ status: 'proposed', draft: 'bookable' })).toBe('ready');
    expect(kindOf({ status: 'proposed', draft: 'held' })).toBe('held');
    expect(kindOf({})).toBe('no_draft');
  });

  it('says ready to book in its business', () => {
    const ready = dossierStanding(facts({ status: 'proposed', draft: 'bookable' }));
    expect(ready).toEqual({ kind: 'ready', business: BIZ });
    expect(standingWords(ready as DossierStanding, fmt).lead).toContain(BIZ);
  });

  it('says nothing of what the page’s own notice explains', () => {
    expect(dossierStanding(facts({ setAside: true }))).toBeNull();
    expect(dossierStanding(facts({ status: 'ready', beforeStart: true }))).toBeNull();
    expect(dossierStanding(facts({ status: 'duplicate' }))).toBeNull();
    expect(dossierStanding(facts({ status: 'not_invoice' }))).toBeNull();
  });

  it('has the same facts in Dutch', () => {
    const standing = dossierStanding(facts({ item: item({ ask: ask() }) })) as DossierStanding;
    const nl = standingWords(standing, { ...fmt, locale: 'nl-NL' });
    const en = standingWords(standing, fmt);
    expect(nl.rest).not.toBe(en.rest);
    for (const fact of ['EUR:4150', 'Voorbeeld Hosting', BIZ, 'day:2026-12-03'])
      expect(nl.rest).toContain(fact);
  });
});
