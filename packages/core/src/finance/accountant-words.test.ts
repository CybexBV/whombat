import { describe, expect, it } from 'vitest';
import {
  classifyAccountantText,
  extractAccountantIdentifiersFromText,
  guessAccountantPeriod,
} from './accountant-words';

describe('classifyAccountantText', () => {
  it('sorts Dutch and English returns and annual accounts as copies', () => {
    expect(
      classifyAccountantText(['Aangifte omzetbelasting\nTijdvak 01-07-2026 t/m 30-09-2026'], 'ob.pdf'),
    ).toEqual({
      kind: 'vat_return',
      topic: 'vat',
      role: 'copy',
      sure: false,
      period: { from: '2026-07-01', to: '2026-09-30' },
      fiscalYear: 2026,
    });

    expect(
      classifyAccountantText(['Suppletie omzetbelasting over 2025\nCorrectie btw'], 'suppletie.pdf'),
    ).toMatchObject({
      kind: 'vat_correction',
      topic: 'vat',
      role: 'copy',
      sure: false,
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(['Opgaaf ICP\n3e kwartaal 2026\nLeveringen binnen EU'], 'icp.pdf'),
    ).toMatchObject({
      kind: 'icp_return',
      topic: 'icp',
      role: 'copy',
      sure: false,
      period: { from: '2026-07-01', to: '2026-09-30' },
      fiscalYear: 2026,
    });

    expect(
      classifyAccountantText(['Aangifte vennootschapsbelasting 2025\nBelastbare winst'], 'vpb.pdf'),
    ).toMatchObject({
      kind: 'corporate_tax_return',
      topic: 'corporate_tax',
      role: 'copy',
      sure: false,
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(['Aangifte dividendbelasting\nDatum beschikbaarstelling'], 'div.pdf'),
    ).toMatchObject({
      kind: 'dividend_tax_return',
      topic: 'dividend_tax',
      role: 'copy',
      sure: false,
    });

    expect(
      classifyAccountantText(['Aangifte inkomstenbelasting 2025\nBox 1 inkomen'], 'ib.pdf'),
    ).toMatchObject({
      kind: 'income_tax_return',
      topic: 'income_tax',
      role: 'copy',
      sure: false,
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(
        ['Jaarrekening 2025\nBalans per 31 december 2025\nWinst- en verliesrekening'],
        'jr.pdf',
      ),
    ).toMatchObject({
      kind: 'annual_accounts',
      topic: 'annual_accounts',
      role: 'copy',
      sure: false,
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(['Publicatiestukken boekjaar 2025\nDeponering KvK'], 'pub.pdf'),
    ).toMatchObject({
      kind: 'annual_accounts_public',
      topic: 'annual_accounts',
      role: 'copy',
      sure: false,
      fiscalYear: 2025,
    });
  });

  it('distinguishes a standalone accountant report from full annual accounts that include one', () => {
    expect(
      classifyAccountantText(
        ['Samenstellingsverklaring van de accountant\nBij de jaarrekening 2025'],
        'verklaring.pdf',
      ),
    ).toMatchObject({
      kind: 'accountant_report',
      topic: 'annual_accounts',
      role: 'report',
      sure: false,
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(
        [
          'Jaarrekening 2025',
          'Samenstellingsverklaring van de accountant',
          'Balans per 31 december 2025\nWinst- en verliesrekening',
        ],
        'jaarrekening.pdf',
      ),
    ).toMatchObject({
      kind: 'annual_accounts',
      topic: 'annual_accounts',
      role: 'copy',
    });
  });

  it('keeps meta-documents ahead of the return name they mention', () => {
    expect(
      classifyAccountantText(
        ['Audit trail / Logboek\nAangifte omzetbelasting Q3 2026\nAkkoord gegeven\nVerzonden via Digipoort'],
        'log.html',
      ),
    ).toMatchObject({
      kind: 'audit_log',
      topic: 'vat',
      role: 'audit_log',
      period: { from: '2026-07-01', to: '2026-09-30' },
    });

    expect(
      classifyAccountantText(
        ['Akkoordverklaring\nHierbij geef ik fiat voor verzending van de aangifte omzetbelasting Q2 2026'],
        'akkoord.html',
      ),
    ).toMatchObject({
      kind: 'client_approval',
      topic: 'vat',
      role: 'approval',
      period: { from: '2026-04-01', to: '2026-06-30' },
    });

    expect(
      classifyAccountantText(
        ['Ontvangstbevestiging Digipoort\nAangifte vennootschapsbelasting 2025 ontvangen'],
        'receipt.pdf',
      ),
    ).toMatchObject({
      kind: 'submission_receipt',
      topic: 'corporate_tax',
      role: 'evidence',
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(
        [
          'Notulen van de algemene vergadering\nDe vergadering gaat akkoord met de vaststelling jaarrekening 2025',
        ],
        'notulen.pdf',
      ),
    ).toMatchObject({
      kind: 'minutes',
      topic: 'minutes',
      role: 'main',
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(['Voorlopige aanslag vennootschapsbelasting 2026\nBelastingdienst'], 'va.pdf'),
    ).toMatchObject({
      kind: 'tax_assessment',
      topic: 'corporate_tax',
      role: 'evidence',
      fiscalYear: 2026,
    });

    expect(
      classifyAccountantText(
        ['Verzoek wijziging voorlopige aanslag vennootschapsbelasting 2026'],
        'wijziging.pdf',
      ),
    ).toMatchObject({
      kind: 'corporate_tax_other',
      topic: 'corporate_tax',
      role: 'copy',
      fiscalYear: 2026,
    });
  });

  it('recognises English wordings too', () => {
    expect(
      classifyAccountantText(['VAT return\nPeriod: 2026-01-01 to 2026-03-31'], 'vat.html'),
    ).toMatchObject({
      kind: 'vat_return',
      topic: 'vat',
      role: 'copy',
      period: { from: '2026-01-01', to: '2026-03-31' },
    });

    expect(
      classifyAccountantText(['Client approval\nApproved for filing annual accounts 2025'], 'approval.html'),
    ).toMatchObject({
      kind: 'client_approval',
      topic: 'annual_accounts',
      role: 'approval',
      fiscalYear: 2025,
    });

    expect(
      classifyAccountantText(['Minutes of the annual general meeting\nFinancial year 2025'], 'minutes.pdf'),
    ).toMatchObject({
      kind: 'minutes',
      topic: 'minutes',
      role: 'main',
      fiscalYear: 2025,
    });
  });

  it('never trusts the file name on its own when the file has no text', () => {
    expect(classifyAccountantText(['', '   '], 'aangifte-omzetbelasting-2026-Q3.pdf')).toEqual({
      kind: 'other',
      topic: 'other',
      role: 'attachment',
      sure: false,
      period: null,
      fiscalYear: null,
    });
  });
});

describe('guessAccountantPeriod', () => {
  it('reads Dutch and ISO date ranges, quarters, months and years', () => {
    expect(guessAccountantPeriod('Periode 1 januari 2026 t/m 31 maart 2026')).toEqual({
      period: { from: '2026-01-01', to: '2026-03-31' },
      fiscalYear: 2026,
    });
    expect(guessAccountantPeriod('Tijdvak: maart 2026')).toEqual({
      period: { from: '2026-03-01', to: '2026-03-31' },
      fiscalYear: 2026,
    });
    expect(guessAccountantPeriod('2026-Q4')).toEqual({
      period: { from: '2026-10-01', to: '2026-12-31' },
      fiscalYear: 2026,
    });
    expect(guessAccountantPeriod('Boekjaar 2025')).toEqual({
      period: null,
      fiscalYear: 2025,
    });
    expect(guessAccountantPeriod('Akkoord gegeven', 'akkoord-2026-02.html')).toEqual({
      period: { from: '2026-02-01', to: '2026-02-28' },
      fiscalYear: 2026,
    });
  });
});

describe('extractAccountantIdentifiersFromText', () => {
  it('reads NL VAT numbers, labeled KvK numbers and 11-checked RSINs', () => {
    const ids = extractAccountantIdentifiersFromText([
      'Voorbeeld Holding B.V.\nBtw-nummer: NL 1234.567.82 B01\nKvK-nummer: 12345678\nRSIN: 123.456.782',
      'Kamer van Koophandel: 23456789\nFiscaal nummer: 234567892\nNiet geldig RSIN: 123456789\nWillekeurig getal: 87654321',
    ]);
    expect(ids).toEqual({
      vatNumbers: ['NL123456782B01'],
      rsins: ['123456782', '234567892'],
      kvks: ['12345678', '23456789'],
      names: [],
      privatePerson: false,
    });
  });

  it('marks BSN as privatePerson and never stores the number anywhere', () => {
    const ids = extractAccountantIdentifiersFromText([
      'Aangifte inkomstenbelasting 2025\nBSN: 111222333\nBurgerservicenummer / fiscaal nummer: 111222333',
    ]);
    expect(ids.privatePerson).toBe(true);
    expect(ids.rsins).toEqual([]);
    expect(JSON.stringify(ids)).not.toContain('111222333');
  });

  it.each([
    'Voorlopige aanslag 2026\nBurgerservicenummer / fiscaal nummer: 111222333',
    'Aanslag\nBSN/fiscaal nummer 111222333',
    'Aanslag\nBurgerservicenummer\n111222333',
    'Uw burgerservicenummer staat op de achterkant.',
  ])('marks a page with a BSN as a person’s own, however it is laid out: %#', (page) => {
    const ids = extractAccountantIdentifiersFromText([page]);
    expect(ids.privatePerson).toBe(true);
    expect(ids.rsins).toEqual([]);
    expect(JSON.stringify(ids)).not.toContain('111222333');
  });
});
