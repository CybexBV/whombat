import { describe, expect, it } from 'vitest';
import { invoiceWordsGuess } from './invoice-words.js';
import { KNOWN_SUPPLIERS, knownSupplierOf } from './known-suppliers.js';
import { SUPPLIER_CHOICE_ORDER } from './supplier-choice.js';
import { suggestSupplierChoice } from './supplier-suggestion.js';

const lookup = (names: string[], emails: string[] = [], vatIds: string[] = []) => ({ names, emails, vatIds });
const known = (names: string[], emails: string[] = [], vatIds: string[] = []) =>
  knownSupplierOf(lookup(names, emails, vatIds));

describe('the list of well-known suppliers', () => {
  it('holds a few hundred, each with a choice the card offers', () => {
    expect(KNOWN_SUPPLIERS.length).toBeGreaterThan(300);
    for (const k of KNOWN_SUPPLIERS) {
      expect(SUPPLIER_CHOICE_ORDER, k.names[0]?.name).toContain(k.choice);
      expect(k.names.length + k.domains.length + k.vatIds.length, k.names[0]?.name).toBeGreaterThan(0);
    }
  });

  it('matches by name as compared, legal forms and punctuation aside', () => {
    expect(known(['KPN B.V.'])?.supplier.choice).toBe('phone_internet');
    expect(known(['Koninklijke KPN N.V.'])?.supplier.choice).toBe('phone_internet');
    expect(known(['Hetzner Online GmbH'])?.supplier.choice).toBe('hosting');
    expect(known(['Shell Nederland Verkoopmaatschappij B.V.'])?.supplier.choice).toBe('car');
    expect(known(['Gall & Gall'])?.supplier.choice).toBe('private');
    expect(known(['Albert Heijn B.V.'])).toMatchObject({ supplier: { choice: 'private' }, by: 'name' });
    expect(known(['Example Trading B.V.'])).toBeNull();
  });

  it('matches a common word only as the whole name, never as the start of another', () => {
    expect(known(['Plus'])?.supplier.choice).toBe('private');
    expect(known(['Plus Accountancy B.V.'])).toBeNull();
    expect(known(['ING Bank N.V.'])?.supplier.choice).toBe('bank_costs');
    expect(known(['Ing. Jansen Advies'])).toBeNull();
    expect(known(['Total Solutions B.V.'])).toBeNull();
    expect(known(['Shellfish Company'])).toBeNull();
  });

  it('takes the VAT id first, then the email’s domain (or a subdomain), then the name', () => {
    expect(known(['Some Name'], [], ['IE 8256796 U'])).toMatchObject({
      supplier: { choice: 'software' },
      by: 'vat_id',
    });
    expect(known(['Example Cloud'], ['facturen@mail.kpn.com'])).toMatchObject({
      supplier: { choice: 'phone_internet' },
      by: 'domain',
    });
    expect(known(['Example Cloud'], ['billing@kpn.com.example.org'])).toBeNull();
    expect(known(['Hetzner'], ['noreply@example.com'])).toMatchObject({ by: 'name' });
  });

  it('reads a card payment’s shop past its 3-D Secure marker and the city after it', () => {
    expect(known(['OpenProvider3DS ROTTERDAM'])).toMatchObject({
      supplier: { choice: 'hosting' },
      by: 'name',
    });
    expect(known(['PORKBUN3DS PORTLAND'])?.supplier.choice).toBe('hosting');
    expect(known(['Neostrada 3DS AMSTERDAM'])?.supplier.choice).toBe('hosting');
    expect(known(['HETZNER3DS GUNZENHAUSEN'])?.supplier.choice).toBe('hosting');
    // A stand-in shop stays unknown, and the marker alone names nobody.
    expect(known(['VOORBEELDWINKEL3DS UTRECHT'])).toBeNull();
    expect(known(['3DS'])).toBeNull();
  });

  it('takes the more particular of two names that fit', () => {
    expect(known(['Vattenfall InCharge B.V.'])?.supplier.choice).toBe('car');
    expect(known(['Vattenfall Klantenservice N.V.'])?.supplier.choice).toBe('energy');
    expect(known(['Amazon Web Services EMEA SARL'])?.supplier.choice).toBe('hosting');
    expect(known(['Amazon EU S.a r.l.'])?.supplier.choice).toBe('office');
  });
});

describe('the words on the invoices', () => {
  it('suggest a choice from Dutch and English words, starts of longer words included', () => {
    expect(invoiceWordsGuess(['Jaarlicentie Pro', 'Licenties 5 gebruikers'])).toEqual({
      choice: 'software',
      word: 'licenties',
    });
    expect(invoiceWordsGuess(['Webhosting pakket M', 'Domeinnaam example.com'])?.choice).toBe('hosting');
    expect(invoiceWordsGuess(['Brandstof Euro95 42,1 L'])?.choice).toBe('car');
    expect(invoiceWordsGuess(['Monthly subscription'])?.word).toBe('subscription');
  });

  it('count each word once per choice, and a tie suggests nothing', () => {
    expect(invoiceWordsGuess(['Hosting', 'Hosting', 'Hosting', 'Licentie'])).toBeNull();
    expect(invoiceWordsGuess(['Hosting', 'Licentie', 'Server'])?.choice).toBe('hosting');
    expect(invoiceWordsGuess(['Consultancy work'])).toBeNull();
    expect(invoiceWordsGuess([null, '', '   '])).toBeNull();
  });

  it('match a short word only whole', () => {
    expect(invoiceWordsGuess(['ADSL modem'])).toBeNull();
    expect(invoiceWordsGuess(['Google Ads campagne'])?.choice).toBe('marketing');
  });
});

describe('the suggestion’s order', () => {
  const kpn = lookup(['KPN B.V.']);
  it('puts the owner’s own choice in another business first', () => {
    expect(
      suggestSupplierChoice({
        elsewhere: { choice: 'hosting', accountCode: null },
        supplier: kpn,
        lines: ['Licentie'],
      }),
    ).toEqual({ choice: 'hosting', accountCode: null, from: 'other_business' });
  });

  it('then the list, then the words, else nothing', () => {
    expect(suggestSupplierChoice({ elsewhere: null, supplier: kpn, lines: ['Licentie'] })).toEqual({
      choice: 'phone_internet',
      accountCode: null,
      from: 'known_supplier',
    });
    expect(
      suggestSupplierChoice({ elsewhere: null, supplier: lookup(['Voorbeeld Studio']), lines: ['Licentie'] }),
    ).toEqual({ choice: 'software', accountCode: null, from: 'invoice_words', word: 'licentie' });
    expect(
      suggestSupplierChoice({ elsewhere: null, supplier: lookup(['Voorbeeld Studio']), lines: ['Werk'] }),
    ).toBeNull();
  });
});
