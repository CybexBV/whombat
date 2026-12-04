import type { FinanceRouting } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { type AdministrationRow, routingFor, toFinanceAdministration } from './views';

const row = {
  id: 'fad_holding00001',
  name: 'Holding',
  legalName: 'Voorbeeld Holding B.V.',
  legalForm: 'B.V.',
  country: 'NL',
  registrationId: null,
  vatId: null,
  vatTaxNumber: null,
  tradeNames: [],
  addresses: [],
  matchByAddress: true,
  formerNames: [],
  baseCurrency: 'EUR',
  fiscalYearStartMonth: 1,
  startDate: '2027-01-01',
  vatPeriod: 'quarter',
  ledgerOfRecord: { kind: 'whombat' },
  officialFiler: 'accountant',
  officialFilerNote: null,
  chartTemplate: null,
  formKind: null,
  vatFiling: null,
  vatCashScheme: null,
  skippedRoles: null,
  version: 1,
  createdAt: new Date('2027-01-01T00:00:00Z'),
  updatedAt: new Date('2027-01-01T00:00:00Z'),
} as unknown as AdministrationRow;

const byAddress: FinanceRouting = {
  decision: 'assigned',
  rule: 'buyer_address',
  evidence: [],
  candidates: [row.id],
  reason: null,
};

describe('a business recognised by its address, for apps of each age', () => {
  it('sends whether its address decides only to apps that know it', () => {
    expect(toFinanceAdministration(row, 41).matchByAddress).toBe(true);
    expect(toFinanceAdministration(row).matchByAddress).toBe(true);
    expect('matchByAddress' in toFinanceAdministration(row, 40)).toBe(false);
  });

  it('sends the new rule as none to older apps, keeping the decision', () => {
    expect(routingFor(byAddress, 41)).toBe(byAddress);
    expect(routingFor(byAddress, 40)).toEqual({ ...byAddress, rule: null });
    expect(routingFor({ ...byAddress, rule: 'buyer_vat_id' }, 40).rule).toBe('buyer_vat_id');
    expect(routingFor(null, 40)).toBeNull();
  });

  it('sends the full-name rule only to apps from its minor', () => {
    const byName: FinanceRouting = { ...byAddress, rule: 'buyer_legal_name' };
    expect(routingFor(byName, 65)).toBe(byName);
    expect(routingFor(byName, undefined)).toBe(byName);
    expect(routingFor(byName, 64)).toEqual({ ...byName, rule: null });
    expect(routingFor(byAddress, 64)).toBe(byAddress);
  });
});
