/**
 * Finance's work lists as the owner's screens page through them (docs/architecture/finance.md, Lists): Documents with
 * To do and what was typed taken before the page is cut, so an old document still to do is reached however many newer
 * ones were booked; the chips', the questions', the drafts' and the journal's counts over every page; and each page of
 * questions with the documents it names, whatever page they are on.
 * Needs Postgres: the filters, the counts and the cursors are queries over every stored row, whatever a page holds.
 */
import { newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDossiers, financeQuestions } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
});

async function business(name: string, currency = 'EUR'): Promise<string> {
  const made = await call('POST', '/administrations', {
    name,
    legalName: `${name} Voorbeeld B.V.`,
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: currency,
    fiscalYearStartMonth: 1,
    startDate: '2027-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(made.statusCode, made.body).toBe(201);
  return made.json().administration.id as string;
}

interface Doc {
  status: string;
  supplier?: string;
  number?: string;
  total?: number;
  currency?: string;
}

/** Dossiers stored oldest first, a second apart: the first of `docs` is the oldest. Their ids, in that order. */
async function dossiers(adminId: string | null, docs: Doc[]): Promise<string[]> {
  const start = Date.UTC(2027, 0, 1);
  const rows = docs.map((d, i) => {
    const fields = emptyInvoiceFields();
    fields.supplier.name = d.supplier ?? `Supplier ${i}`;
    fields.invoiceNumber = d.number ?? `INV-${i}`;
    fields.totalGross = d.total ?? 1000 + i;
    fields.currency = d.currency ?? 'EUR';
    const at = new Date(start + i * 1000);
    return {
      id: newId('financeDossier'),
      burrowId: TEST_BURROW_ID,
      adminId,
      kind: 'purchase_invoice',
      status: d.status,
      fields,
      createdAt: at,
      updatedAt: at,
    };
  });
  await t.services.db.insert(financeDossiers).values(rows);
  return rows.map((r) => r.id);
}

/** An open question about each dossier, stored in the dossiers' order: the first is the oldest. */
async function questions(
  adminId: string | null,
  dossierIds: string[],
  reason = 'check_fields',
): Promise<void> {
  const start = Date.UTC(2027, 0, 2);
  await t.services.db.insert(financeQuestions).values(
    dossierIds.map((dossierId, i) => ({
      id: newId('financeQuestion'),
      burrowId: TEST_BURROW_ID,
      dossierId,
      adminId,
      reason,
      status: 'open' as const,
      createdAt: new Date(start + i * 1000),
    })),
  );
}

/** Every page of a list, following its cursor; the pages as the box answered them. */
async function allPages(path: string, limit: number): Promise<Record<string, unknown>[]> {
  const pages: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const res = await call(
      'GET',
      `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    expect(res.statusCode, res.body).toBe(200);
    const page = res.json() as Record<string, unknown> & { nextCursor: string | null };
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor && pages.length < 20);
  return pages;
}

describe('Documents', () => {
  it('finds the old one still to do behind 250 newer booked ones, and counts every page', async () => {
    const admin = await business('Backfill');
    const [oldest] = await dossiers(admin, [
      { status: 'needs_review', supplier: 'Oldest Supplies B.V.' },
      ...Array.from({ length: 250 }, () => ({ status: 'booked' })),
      { status: 'not_invoice' },
      { status: 'duplicate' },
    ]);

    const todo = await allPages(`/dossiers?administrationId=${admin}&todo=true`, 200);
    expect(todo).toHaveLength(1);
    const [first] = todo;
    expect((first?.dossiers as { id: string }[] | undefined)?.map((d) => d.id)).toEqual([oldest]);
    expect(todo[0]?.counts).toEqual({ all: 253, todo: 1, booked: 250, not: 1, aside: 0 });

    // All of them, a page at a time: each once, none skipped; only the first page counts.
    const all = await allPages(`/dossiers?administrationId=${admin}`, 200);
    expect(all).toHaveLength(2);
    const ids = all.flatMap((p) => (p.dossiers as { id: string }[]).map((d) => d.id));
    expect(new Set(ids).size).toBe(253);
    expect(ids.at(-1)).toBe(oldest);
    expect(all[1]?.counts).toBeUndefined();
  });

  it('searches every dossier before the page is cut: a name, a number, an amount in its own decimals', async () => {
    const admin = await business('Search');
    const made = await dossiers(admin, [
      { status: 'needs_review', supplier: 'Acme Supplies B.V.', number: 'AC/2027/0412', total: 139150 },
      ...Array.from({ length: 210 }, () => ({ status: 'booked' })),
      { status: 'booked', supplier: 'Example Trading B.V.', total: 1391, currency: 'JPY' },
      { status: 'booked', supplier: 'Example Trading B.V.', total: 1391, currency: 'EUR' },
    ]);
    const [oldest, yen, cents] = [made[0], made.at(-2), made.at(-1)];
    const ids = async (q: string) => {
      const pages = await allPages(`/dossiers?administrationId=${admin}&q=${encodeURIComponent(q)}`, 50);
      return pages.flatMap((p) => (p.dossiers as { id: string }[]).map((d) => d.id));
    };
    expect(await ids('acme')).toEqual([oldest]);
    expect(await ids('0412')).toEqual([oldest]);
    expect(await ids('1.391,50')).toEqual([oldest]);
    expect(await ids('1391.50')).toEqual([oldest]);
    // ¥1391 is 1391 yen; €13.91 is not 1391 typed.
    expect(await ids('1391')).toEqual([yen]);
    expect(await ids('13,91')).toEqual([cents]);
    // A percent sign or underscore typed is looked for as itself.
    expect(await ids('%')).toEqual([]);
    expect(await ids('_')).toEqual([]);
  });

  it('says what each listed document waits on', async () => {
    const admin = await business('Reasons');
    const [one] = await dossiers(admin, [{ status: 'needs_review' }]);
    await questions(admin, [one as string], 'unknown_vat');
    const res = await call('GET', `/dossiers?administrationId=${admin}`);
    expect(res.json().dossiers[0]).toMatchObject({ openQuestions: 1, openReason: 'unknown_vat' });
  });
});

describe('Questions', () => {
  it('pages through 250 open questions, names every document with its page, and counts per business', async () => {
    const admin = await business('Questions');
    const ids = await dossiers(
      admin,
      Array.from({ length: 250 }, () => ({ status: 'needs_review' })),
    );
    const [waiting] = await dossiers(null, [{ status: 'needs_review', supplier: 'Unplaced B.V.' }]);
    await questions(admin, ids);
    await questions(null, [waiting as string], 'choose_administration');

    const pages = await allPages(`/questions?administrationId=${admin}`, 200);
    expect(pages).toHaveLength(2);
    expect(pages[0]?.counts).toEqual([{ administrationId: admin, count: 250 }]);
    expect(pages[1]?.counts).toBeUndefined();
    // The oldest question is on the second page, with its document's name beside it.
    const second = pages[1] as {
      questions: { dossierId: string }[];
      dossiers: { id: string; counterpartyName: string }[];
    };
    expect(second.questions.map((q) => q.dossierId)).toContain(ids[0]);
    expect(second.dossiers.find((d) => d.id === ids[0])?.counterpartyName).toBe('Supplier 0');
    for (const p of pages) {
      const named = new Set((p.dossiers as { id: string }[]).map((d) => d.id));
      for (const q of p.questions as { dossierId: string }[]) expect(named.has(q.dossierId)).toBe(true);
    }

    const everywhere = await call('GET', '/questions?limit=1');
    expect(everywhere.json().counts).toEqual(
      expect.arrayContaining([
        { administrationId: admin, count: 250 },
        { administrationId: null, count: expect.any(Number) },
      ]),
    );
  });
});

describe('the Journal', () => {
  const line = (accountCode: string, debit: number, credit: number): ProposalLine => ({
    accountCode,
    debit,
    credit,
    description: 'Test',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
  });

  it('counts every draft and every entry on the first page, and pages each apart', async () => {
    const admin = await business('Journal');
    const made: string[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await call('POST', '/proposals', {
        administrationId: admin,
        kind: 'memorial',
        entryDate: '2027-02-01',
        description: `Draft ${i}`,
        lines: [line('1000', 1000 + i, 0), line('8000', 0, 1000 + i)],
      });
      expect(res.statusCode, res.body).toBeLessThan(300);
      made.push(res.json().proposal.id as string);
    }
    // Three of them are booked: three entries, two drafts left.
    for (const id of made.slice(0, 3)) {
      const posted = await call('POST', `/proposals/${id}/approve`, {
        expectedVersion: 1,
        idempotencyKey: `approve-${id}`,
      });
      expect(posted.statusCode, posted.body).toBe(200);
    }

    const drafts = await allPages(`/proposals?administrationId=${admin}&status=draft`, 1);
    expect(drafts).toHaveLength(2);
    expect(drafts[0]?.total).toBe(2);
    expect(drafts[1]?.total).toBeUndefined();

    const entries = await allPages(`/entries?administrationId=${admin}`, 2);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.total).toBe(3);
    expect(entries.flatMap((p) => p.entries as unknown[])).toHaveLength(3);
    const may = await call('GET', `/entries?administrationId=${admin}&from=2027-05-01&to=2027-05-31`);
    expect(may.json().total).toBe(0);
  });
});
