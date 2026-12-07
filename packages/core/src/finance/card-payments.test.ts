import { describe, expect, it } from 'vitest';
import {
  bankLineName,
  bankLinePaidOn,
  plainCapitals,
  readCardPayment,
  readCardShop,
} from './card-payments.js';

// Made-up shops in the shapes the bank writes.
const card = (descriptor: string, moment = '14-03-2027 10:42', tail = '') =>
  `${descriptor} ${moment} TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I12345${tail}`;

describe('readCardPayment', () => {
  it('reads the shop and the card’s day, leaving the country out', () => {
    expect(readCardPayment(card('VOORBEELD PRINT UTRECHT NLD'))).toEqual({
      merchant: 'VOORBEELD PRINT UTRECHT',
      day: '2027-03-14',
    });
  });

  it('keeps a shop without a country as written', () => {
    expect(readCardPayment(card('EXAMPLE HOSTING GMBH MUSTERSTADT'))?.merchant).toBe(
      'EXAMPLE HOSTING GMBH MUSTERSTADT',
    );
  });

  it('takes the shop before a platform’s star, and the shop after a collector’s', () => {
    expect(readCardPayment(card('EXAMPLEAI* MONTHLY PLAN DUBLIN 4'))?.merchant).toBe('EXAMPLEAI');
    expect(readCardPayment(card('EXAMPLEAI *PLAN SUBSCR DUBLIN'))?.merchant).toBe('EXAMPLEAI');
    expect(readCardPayment(card('PAYPAL *PAPERCLIPSHOP 4029357733 GBR'))?.merchant).toBe(
      'PAPERCLIPSHOP 4029357733',
    );
  });

  it('reads the Dutch labels, a foreign one’s bracket and a line without a terminal', () => {
    expect(
      readCardPayment(
        'VOORBEELD WINKEL ROTTERDAM NLD 01-11-2027 17:43 KAARTNR: 4000 12** **** 0002 TRANSACTIENR: I73569',
      ),
    ).toEqual({ merchant: 'VOORBEELD WINKEL ROTTERDAM', day: '2027-11-01' });
    expect(
      readCardPayment(
        card('[EXAMPLE CLOUD SAN FRANCISCO USA', '02-11-2027 05:50', ' CURRENCY: USD 6.44 RATE: 0.9'),
      )?.merchant,
    ).toBe('EXAMPLE CLOUD SAN FRANCISCO');
    expect(
      readCardPayment(
        'EXAMPLEPAY*AB12CD Dublin IRL 03-11-2027 19:43 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I1',
      ),
    ).toEqual({ merchant: 'EXAMPLEPAY', day: '2027-11-03' });
  });

  it('reads nothing from a transfer, the bank’s own costs or a day that doesn’t exist', () => {
    expect(readCardPayment('Factuur F-2027-0042 Voorbeeld Print')).toBeNull();
    expect(
      readCardPayment('Kosten Zakelijk Betalingsverkeer Factuurnr. 123 Periode: 01-12-2026 / 31-12-2026'),
    ).toBeNull();
    expect(readCardPayment(card('VOORBEELD PRINT UTRECHT NLD', '31-02-2027 10:42'))).toBeNull();
    expect(readCardPayment(null)).toBeNull();
  });
});

describe('bankLineName', () => {
  it('keeps the bank’s name and falls back to the card’s shop', () => {
    const words = card('VOORBEELD PRINT UTRECHT NLD');
    expect(bankLineName({ counterpartyName: 'Voorbeeld Print B.V.', description: words })).toBe(
      'Voorbeeld Print B.V.',
    );
    expect(bankLineName({ counterpartyName: null, description: words })).toBe('VOORBEELD PRINT UTRECHT');
    expect(bankLineName({ counterpartyName: '  ', description: words })).toBe('VOORBEELD PRINT UTRECHT');
    expect(bankLineName({ counterpartyName: null, description: 'Overboeking' })).toBeNull();
  });
});

describe('bankLinePaidOn', () => {
  it('dates a card payment by the card’s day, anything else by the booking', () => {
    expect(
      bankLinePaidOn({ bookingDate: '2027-03-15', description: card('VOORBEELD PRINT UTRECHT NLD') }),
    ).toBe('2027-03-14');
    expect(bankLinePaidOn({ bookingDate: '2027-03-15', description: 'Overboeking' })).toBe('2027-03-15');
    // A day after the booking isn't this payment's.
    expect(
      bankLinePaidOn({ bookingDate: '2027-03-10', description: card('VOORBEELD PRINT UTRECHT NLD') }),
    ).toBe('2027-03-10');
  });
});

describe('readCardShop', () => {
  it('names the shop, its place and the moment, in plain capitals', () => {
    expect(readCardShop(card('VOORBEELD PRINT        UTRECHT      NLD', '04-11-2027 10:42'))).toEqual({
      shop: 'Voorbeeld Print',
      place: 'Utrecht',
      day: '2027-11-04',
      time: '10:42',
    });
  });

  it('keeps the place in the name when the network wrote single spaces, and reads no other words', () => {
    expect(readCardShop(card('VOORBEELD PRINT UTRECHT NLD'))).toMatchObject({
      shop: 'Voorbeeld Print Utrecht',
      place: null,
      time: '10:42',
    });
    expect(readCardShop(card('PAYPAL *PAPERCLIPSHOP   LONDON GBR'))?.place).toBeNull();
    expect(readCardShop('Factuur F-2027-0042 Voorbeeld Print')).toBeNull();
  });
});

describe('plainCapitals', () => {
  it('writes a name in capitals as a name, and leaves mixed case alone', () => {
    expect(plainCapitals('VOORBEELD PRINT B.V.')).toBe('Voorbeeld Print B.V.');
    expect(plainCapitals('Example Cloud')).toBe('Example Cloud');
  });
});
