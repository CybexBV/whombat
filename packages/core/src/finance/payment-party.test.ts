import { describe, expect, it } from 'vitest';
import { likelyCostOf, paymentPartyKind } from './payment-party.js';

// Card payments in the shape the bank writes them: a made-up moment, terminal and card.
const card = (descriptor: string) =>
  `${descriptor} 14-03-2027 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I12345`;
const paid = (counterpartyName: string | null, description = 'Factuur F2027001') => ({
  counterpartyName,
  description,
});

describe('what a payment’s party is', () => {
  it('guesses the cost of a card payment from the shop’s name as the bank writes it', () => {
    expect(likelyCostOf(paid(null, card('OpenProvider3DS ROTTERDAM NLD')))).toBe('hosting');
    expect(likelyCostOf(paid(null, card('PORKBUN3DS PORTLAND USA')))).toBe('hosting');
    expect(likelyCostOf(paid('KPN B.V.'))).toBe('phone_internet');
    expect(likelyCostOf(paid(null, card('VOORBEELD PRINT UTRECHT NLD')))).toBeNull();
    // Usually private is no cost category.
    expect(likelyCostOf(paid('Albert Heijn B.V.'))).toBeNull();
  });

  it('reads a payment a provider collected by its shop, never as the provider’s own costs', () => {
    expect(likelyCostOf(paid('Stichting Mollie Payments'))).toBeNull();
    expect(likelyCostOf(paid('Hetzner Online GmbH via Stichting Mollie Payments'))).toBe('hosting');
  });

  it('tells a company from what is usually private and from a person', () => {
    expect(paymentPartyKind(paid(null, card('OpenProvider3DS ROTTERDAM NLD')), false)).toBe('company');
    expect(paymentPartyKind(paid(null, card('VOORBEELD PRINT UTRECHT NLD')), false)).toBe('company');
    expect(paymentPartyKind(paid('Voorbeeld Advies B.V.'), false)).toBe('company');
    expect(paymentPartyKind(paid('Albert Heijn B.V.'), false)).toBe('private');
    expect(paymentPartyKind(paid('J. de Vries'), false)).toBeNull();
    expect(paymentPartyKind(paid(null, 'Overboeking'), false)).toBeNull();
    // Where the party's bookings usually go to a cost, that is what it is, whatever the list says.
    expect(paymentPartyKind(paid('J. de Vries'), true)).toBe('company');
    expect(paymentPartyKind(paid('Albert Heijn B.V.'), true)).toBe('company');
  });
});
