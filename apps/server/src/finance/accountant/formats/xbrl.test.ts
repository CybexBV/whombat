import {
  AccountantFact,
  AccountantFileProblem,
  AccountantIdentifiers,
  AccountantPeriod,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  buildDividendTaxXbrl,
  buildHostileXxeXbrl,
  buildIcpXbrl,
  buildIhzXbrl,
  buildKvkAnnualAccountsXbrl,
  buildNbaCompilationReportXbrl,
  buildObReturnXbrl,
  buildObSuppletieXbrl,
  buildVpbXbrl,
  SYNTHETIC_ENTITIES,
} from '../fixtures';
import { readAccountantFile } from './index';
import type { AccountantRead } from './types';

function factByKey(read: AccountantRead, key: string) {
  return read.facts.find((f) => f.key === key);
}

function assertSchemaValid(read: AccountantRead) {
  expect(AccountantIdentifiers.safeParse(read.identifiers).success).toBe(true);
  if (read.period) expect(AccountantPeriod.safeParse(read.period).success).toBe(true);
  for (const f of read.facts) expect(AccountantFact.safeParse(f).success).toBe(true);
  for (const p of read.problems) expect(AccountantFileProblem.safeParse(p).success).toBe(true);
}

describe('XBRL accountant readers', () => {
  it('reads NT20 OB return with ISO-8859-1 prolog into cents with evidence', async () => {
    const bytes = buildObReturnXbrl({ nt: 20, year: 2026, latin1: true, box5gVat: -450 });
    const read = await readAccountantFile({
      name: 'aangifte-ob-2026-Q3.xbrl',
      bytes,
      mediaType: 'application/octet-stream',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'vat_return',
      topic: 'vat',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
      period: { from: '2026-07-01', to: '2026-09-30' },
      fiscalYear: 2026,
      reference: 'OB-2026-Q3-001',
      stampedAt: '2026-10-15T14:30:00',
      pages: null,
      problems: [],
    });
    expect(read.identifiers.vatNumbers).toEqual([SYNTHETIC_ENTITIES.holding.vat]);
    expect(factByKey(read, 'vat.1a.base')).toEqual({
      key: 'vat.1a.base',
      value: { type: 'amount', amount: 2_500_000, currency: 'EUR' },
      evidence: {
        source: 'xbrl',
        concept: 'TaxedTurnoverSuppliesServicesGeneralTariff',
        context: 'ctx_ob',
      },
    });
    expect(factByKey(read, 'vat.1a.vat')?.value).toEqual({
      type: 'amount',
      amount: 525_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'vat.5b.vat')?.value).toEqual({
      type: 'amount',
      amount: 123_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'vat.5g.vat')?.value).toEqual({
      type: 'amount',
      amount: -45_000,
      currency: 'EUR',
    });
  });

  it('reads NT21 OB return entry points without code changes', async () => {
    const read = await readAccountantFile({
      name: 'ob-2027.xbrl',
      bytes: buildObReturnXbrl({ nt: 21, year: 2027, vatNumber: SYNTHETIC_ENTITIES.werk.vat }),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read.kind).toBe('vat_return');
    expect(read.fiscalYear).toBe(2027);
    expect(read.identifiers.vatNumbers).toEqual([SYNTHETIC_ENTITIES.werk.vat]);
  });

  it('reads OB suppletie with both box facts and vatcorr totals', async () => {
    const read = await readAccountantFile({
      name: 'suppletie-2026.xbrl',
      bytes: buildObSuppletieXbrl({ totalOld: 4200, totalNew: 5700, difference: 1500 }),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'vat_correction',
      topic: 'vat',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
    });
    expect(factByKey(read, 'vat.1a.base')?.value).toEqual({
      type: 'amount',
      amount: 10_000_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'vatcorr.total_old')?.value).toEqual({
      type: 'amount',
      amount: 420_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'vatcorr.total_new')?.value).toEqual({
      type: 'amount',
      amount: 570_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'vatcorr.difference')?.value).toEqual({
      type: 'amount',
      amount: 150_000,
      currency: 'EUR',
    });
  });

  it('sums ICP concepts across all customer contexts', async () => {
    const read = await readAccountantFile({
      name: 'icp-2026-Q3.xbrl',
      bytes: buildIcpXbrl(),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'icp_return',
      topic: 'icp',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
      reference: 'ICP-2026-Q3-001',
    });
    expect(factByKey(read, 'icp.supplies')).toEqual({
      key: 'icp.supplies',
      value: { type: 'amount', amount: 400_000, currency: 'EUR' },
      evidence: { source: 'xbrl', concept: 'SuppliesAmount', context: null },
    });
    expect(factByKey(read, 'icp.services')?.value).toEqual({
      type: 'amount',
      amount: 200_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'icp.abc_supplies')).toEqual({
      key: 'icp.abc_supplies',
      value: { type: 'amount', amount: 50_000, currency: 'EUR' },
      evidence: { source: 'xbrl', concept: 'ABCSuppliesAmount', context: 'ctx_de' },
    });
  });

  it('reads VPB using Declarant and End contexts only and respects functional currency', async () => {
    const read = await readAccountantFile({
      name: 'vpb-2025.xbrl',
      bytes: buildVpbXbrl({ currency: 'USD' }),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'corporate_tax_return',
      topic: 'corporate_tax',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
      period: { from: '2025-01-01', to: '2025-12-31' },
      fiscalYear: 2025,
    });
    // Must keep only Declarant RSIN, never SubsidiaryCompany RSIN.
    expect(read.identifiers.rsins).toEqual([SYNTHETIC_ENTITIES.holding.rsin]);
    expect(read.identifiers.names).toEqual([SYNTHETIC_ENTITIES.holding.name]);
    // Must take Declarant profit (85,000), not SubsidiaryCompany (999,999).
    expect(factByKey(read, 'vpb.taxable_profit')?.value).toEqual({
      type: 'amount',
      amount: 8_500_000,
      currency: 'USD',
    });
    // Must take End assets (240,000), not Begin assets (180,000).
    expect(factByKey(read, 'vpb.fiscal_assets')?.value).toEqual({
      type: 'amount',
      amount: 24_000_000,
      currency: 'USD',
    });
    expect(factByKey(read, 'vpb.tax')?.value).toEqual({
      type: 'amount',
      amount: 1_615_000,
      currency: 'USD',
    });
  });

  it('reads dividend tax return facts, date and withholding agent identity', async () => {
    const read = await readAccountantFile({
      name: 'div-aangifte.xbrl',
      bytes: buildDividendTaxXbrl(),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'dividend_tax_return',
      topic: 'dividend_tax',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
      period: { from: '2026-05-15', to: '2026-05-15' },
      fiscalYear: 2026,
    });
    expect(read.identifiers.rsins).toEqual([SYNTHETIC_ENTITIES.holding.rsin]);
    expect(read.identifiers.names).toEqual([SYNTHETIC_ENTITIES.holding.name]);
    expect(factByKey(read, 'div.made_available_on')?.value).toEqual({ type: 'date', date: '2026-05-15' });
    expect(factByKey(read, 'div.dividend')?.value).toEqual({
      type: 'amount',
      amount: 4_000_000,
      currency: 'EUR',
    });
    expect(factByKey(read, 'div.tax')?.value).toEqual({ type: 'amount', amount: 600_000, currency: 'EUR' });
  });

  it('marks IHZ income tax as privatePerson with zero facts and never stores the BSN', async () => {
    const read = await readAccountantFile({
      name: 'ihz-2025.xbrl',
      bytes: buildIhzXbrl(),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'income_tax_return',
      topic: 'income_tax',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
      fiscalYear: 2025,
      facts: [],
      pages: null,
    });
    expect(read.identifiers).toEqual({
      vatNumbers: [],
      rsins: [],
      kvks: [],
      names: [],
      privatePerson: true,
    });
    expect(read.problems).toContainEqual({ code: 'private_person', at: null });
    expect(JSON.stringify(read)).not.toContain(SYNTHETIC_ENTITIES.person.bsn);
  });

  it('takes a short first year’s figures at its last day, never its opening', async () => {
    const opening =
      '<jenv-bw2-i:Assets contextRef="ctx_prev_inst" unitRef="u_eur" decimals="0">195000</jenv-bw2-i:Assets>';
    const closing =
      '<jenv-bw2-i:Assets contextRef="ctx_cur_inst" unitRef="u_eur" decimals="0">250000</jenv-bw2-i:Assets>';
    // The first year runs from March, its opening stands at its first day, and the opening comes first in the file.
    const xml = buildKvkAnnualAccountsXbrl()
      .toString('utf8')
      .replaceAll('2025-01-01', '2025-03-01')
      .replace('<xbrli:instant>2024-12-31</xbrli:instant>', '<xbrli:instant>2025-03-01</xbrli:instant>')
      .replace(`${closing}\n  ${opening}`, `${opening}\n  ${closing}`);
    expect(xml.indexOf(opening)).toBeLessThan(xml.indexOf(closing));
    const read = await readAccountantFile({
      name: 'jaarrekening-2025.xbrl',
      bytes: Buffer.from(xml, 'utf8'),
      mediaType: 'application/xml',
    });
    expect(read.period).toEqual({ from: '2025-03-01', to: '2025-12-31' });
    expect(factByKey(read, 'annual.assets')?.value).toMatchObject({ amount: 25_000_000 });
    expect(factByKey(read, 'annual.prev.assets')).toBeUndefined();
  });

  it('reads KvK NT annual accounts (full and publicatiestukken) with current and annual.prev facts', async () => {
    const full = await readAccountantFile({
      name: 'jaarrekening-2025.xbrl',
      bytes: buildKvkAnnualAccountsXbrl(),
      mediaType: 'application/xml',
    });
    assertSchemaValid(full);
    expect(full).toMatchObject({
      kind: 'annual_accounts',
      topic: 'annual_accounts',
      role: 'main',
      readSource: 'xbrl',
      sure: true,
      period: { from: '2025-01-01', to: '2025-12-31' },
      fiscalYear: 2025,
    });
    expect(full.identifiers.kvks).toEqual([SYNTHETIC_ENTITIES.holding.kvk]);
    expect(full.identifiers.names).toEqual([SYNTHETIC_ENTITIES.holding.name]);
    expect(factByKey(full, 'annual.assets')?.value).toEqual({
      type: 'amount',
      amount: 25_000_000,
      currency: 'EUR',
    });
    expect(factByKey(full, 'annual.prev.assets')?.value).toEqual({
      type: 'amount',
      amount: 19_500_000,
      currency: 'EUR',
    });
    expect(factByKey(full, 'annual.equity')?.value).toEqual({
      type: 'amount',
      amount: 17_500_000,
      currency: 'EUR',
    });
    expect(factByKey(full, 'annual.prev.equity')?.value).toEqual({
      type: 'amount',
      amount: 13_000_000,
      currency: 'EUR',
    });
    expect(factByKey(full, 'annual.revenue')?.value).toEqual({
      type: 'amount',
      amount: 32_000_000,
      currency: 'EUR',
    });
    expect(factByKey(full, 'annual.prev.revenue')?.value).toEqual({
      type: 'amount',
      amount: 28_000_000,
      currency: 'EUR',
    });
    expect(factByKey(full, 'annual.adopted_on')?.value).toEqual({ type: 'date', date: '2026-04-20' });

    const pub = await readAccountantFile({
      name: 'publicatiestukken-2025.xbrl',
      bytes: buildKvkAnnualAccountsXbrl({ publicatiestukken: true }),
      mediaType: 'application/xml',
    });
    assertSchemaValid(pub);
    expect(pub.kind).toBe('annual_accounts_public');
    expect(factByKey(pub, 'annual.assets')?.value).toEqual({
      type: 'amount',
      amount: 25_000_000,
      currency: 'EUR',
    });
    expect(factByKey(pub, 'annual.revenue')).toBeUndefined();
  });

  it('reads NBA samenstellingsverklaring as accountant_report with role report', async () => {
    const read = await readAccountantFile({
      name: 'samenstellingsverklaring.xbrl',
      bytes: buildNbaCompilationReportXbrl(),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'accountant_report',
      topic: 'annual_accounts',
      role: 'report',
      readSource: 'xbrl',
      sure: true,
      period: { from: '2025-01-01', to: '2025-12-31' },
      fiscalYear: 2025,
    });
    expect(read.identifiers.kvks).toEqual([SYNTHETIC_ENTITIES.holding.kvk]);
  });

  it('refuses XBRL containing DOCTYPE / XXE as unsafe with no facts', async () => {
    const read = await readAccountantFile({
      name: 'xxe.xbrl',
      bytes: buildHostileXxeXbrl(),
      mediaType: 'application/xml',
    });
    assertSchemaValid(read);
    expect(read).toMatchObject({
      kind: 'vat_return',
      topic: 'vat',
      readSource: null,
      sure: false,
      facts: [],
      pages: null,
    });
    expect(read.problems).toContainEqual({ code: 'unsafe', at: 'doctype' });
  });
});
