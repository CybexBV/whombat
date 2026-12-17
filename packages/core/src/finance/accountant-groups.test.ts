import { describe, expect, it } from 'vitest';
import type { AccountantIdentifiers } from '../domain/finance-accountant';
import {
  type AccountantBusiness,
  accountantBusinessOf,
  accountantDescribedTopic,
  accountantFiscalYear,
  accountantFolderBusiness,
  accountantGroupedProblems,
  accountantGroupKey,
  accountantIsPersonal,
  accountantNewestFirst,
  accountantPlacement,
  accountantStampKey,
  accountantVatPeriodKey,
  accountantVersions,
} from './accountant-groups';
import { classifyAccountantText } from './accountant-words';

const ids = (over: Partial<AccountantIdentifiers> = {}): AccountantIdentifiers => ({
  vatNumbers: [],
  rsins: [],
  kvks: [],
  names: [],
  privatePerson: false,
  ...over,
});

// Made-up numbers that pass the eleven check: RSIN 111222333 and 123456782.
const holding: AccountantBusiness = {
  id: 'fad_holding',
  vatIds: ['NL111222333B01'],
  kvk: '12345678',
  names: ['Voorbeeld Holding B.V.'],
};
const studio: AccountantBusiness = {
  id: 'fad_studio',
  vatIds: ['NL 1234.56782 B01'],
  kvk: '87654321',
  names: ['Studio Voorbeeld'],
};
const both = [holding, studio];

describe('accountantVatPeriodKey', () => {
  const quarterly = () => 'quarter' as const;
  it('is the business’s own period only when the dates are one of its periods', () => {
    expect(accountantVatPeriodKey({ from: '2026-07-01', to: '2026-09-30' }, quarterly)).toBe('2026-Q3');
    expect(accountantVatPeriodKey({ from: '2026-07-01', to: '2026-07-31' }, quarterly)).toBeNull();
    expect(accountantVatPeriodKey({ from: '2026-07-01', to: '2026-07-31' }, () => 'month')).toBe('2026-07');
    expect(accountantVatPeriodKey({ from: '2026-01-01', to: '2026-12-31' }, () => 'year')).toBe('2026');
  });

  it('refuses a period across a change of cadence', () => {
    const changed = (day: string) => (day < '2026-08-01' ? 'quarter' : 'month');
    expect(accountantVatPeriodKey({ from: '2026-07-01', to: '2026-09-30' }, changed)).toBeNull();
  });
});

describe('accountantFiscalYear', () => {
  it('takes the business’s fiscal year its period starts in over the calendar year a reader names', () => {
    const february = { from: '2026-02-01', to: '2026-02-28' };
    expect(accountantFiscalYear({ fiscalYear: 2026, period: february }, 4)).toBe(2025);
    expect(accountantFiscalYear({ fiscalYear: 2026, period: february }, 1)).toBe(2026);
    expect(accountantFiscalYear({ fiscalYear: 2024, period: null }, 4)).toBe(2024);
  });
});

describe('accountantGroupKey', () => {
  it('gives a correction over several periods a filing of its own, and a return none', () => {
    const year = { from: '2025-01-01', to: '2025-12-31' };
    const facts = { topic: 'vat' as const, period: year, periodKey: null, fiscalYear: 2025 };
    expect(accountantGroupKey({ ...facts, kind: 'vat_correction' })).toBe('vat:2025-01-01..2025-12-31');
    expect(accountantGroupKey({ ...facts, kind: 'vat_return' })).toBeNull();
  });

  it('names a filing by its topic and period or year', () => {
    const vat = { topic: 'vat' as const, period: null, periodKey: '2026-Q3', fiscalYear: 2026 };
    expect(accountantGroupKey(vat)).toBe('vat:2026-Q3');
    expect(accountantGroupKey({ ...vat, periodKey: null })).toBeNull();
    expect(
      accountantGroupKey({ topic: 'annual_accounts', period: null, periodKey: null, fiscalYear: 2025 }),
    ).toBe('annual_accounts:2025');
    expect(
      accountantGroupKey({
        topic: 'dividend_tax',
        period: { from: '2026-05-01', to: '2026-05-01' },
        periodKey: null,
        fiscalYear: 2026,
      }),
    ).toBe('dividend_tax:2026-05-01');
    expect(
      accountantGroupKey({ topic: 'other', period: null, periodKey: null, fiscalYear: null }),
    ).toBeNull();
  });
});

describe('which business', () => {
  it('names a business by its VAT number, its RSIN or its trade-register number', () => {
    expect(accountantBusinessOf(ids({ vatNumbers: ['NL123456782B01'] }), both)).toEqual({
      administrationId: 'fad_studio',
      by: 'vat',
    });
    expect(accountantBusinessOf(ids({ rsins: ['111222333'] }), both)).toEqual({
      administrationId: 'fad_holding',
      by: 'rsin',
    });
    expect(accountantBusinessOf(ids({ kvks: ['87654321'] }), both)?.by).toBe('kvk');
  });

  it('takes a name only when no number names anything, and never two businesses', () => {
    expect(accountantBusinessOf(ids({ names: ['STUDIO voorbeeld'] }), both)?.administrationId).toBe(
      'fad_studio',
    );
    expect(accountantBusinessOf(ids({ names: ['Someone Else'] }), both)).toBeNull();
    expect(
      accountantBusinessOf(ids({ vatNumbers: ['NL111222333B01'], kvks: ['87654321'] }), both),
    ).toBeNull();
  });

  it('places a file in the chosen business unless its numbers say otherwise', () => {
    expect(accountantPlacement(ids(), 'fad_holding', both)).toEqual({
      administrationId: 'fad_holding',
      problem: null,
    });
    expect(accountantPlacement(ids({ kvks: ['12345678'] }), 'fad_holding', both).administrationId).toBe(
      'fad_holding',
    );
    // Another business's numbers: held for the owner, never compared in either.
    expect(accountantPlacement(ids({ vatNumbers: ['NL123456782B01'] }), 'fad_holding', both)).toEqual({
      administrationId: null,
      problem: 'other_business',
    });
    // Numbers of nobody on the box that contradict the chosen business: held too.
    expect(accountantPlacement(ids({ kvks: ['11111111'] }), 'fad_holding', both)).toEqual({
      administrationId: null,
      problem: 'unknown_business',
    });
    expect(accountantPlacement(ids({ rsins: ['111222333'] }), null, both).administrationId).toBe(
      'fad_holding',
    );
    expect(accountantPlacement(ids(), null, both).problem).toBe('unknown_business');
  });

  it('holds a file that names the chosen business and another, or contradicts the chosen one', () => {
    const held = { administrationId: null, problem: 'other_business' };
    // The chosen business's trade-register number beside another business's VAT number.
    expect(
      accountantPlacement(ids({ kvks: ['12345678'], vatNumbers: ['NL123456782B01'] }), 'fad_holding', both),
    ).toEqual(held);
    // A fiscal unity's VAT number both share names neither alone; the other's own number decides.
    const unity = 'NL999888777B01';
    const a = { ...holding, vatIds: [...holding.vatIds, unity] };
    const b = { ...studio, vatIds: [...studio.vatIds, unity] };
    expect(accountantPlacement(ids({ vatNumbers: [unity] }), 'fad_holding', [a, b])).toEqual({
      administrationId: 'fad_holding',
      problem: null,
    });
    expect(
      accountantPlacement(ids({ vatNumbers: [unity], kvks: ['87654321'] }), 'fad_holding', [a, b]),
    ).toEqual(held);
    // Named by its trade-register number, with a VAT number that is nobody's on the box.
    expect(
      accountantPlacement(ids({ kvks: ['12345678'], vatNumbers: ['NL555666777B01'] }), 'fad_holding', both),
    ).toEqual({ administrationId: null, problem: 'unknown_business' });
  });

  it('takes a file its VAT number or RSIN names with the accounting firm’s trade-register number on it', () => {
    const letterhead = ids({ vatNumbers: ['NL111222333B01'], kvks: ['99999999'] });
    expect(accountantPlacement(letterhead, 'fad_holding', both)).toEqual({
      administrationId: 'fad_holding',
      problem: null,
    });
    expect(
      accountantPlacement(ids({ rsins: ['111222333'], kvks: ['99999999'] }), 'fad_holding', both),
    ).toEqual({ administrationId: 'fad_holding', problem: null });
    // Another business's trade-register number still holds it.
    expect(
      accountantPlacement(ids({ vatNumbers: ['NL111222333B01'], kvks: ['87654321'] }), 'fad_holding', both),
    ).toEqual({ administrationId: null, problem: 'other_business' });
    // A fiscal unity's shared VAT number says nothing of whose it is: another trade-register number holds it, also
    // when the box doesn't know that number as the other business's.
    const unity = 'NL999888777B01';
    const a = { ...holding, vatIds: [...holding.vatIds, unity] };
    const b = { ...studio, kvk: null, vatIds: [...studio.vatIds, unity] };
    expect(
      accountantPlacement(ids({ vatNumbers: [unity], kvks: ['87654321'] }), 'fad_holding', [a, b]),
    ).toEqual({ administrationId: null, problem: 'unknown_business' });
    expect(
      accountantPlacement(ids({ vatNumbers: [unity, 'NL111222333B01'], kvks: ['99999999'] }), 'fad_holding', [
        a,
        b,
      ]),
    ).toEqual({ administrationId: 'fad_holding', problem: null });
  });

  it('suggests a folder’s business by what most of its files name, and none on a tie', () => {
    const named = [ids({ kvks: ['12345678'] }), ids({ vatNumbers: ['NL111222333B01'] }), ids()];
    expect(accountantFolderBusiness(named, both)).toEqual({ administrationId: 'fad_holding', by: 'vat' });
    expect(
      accountantFolderBusiness([ids({ kvks: ['12345678'] }), ids({ kvks: ['87654321'] })], both),
    ).toBeNull();
    expect(accountantFolderBusiness([ids({ names: ['Studio Voorbeeld'] })], both)?.by).toBe('name');
    expect(accountantFolderBusiness([ids({ privatePerson: true })], both)).toBeNull();
  });
});

describe('versions', () => {
  const file = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    kind: 'vat_return' as const,
    role: 'main' as const,
    reference: null as string | null,
    stampedAt: null as string | null,
    addedAt: '2026-11-01T10:00:00.000Z',
    ...over,
  });

  it('puts the newest first: the owner’s choice, then the file’s own time, then the later added', () => {
    const a = file('a', { stampedAt: '2026-10-15T10:00:00Z' });
    const b = file('b', { stampedAt: '20261016090000' });
    const c = file('c', { addedAt: '2026-11-02T10:00:00.000Z' });
    expect(accountantNewestFirst([a, b, c]).map((f) => f.id)).toEqual(['b', 'a', 'c']);
    const chosen = { ...a, madeCurrentAt: '2026-11-03T10:00:00.000Z' };
    expect(accountantNewestFirst([chosen, b, c])[0]?.id).toBe('a');
    expect(
      accountantNewestFirst([file('x'), file('y', { addedAt: '2026-11-05T00:00:00.000Z' })])[0]?.id,
    ).toBe('y');
  });

  it('keeps a filing in its own format current over a print of it read later', () => {
    const xbrl = file('xbrl', { readSource: 'xbrl', stampedAt: '2026-10-15T10:00:00Z' });
    const print = file('print', { readSource: 'ai', addedAt: '2026-11-05T00:00:00.000Z' });
    expect(accountantNewestFirst([print, xbrl])[0]?.id).toBe('xbrl');
    // The owner's own choice still goes first.
    const chosen = { ...print, madeCurrentAt: '2026-11-06T00:00:00.000Z' };
    expect(accountantNewestFirst([xbrl, chosen])[0]?.id).toBe('print');
  });

  it('compares stamps that name their time zone in UTC', () => {
    expect(accountantStampKey('2026-10-15T10:30:00+02:00')).toBe('20261015083000');
    expect(accountantStampKey('2026-10-15T09:00:00.250Z')).toBe('20261015090000');
    expect(accountantStampKey('20261015103000')).toBe('20261015103000');
    const east = file('east', { stampedAt: '2026-10-15T10:30:00+02:00' });
    const utc = file('utc', { stampedAt: '2026-10-15T09:00:00Z' });
    expect(accountantNewestFirst([east, utc]).map((f) => f.id)).toEqual(['utc', 'east']);
  });

  it('keeps one current return per period, the others superseded or the same filing beside it', () => {
    const old = file('old', { stampedAt: '2026-10-01', reference: 'REF-1' });
    const again = file('again', { stampedAt: '2026-10-02', reference: 'REF-2' });
    const twin = file('twin', { stampedAt: '2026-09-30', reference: 'REF-2' });
    const copy = file('copy', { role: 'copy' as const });
    const { mainFileId, outcomes } = accountantVersions('vat', [old, again, twin, copy]);
    expect(mainFileId).toBe('again');
    expect(outcomes.get('old')).toEqual({ supersededBy: 'again', problem: 'superseded' });
    expect(outcomes.get('twin')).toEqual({ supersededBy: 'again', problem: 'same_filing' });
    expect(outcomes.get('copy')).toEqual({ supersededBy: null, problem: null });
  });

  it('takes a filing known only from its prints from its newest print, unless the owner chose another', () => {
    const older = file('older', { role: 'copy' as const, readSource: 'text', stampedAt: '2026-10-01' });
    const newer = file('newer', { role: 'copy' as const, readSource: 'ai', stampedAt: '2026-10-02' });
    const only = accountantVersions('vat', [older, newer]);
    expect(only.mainFileId).toBe('newer');
    expect(only.outcomes.get('older')).toEqual({ supersededBy: 'newer', problem: 'superseded' });
    const chosen = { ...older, madeCurrentAt: '2026-11-03T10:00:00.000Z' };
    expect(accountantVersions('vat', [chosen, newer]).mainFileId).toBe('older');
    // Beside its filed version a print stays a copy; the owner may still make it current.
    const filed = file('filed', { readSource: 'xbrl', stampedAt: '2026-09-30' });
    const beside = accountantVersions('vat', [filed, newer]);
    expect(beside.mainFileId).toBe('filed');
    expect(beside.outcomes.get('newer')).toEqual({ supersededBy: null, problem: null });
    const pinned = { ...newer, madeCurrentAt: '2026-11-03T10:00:00.000Z' };
    expect(accountantVersions('vat', [filed, pinned]).mainFileId).toBe('newer');
  });

  it('takes a VAT correction without its return as the filing', () => {
    const corr = file('corr', { kind: 'vat_correction' as const });
    expect(accountantVersions('vat', [corr]).mainFileId).toBe('corr');
    expect(accountantVersions('vat', [corr, file('ret')]).mainFileId).toBe('ret');
  });

  it('leads the annual accounts with a filed form before a print of the other form', () => {
    const published = file('published', { kind: 'annual_accounts_public' as const, readSource: 'ixbrl' });
    const full = file('full', {
      kind: 'annual_accounts' as const,
      role: 'copy' as const,
      readSource: 'text',
      addedAt: '2026-11-05T00:00:00.000Z',
    });
    const both = accountantVersions('annual_accounts', [full, published]);
    expect(both.mainFileId).toBe('published');
    // Each form keeps its own versions: the print isn't replaced by the other form.
    expect(both.outcomes.get('full')).toEqual({ supersededBy: null, problem: null });
    // Choosing among the full accounts' prints doesn't put a print before the filed form.
    const chosen = { ...full, madeCurrentAt: '2026-11-06T00:00:00.000Z' };
    expect(accountantVersions('annual_accounts', [chosen, published]).mainFileId).toBe('published');
    // Two filed forms: the full accounts lead.
    const filedFull = { ...full, role: 'main' as const, readSource: 'xbrl' as const };
    expect(accountantVersions('annual_accounts', [published, filedFull]).mainFileId).toBe('full');
    // Prints only: the full accounts' print leads.
    const publishedPrint = { ...published, role: 'copy' as const, readSource: 'text' as const };
    expect(accountantVersions('annual_accounts', [publishedPrint, full]).mainFileId).toBe('full');
  });

  it('leads a VAT period with its return’s print before a filed correction, another filing', () => {
    const print = file('print', { role: 'copy' as const, readSource: 'text' });
    const corr = file('corr', { kind: 'vat_correction' as const, readSource: 'xbrl' });
    expect(accountantVersions('vat', [corr, print]).mainFileId).toBe('print');
  });

  it('keeps what grouping says of a file within the problems a file keeps', () => {
    const others = Array.from({ length: 20 }, (_, i) => ({ code: 'unchecked_fact' as const, at: `p.${i}` }));
    const grouped = accountantGroupedProblems(
      [...others, { code: 'same_filing', at: null }],
      [{ code: 'superseded', at: null }],
    );
    expect(grouped).toHaveLength(20);
    expect(grouped.at(-1)).toEqual({ code: 'superseded', at: null });
    expect(grouped.filter((p) => p.code === 'same_filing')).toEqual([]);
  });
});

describe('a sole trader', () => {
  it('is never matched by the citizen service number inside its VAT tax number', () => {
    const own: AccountantBusiness = {
      id: 'fad_own',
      vatIds: ['NL111222333B01'],
      kvk: null,
      names: [],
      soleTrader: true,
    };
    expect(accountantBusinessOf(ids({ rsins: ['111222333'] }), [own])).toBeNull();
  });
});

describe('a person’s own papers', () => {
  it('are every paper of a person’s income tax, not only its return', () => {
    const papers = [
      [
        'Akkoordverklaring\nHierbij geef ik akkoord voor de aangifte inkomstenbelasting 2025',
        'client_approval',
      ],
      ['Ontvangstbevestiging Digipoort\nAangifte inkomstenbelasting 2025 ontvangen', 'submission_receipt'],
      ['Voorlopige aanslag inkomstenbelasting 2026\nBelastingdienst', 'tax_assessment'],
      ['Audit trail / Logboek\nAangifte inkomstenbelasting 2025\nVerzonden via Digipoort', 'audit_log'],
    ] as const;
    for (const [text, kind] of papers) {
      const read = classifyAccountantText([text], 'stuk.pdf');
      expect(read).toMatchObject({ kind, topic: 'income_tax' });
      expect(accountantIsPersonal(read)).toBe(true);
    }
    expect(accountantIsPersonal(classifyAccountantText(['Aangifte inkomstenbelasting 2025'], 'ib.pdf'))).toBe(
      true,
    );
    const vat = classifyAccountantText(
      ['Ontvangstbevestiging Digipoort\nAangifte omzetbelasting Q3 2026'],
      'r.pdf',
    );
    expect(accountantIsPersonal(vat)).toBe(false);
  });

  it('stay a person’s own when the owner names another paper of that income tax, not when they name a letter', () => {
    const words = { topic: 'income_tax' as const, privatePerson: false };
    expect(accountantDescribedTopic(words, 'tax_assessment')).toBe('income_tax');
    expect(accountantIsPersonal({ kind: 'tax_assessment', topic: 'income_tax' })).toBe(true);
    expect(accountantDescribedTopic(words, 'correspondence')).toBe('other');
    expect(accountantDescribedTopic(words, 'vat_return')).toBe('vat');
    // A citizen service number names the person: a letter of theirs stays about their income tax.
    expect(accountantDescribedTopic({ ...words, privatePerson: true }, 'correspondence')).toBe('income_tax');
    // A letter about another filing keeps that filing.
    expect(accountantDescribedTopic({ topic: 'vat', privatePerson: false }, 'correspondence')).toBe('vat');
  });
});
