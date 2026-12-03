import { describe, expect, it } from 'vitest';
import { bankFeeNamedParty, dutchBankCode, isOwnBankName } from './banks.js';

describe('Dutch bank codes and fee party names', () => {
  it('reads the four-letter bank code from Dutch IBANs only', () => {
    expect(dutchBankCode('NL91 ABNA 0417 1643 00')).toBe('ABNA');
    expect(dutchBankCode('NL02RABO0123456789')).toBe('RABO');
    expect(dutchBankCode('NL20INGB0001234567')).toBe('INGB');
    expect(dutchBankCode('DE89370400440532013000')).toBeNull();
    expect(dutchBankCode(null)).toBeNull();
  });

  it('recognises the account’s own bank and refuses other banks', () => {
    expect(isOwnBankName('ING Bank N.V.', 'NL20INGB0001234567')).toBe(true);
    expect(isOwnBankName('Coöperatieve Rabobank U.A.', 'NL02RABO0123456789')).toBe(true);
    expect(isOwnBankName('Rabobank Bankkosten', 'NL02RABO0123456789')).toBe(true);
    expect(isOwnBankName('ABN AMRO Bank N.V.', 'NL91ABNA0417164300')).toBe(true);
    expect(isOwnBankName('bunq B.V.', 'NL12BUNQ0001234567')).toBe(true);
    expect(isOwnBankName('ING Bank N.V.', 'NL02RABO0123456789')).toBe(false);
    expect(isOwnBankName('Albert Heijn', 'NL02RABO0123456789')).toBe(false);
  });

  it('treats empty names, fee-word-only names and the own bank as naming no party', () => {
    const rabo = 'NL02RABO0123456789';
    expect(bankFeeNamedParty(null, rabo)).toBeNull();
    expect(bankFeeNamedParty('   ', rabo)).toBeNull();
    expect(bankFeeNamedParty('Service fee', rabo)).toBeNull();
    expect(bankFeeNamedParty('Kosten betaalverkeer', rabo)).toBeNull();
    expect(bankFeeNamedParty('Bankkosten / provisie', rabo)).toBeNull();
    expect(bankFeeNamedParty('Rabobank', rabo)).toBeNull();
    expect(bankFeeNamedParty('Coöperatieve Rabobank U.A.', rabo)).toBeNull();
  });

  it('names another party on a fee-worded line, including another bank or a shop', () => {
    const rabo = 'NL02RABO0123456789';
    expect(bankFeeNamedParty('Albert Heijn', rabo)).toBe('Albert Heijn');
    expect(bankFeeNamedParty('Spotify Fees', rabo)).toBe('Spotify Fees');
    expect(bankFeeNamedParty('ING Bank N.V.', rabo)).toBe('ING Bank N.V.');
    // Unknown foreign IBAN keeps named parties in look.
    expect(bankFeeNamedParty('Deutsche Bank', 'DE89370400440532013000')).toBe('Deutsche Bank');
  });
});
