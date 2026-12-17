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

  describe('a person’s income tax beside VAT and other filings', () => {
    const letterhead = 'J. de Vries h/o De Vries Advies\nBtw-nummer NL123456782B01\nKvK 12345678';
    const company = 'Voorbeeld Holding B.V.\nBtw-nummer NL123456782B01';
    const vatForm =
      'Rubriek 1a Leveringen/diensten belast met hoog tarief 10.000 2.100\nRubriek 5b Voorbelasting 300';
    const fullVatForm = [
      'Rubriek 1a Leveringen/diensten belast met hoog tarief 10.000 2.100',
      'Rubriek 1b Leveringen/diensten belast met laag tarief 0 0',
      'Rubriek 2a Leveringen/diensten waarbij de heffing van omzetbelasting naar u is verlegd 0 0',
      'Rubriek 3b Leveringen naar of diensten in landen binnen de EU 0',
      'Rubriek 4b Leveringen/diensten uit landen binnen de EU 0 0',
      'Rubriek 5a Verschuldigde omzetbelasting 2.100',
      'Rubriek 5b Voorbelasting 300',
      'Totaal te betalen 1.800',
    ].join('\n');

    it.each([
      // A VAT number's label never outweighs a person's income tax.
      {
        text: `Akkoordverklaring aangifte inkomstenbelasting 2025\n${letterhead}\nIk ga akkoord met indienen.`,
        kind: 'client_approval',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: `Voorlopige aanslag inkomstenbelasting 2026\n${letterhead}`,
        kind: 'tax_assessment',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: `Ontvangstbevestiging aangifte IB 2025\n${letterhead}`,
        kind: 'submission_receipt',
        topic: 'income_tax',
        personal: true,
      },
      // A correction of the person's income tax, though "correctie" and "btw" both stand in it…
      {
        text: `Correctie inkomstenbelasting 2024\n${letterhead}\nPremie volksverzekeringen`,
        kind: 'income_tax_return',
        topic: 'income_tax',
        personal: true,
      },
      // …also when no return's own words claim it.
      {
        text: `Correctie inkomstenbelasting 2024\n${letterhead}`,
        kind: 'income_tax_return',
        topic: 'income_tax',
        personal: true,
      },
      // The short forms of income tax, with no VAT anywhere.
      {
        text: 'Ontvangstbevestiging aangifte IB 2025\nVerzonden via Digipoort',
        kind: 'submission_receipt',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: 'Voorlopige aanslag IB 2025\nBelastingdienst',
        kind: 'tax_assessment',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: 'Aanslag IB 2024\nTe betalen: € 1.250',
        kind: 'tax_assessment',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: 'Akkoordverklaring aangifte IB 2025',
        kind: 'client_approval',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: 'Aangifte IB 2025\nBox 1 inkomen: € 65.000',
        kind: 'income_tax_return',
        topic: 'income_tax',
        personal: true,
      },
      // A company's corporate and dividend tax stay theirs, whatever the VAT label and words of income tax.
      {
        text: `Akkoordverklaring aangifte vennootschapsbelasting 2025\n${company}\nDe uitkering is bij de aandeelhouder belast in box 2 inkomstenbelasting.`,
        kind: 'client_approval',
        topic: 'corporate_tax',
        personal: false,
      },
      {
        text: `Aangifte vennootschapsbelasting 2025 (correctie)\n${company}\nBelastbare winst 120.000\nGeen gevolgen voor de inkomstenbelasting van de aandeelhouder.`,
        kind: 'corporate_tax_return',
        topic: 'corporate_tax',
        personal: false,
      },
      {
        text: `Aangifte vennootschapsbelasting 2025 (correctie)\n${company}\nBelastbare winst 120.000`,
        kind: 'corporate_tax_return',
        topic: 'corporate_tax',
        personal: false,
      },
      {
        text: `Ontvangstbevestiging aangifte dividendbelasting mei 2026\n${company}\nDe aandeelhouder verrekent de ingehouden dividendbelasting met de aanslag inkomstenbelasting.`,
        kind: 'submission_receipt',
        topic: 'dividend_tax',
        personal: false,
      },
      {
        text: 'Corporate income tax return 2025\nVAT number / btw NL123456782B01\nTaxable profit',
        kind: 'corporate_tax_return',
        topic: 'corporate_tax',
        personal: false,
      },
      {
        text: 'Approval statement\nApproved for filing: corporate income tax return 2025\nBTW NL123456782B01',
        kind: 'client_approval',
        topic: 'corporate_tax',
        personal: false,
      },
      // A VAT number's label doesn't make another filing's paper a VAT one, but names VAT when nothing else is named.
      {
        text: `Akkoordverklaring jaarrekening 2025\n${company}`,
        kind: 'client_approval',
        topic: 'annual_accounts',
        personal: false,
      },
      {
        text: `Ontvangstbevestiging aangifte dividendbelasting april 2026\n${company}`,
        kind: 'submission_receipt',
        topic: 'dividend_tax',
        personal: false,
      },
      {
        text: `Akkoordverklaring aangifte vennootschapsbelasting 2025\n${company}`,
        kind: 'client_approval',
        topic: 'corporate_tax',
        personal: false,
      },
      {
        text: `Akkoordverklaring btw 3e kwartaal 2026\n${company}`,
        kind: 'client_approval',
        topic: 'vat',
        personal: false,
      },
      {
        text: `Correctie btw over het 3e kwartaal 2026\n${company}`,
        kind: 'vat_correction',
        topic: 'vat',
        personal: false,
      },
      // A real VAT return stays one: the owner's name on an eenmanszaak's return doesn't make it theirs…
      {
        text: `Aangifte omzetbelasting 1e kwartaal 2026\n${letterhead}\n${vatForm}`,
        kind: 'vat_return',
        topic: 'vat',
        personal: false,
      },
      {
        text: `Akkoordverklaring aangifte omzetbelasting Q1 2026\n${letterhead}`,
        kind: 'client_approval',
        topic: 'vat',
        personal: false,
      },
      // …nor a passing word of income tax, a letterhead naming the income tax returns the firm makes, or an income tax
      // return named beside its form…
      {
        text: `Aangifte omzetbelasting 1e kwartaal 2026\n${vatForm}\nGeen gevolgen voor de inkomstenbelasting`,
        kind: 'vat_return',
        topic: 'vat',
        personal: false,
      },
      {
        text: `De Vries Advies · administratie, aangifte inkomstenbelasting en advies\nBtw-nummer NL123456782B01\nAangifte omzetbelasting 1e kwartaal 2026\n${fullVatForm}`,
        kind: 'vat_return',
        topic: 'vat',
        personal: false,
      },
      {
        text: `Aangifte omzetbelasting 1e kwartaal 2026\n${vatForm}\nAangifte inkomstenbelasting 2025`,
        kind: 'vat_return',
        topic: 'vat',
        personal: false,
      },
      {
        text: 'Btw-aangifte Q1 2026 ingediend\nDe aangifte is op 28 april 2026 verstuurd.\nUw voorlopige inkomstenbelasting volgt later dit jaar.',
        kind: 'vat_return',
        topic: 'vat',
        personal: false,
      },
      // …but what only income tax has goes with income tax, even beside a VAT return's form.
      {
        text: `Aangifte omzetbelasting 1e kwartaal 2026\n${vatForm}\nAangifte inkomstenbelasting 2025\nBox 1: inkomen uit werk en woning 48.000`,
        kind: 'income_tax_return',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: `Aangifte omzetbelasting 1e kwartaal 2026\n${vatForm}\nAangifte inkomstenbelasting 2025\nBSN: zie de bijlage`,
        kind: 'income_tax_return',
        topic: 'income_tax',
        personal: true,
      },
      // A letter or an approval about both returns goes with income tax: nothing of it stays with the business.
      {
        text: `Geachte heer De Vries,\nBijgaand de aangifte omzetbelasting 4e kwartaal 2025 en de aangifte inkomstenbelasting 2025.\n${letterhead}`,
        kind: 'income_tax_return',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: `Akkoordverklaring\nIk geef akkoord voor de aangifte omzetbelasting Q4 2025 en de aangifte inkomstenbelasting 2025\n${letterhead}`,
        kind: 'client_approval',
        topic: 'income_tax',
        personal: true,
      },
      {
        text: `Akkoordverklaring\nIk geef akkoord voor de btw-aangifte Q4 2025 en de inkomstenbelasting 2025\n${letterhead}`,
        kind: 'client_approval',
        topic: 'income_tax',
        personal: true,
      },
      // An income tax letter that names a VAT return further on is the person's own.
      {
        text: `Aangifte inkomstenbelasting 2025\n${letterhead}\n${'Toelichting bij uw aangifte. '.repeat(50)}\nDe aangifte omzetbelasting volgt apart.`,
        kind: 'income_tax_return',
        topic: 'income_tax',
        personal: true,
      },
    ] as const)('$kind about $topic: %#', ({ text, kind, topic, personal }) => {
      const read = classifyAccountantText([text], 'stuk.pdf');
      expect({ kind: read.kind, topic: read.topic, personal: accountantIsPersonal(read) }).toEqual({
        kind,
        topic,
        personal,
      });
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

describe('a paper no rule names', () => {
  it('is a person’s income tax when it speaks of it', () => {
    expect(
      classifyAccountantText(['Correctie inkomstenbelasting 2024\nGeachte heer,'], 'brief.pdf').topic,
    ).toBe('income_tax');
    expect(classifyAccountantText(['Geachte heer, hierbij de stukken.'], 'brief.pdf').topic).toBe('other');
  });
});
