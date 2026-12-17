import { describe, expect, it } from 'vitest';
import { accountantIsPersonal } from './accountant-groups';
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

  it('reads a person’s income tax paper with a VAT number on it as income tax, a person’s own', () => {
    const letterhead = 'J. de Vries h/o De Vries Advies\nBtw-nummer NL123456782B01\nKvK 12345678';
    const own = (pages: string[], name: string) => {
      const read = classifyAccountantText(pages, name);
      return { kind: read.kind, topic: read.topic, personal: accountantIsPersonal(read) };
    };

    expect(
      own(
        [`Akkoordverklaring aangifte inkomstenbelasting 2025\n${letterhead}\nIk ga akkoord met indienen.`],
        'akkoord.pdf',
      ),
    ).toEqual({ kind: 'client_approval', topic: 'income_tax', personal: true });
    expect(own([`Voorlopige aanslag inkomstenbelasting 2026\n${letterhead}`], 'aanslag.pdf')).toEqual({
      kind: 'tax_assessment',
      topic: 'income_tax',
      personal: true,
    });
    expect(own([`Ontvangstbevestiging aangifte IB 2025\n${letterhead}`], 'ontvangst.pdf')).toEqual({
      kind: 'submission_receipt',
      topic: 'income_tax',
      personal: true,
    });
    // A correction of the person's income tax, not of VAT, though "correctie" and "btw" both stand in it.
    expect(
      own([`Correctie inkomstenbelasting 2024\n${letterhead}\nPremie volksverzekeringen`], 'correctie.pdf'),
    ).toEqual({ kind: 'income_tax_return', topic: 'income_tax', personal: true });
  });

  it('keeps a VAT return a VAT return, and puts a paper about both with income tax', () => {
    const letterhead = 'J. de Vries h/o De Vries Advies\nBtw-nummer NL123456782B01';
    const vatForm =
      'Rubriek 1a Leveringen/diensten belast met hoog tarief 10.000 2.100\nRubriek 5b Voorbelasting 300';

    // The owner's name on an eenmanszaak's VAT return doesn't make it theirs.
    const vatReturn = classifyAccountantText(
      [`Aangifte omzetbelasting 1e kwartaal 2026\n${letterhead}\n${vatForm}`],
      'ob.pdf',
    );
    expect(vatReturn).toMatchObject({ kind: 'vat_return', topic: 'vat' });
    expect(accountantIsPersonal(vatReturn)).toBe(false);
    // Its form decides over a passing word of income tax…
    expect(
      classifyAccountantText(
        [`Aangifte omzetbelasting 1e kwartaal 2026\n${vatForm}\nGeen gevolgen voor de inkomstenbelasting`],
        'ob.pdf',
      ),
    ).toMatchObject({ kind: 'vat_return', topic: 'vat' });
    // …but not over an income tax return named beside it.
    expect(
      classifyAccountantText(
        [`Aangifte omzetbelasting 1e kwartaal 2026\n${vatForm}\nAangifte inkomstenbelasting 2025`],
        'ob.pdf',
      ),
    ).toMatchObject({ kind: 'income_tax_return', topic: 'income_tax' });
    // A VAT approval that carries only the VAT number stays VAT.
    expect(
      classifyAccountantText(
        [`Akkoordverklaring aangifte omzetbelasting Q1 2026\n${letterhead}`],
        'akkoord.pdf',
      ),
    ).toMatchObject({ kind: 'client_approval', topic: 'vat' });

    // A letter (or an approval) about both returns goes with income tax: nothing of it stays with the business.
    const both = classifyAccountantText(
      [
        `Geachte heer De Vries,\nBijgaand de aangifte omzetbelasting 4e kwartaal 2025 en de aangifte inkomstenbelasting 2025.\n${letterhead}`,
      ],
      'brief.pdf',
    );
    expect(both).toMatchObject({ kind: 'income_tax_return', topic: 'income_tax' });
    expect(accountantIsPersonal(both)).toBe(true);
    expect(
      classifyAccountantText(
        [
          `Akkoordverklaring\nIk geef akkoord voor de aangifte omzetbelasting Q4 2025 en de aangifte inkomstenbelasting 2025\n${letterhead}`,
        ],
        'akkoord.pdf',
      ),
    ).toMatchObject({ kind: 'client_approval', topic: 'income_tax' });

    // A company's corporate income tax is no person's.
    const corporate = classifyAccountantText(
      ['Corporate income tax return 2025\nVAT number / btw NL123456782B01\nTaxable profit'],
      'cit.pdf',
    );
    expect(corporate).toMatchObject({ kind: 'corporate_tax_return', topic: 'corporate_tax' });
    expect(
      classifyAccountantText(
        ['Approval statement\nApproved for filing: corporate income tax return 2025\nBTW NL123456782B01'],
        'approval.pdf',
      ).topic,
    ).not.toBe('income_tax');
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
