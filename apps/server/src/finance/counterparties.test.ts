import { describe, expect, it } from 'vitest';
import { normalizeCounterpartyName, normalizeIban, normalizeTaxId } from './counterparties';

describe('a counterparty as compared', () => {
  it('leaves out case, accents, punctuation and legal forms', () => {
    expect(normalizeCounterpartyName('Acme Supplies B.V.')).toBe('acme supplies');
    expect(normalizeCounterpartyName('ACME   supplies bv')).toBe('acme supplies');
    expect(normalizeCounterpartyName('Café Zoë V.O.F.')).toBe('cafe zoe');
    expect(normalizeCounterpartyName('Example Trading GmbH & Co. KG')).toBe('example trading co');
    // A name that is only a legal form keeps it.
    expect(normalizeCounterpartyName('B.V.')).toBe('bv');
  });

  it('writes tax ids and IBANs one way', () => {
    expect(normalizeTaxId('nl 0000.99998.b57')).toBe('NL000099998B57');
    expect(normalizeIban('nl91 abna 0417 1643 00')).toBe('NL91ABNA0417164300');
  });
});
