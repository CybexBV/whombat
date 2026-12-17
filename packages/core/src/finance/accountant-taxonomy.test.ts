import { describe, expect, it } from 'vitest';
import {
  accountantEntrypoint,
  accountantEntrypointIsPrivate,
  accountantEntrypointKind,
  accountantIdentifierScheme,
  digipoortStatus,
  isDutchVatNumber,
  passesElevenCheck,
} from './accountant-taxonomy';

describe('accountantEntrypoint', () => {
  it('reads the tax office stream and year of any taxonomy release', () => {
    expect(
      accountantEntrypoint(
        'http://www.nltaxonomie.nl/nt21/bd/20261209/entrypoints/bd-rpt-ob-aangifte-2027.xsd',
      ),
    ).toEqual({ domain: 'bd', stream: 'ob-aangifte', year: 2027, nt: 21 });
    expect(
      accountantEntrypoint('http://nltaxonomie.nl/nt20/bd/20251210.a/entrypoints/bd-rpt-ob-suppletie-2026'),
    ).toMatchObject({ stream: 'ob-suppletie', year: 2026, nt: 20 });
    expect(
      accountantEntrypoint('http://www.nltaxonomie.nl/nt18/bd/20240515/entrypoints/bd-rpt-div-aangifte.xsd'),
    ).toMatchObject({ stream: 'div-aangifte', year: null });
  });

  it('keeps the trade register variant and finds its year in the middle', () => {
    const e = accountantEntrypoint(
      'http://www.nltaxonomie.nl/nt21/kvk/20261209/entrypoints/kvk-rpt-jaarverantwoording-2026-nlgaap-micro-publicatiestukken.xsd',
    );
    expect(e).toMatchObject({
      domain: 'kvk',
      stream: 'jaarverantwoording-nlgaap-micro-publicatiestukken',
      year: 2026,
    });
    expect(e && accountantEntrypointKind(e)).toEqual({
      kind: 'annual_accounts_public',
      topic: 'annual_accounts',
    });
    expect(
      accountantEntrypoint('https://www.nltaxonomie.nl/kvk/2026-12-31/kvk-annual-report-nlgaap-ext.xsd'),
    ).toMatchObject({ domain: 'kvk', stream: 'annual-report-nlgaap-ext' });
  });

  it('knows each filing it compares and leaves others out', () => {
    const kind = (href: string) => {
      const e = accountantEntrypoint(href);
      return e ? accountantEntrypointKind(e)?.kind : undefined;
    };
    const bd = 'http://www.nltaxonomie.nl/nt21/bd/20261209/entrypoints/bd-rpt-';
    expect(kind(`${bd}ob-aangifte-2027.xsd`)).toBe('vat_return');
    expect(kind(`${bd}icp-opgaaf-2027.xsd`)).toBe('icp_return');
    expect(kind(`${bd}vpb-aangifte-2026.xsd`)).toBe('corporate_tax_return');
    expect(kind(`${bd}vpb-sba-2026.xsd`)).toBe('corporate_tax_other');
    expect(kind(`${bd}ihz-aangifte-2026.xsd`)).toBe('income_tax_return');
    expect(kind(`${bd}lh-aangifte-2027.xsd`)).toBeUndefined();
    expect(kind('http://www.nltaxonomie.nl/nba/2.1/entrypoints/nba-rpt-samenstellingsverklaring.xsd')).toBe(
      'accountant_report',
    );
    expect(accountantEntrypoint('https://example.com/bd-rpt-ob-aangifte-2027.xsd')).toBeNull();
  });

  it('marks a person’s own income tax as private', () => {
    const e = accountantEntrypoint(
      'http://www.nltaxonomie.nl/nt21/bd/20261209/entrypoints/bd-rpt-ihz-aangifte-2026',
    );
    expect(e && accountantEntrypointIsPrivate(e)).toBe(true);
  });
});

describe('identifiers', () => {
  it('reads the schemes with or without a protocol', () => {
    expect(accountantIdentifierScheme('www.belastingdienst.nl/omzetbelastingnummer')).toBe('vat');
    expect(accountantIdentifierScheme('http://www.belastingdienst.nl/identificatie')).toBe('tax_number');
    expect(accountantIdentifierScheme('http://www.kvk.nl/kvk-id')).toBe('kvk');
    expect(accountantIdentifierScheme('urn:other')).toBeNull();
  });

  it('checks Dutch VAT numbers and the eleven check', () => {
    expect(isDutchVatNumber('NL123456782B01')).toBe(true);
    expect(isDutchVatNumber('NL123456782B00')).toBe(false);
    expect(passesElevenCheck('123456782')).toBe(true);
    expect(passesElevenCheck('123456789')).toBe(false);
  });
});

describe('digipoortStatus', () => {
  it('tells accepted, refused and on its way apart', () => {
    expect(digipoortStatus('500')).toBe('accepted');
    expect(digipoortStatus('510')).toBe('refused');
    expect(digipoortStatus('321')).toBe('refused');
    expect(digipoortStatus('400')).toBe('on_its_way');
    expect(digipoortStatus('abc')).toBeNull();
  });
});
