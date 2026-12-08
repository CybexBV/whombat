/**
 * Whombat Finance's foundation (docs/decisions/finance.md): it is off until the owner turns it on, and every endpoint
 * but status and the switch refuses while it is off; every endpoint refuses a member and an admin; a change against an
 * older version is refused with the object as it is now; VAT settings and the chart keep their history with the day
 * they count from. The journal holds itself to its rules in the database (no unbalanced entry, no entry of one line, no
 * change or removal of a posted line, nothing dated in a closed month); approving posts once per key, and a reversal
 * undoes an entry once per key. The archive keeps one document for the same bytes uploaded twice. Events say ids,
 * counts and versions only. Needs Postgres: the journal's guards are triggers and constraints, every change goes
 * through the commit pipeline, and documents, uploads and postings are rows.
 */
import { chmod, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { api, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { and, count, eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import {
  burrows,
  events,
  financeAccounts,
  financeCounterparties,
  financeDocuments,
  financeEntries,
  financeProposals,
  principals,
} from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { HandlerContext } from '../routes/define';
import { IDS, TEST_BURROW_ID, TEST_TZ } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeArchive } from './archive';
import { dayIn } from './dates';
import { financeRoutes } from './routes/index';
import { routeFor, routingAdministrations, sourceHints } from './routing/facts';
import { financeDownloadable, financeUploadTarget } from './uploads';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let memberId = '';
let adminId = '';

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const HOLDING = {
  name: 'Holding',
  legalName: 'Voorbeeld Holding B.V.',
  legalForm: 'B.V.',
  country: 'NL',
  registrationId: '12345678',
  vatId: 'NL000099998B57',
  vatTaxNumber: null,
  tradeNames: [],
  addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
  formerNames: [],
  baseCurrency: 'EUR',
  fiscalYearStartMonth: 1,
  startDate: '2027-01-01',
  vatPeriod: 'quarter',
  officialFiler: 'accountant',
  officialFilerNote: null,
};

/** Runs every Finance route's handler as `principalId`, with empty input: what each says before reading any. */
async function everyHandler(principalId: string): Promise<Map<string, unknown>> {
  const [burrow] = await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [principal] = await t.services.db.select().from(principals).where(eq(principals.id, principalId));
  const out = new Map<string, unknown>();
  for (const def of financeRoutes) {
    const ctx = {
      params: { burrow: 'burrow-hq' },
      query: {},
      body: {},
      auth: { account: null },
      access: { burrow, principal },
      services: t.services,
    } as unknown as HandlerContext<typeof def.endpoint>;
    try {
      out.set(def.endpoint.id, await def.handler(ctx));
    } catch (err) {
      out.set(
        def.endpoint.id,
        err instanceof ApiError ? (err.extra.details as { code?: string })?.code : err,
      );
    }
  }
  return out;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const member = await addTestMember(t, 'Noor', 'work', IDS.mara);
  const admin = await addTestMember(t, 'Ada', 'work', IDS.mara);
  await t.services.db.update(principals).set({ memberRole: 'admin' }).where(eq(principals.id, admin));
  memberId = member;
  adminId = admin;
});

describe('the switch and who may use Finance', () => {
  it('answers only status and the switch while Finance is off', async () => {
    const status = await call('GET', '');
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ enabled: false, administrations: [] });
    const list = await call('GET', '/administrations');
    expect(list.statusCode).toBe(409);
    expect(list.json().error.details.code).toBe('finance_off');
    const answers = await everyHandler(IDS.mara);
    for (const [op, said] of answers) {
      if (op === 'finance.status' || op === 'finance.setEnabled') continue;
      expect(said, op).toBe('finance_off');
    }
  });

  it('refuses a member and an admin at every endpoint, on or off', async () => {
    for (const who of [memberId, adminId]) {
      const answers = await everyHandler(who);
      expect(answers.size).toBe(Object.keys(api.finance).length);
      for (const [op, said] of answers) expect(said, `${op} as ${who}`).toBe('owner_only');
    }
    const asMember = await call('GET', '', undefined, (await sessionFor(t.services, memberId)).cookie);
    expect(asMember.statusCode).toBe(403);
    expect(asMember.json().error.details.code).toBe('owner_only');
  });

  it('turns on for the owner, and its parts then answer the owner only', async () => {
    const on = await call('PUT', '/enabled', { enabled: true });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ enabled: true });
    const later = await call('GET', '/dossiers');
    expect(later.statusCode).toBe(200);
    expect(later.json()).toMatchObject({ dossiers: [], nextCursor: null });
    // The member was refused while off; the admin, the likelier to slip through, is checked again once on.
    for (const [op, said] of await everyHandler(adminId)) expect(said, op).toBe('owner_only');
  });
});

describe('administrations and their chart', () => {
  let adminRowId = '';

  it('adds an administration with the template’s chart', async () => {
    const made = await call('POST', '/administrations', HOLDING);
    expect(made.statusCode, made.body).toBe(201);
    const administration = made.json().administration;
    expect(administration).toMatchObject({
      name: 'Holding',
      version: 1,
      ledgerOfRecord: { kind: 'whombat' },
      chartTemplate: 'nl_small_business',
    });
    adminRowId = administration.id;
    const accounts = await call('GET', `/administrations/${adminRowId}/accounts?limit=200`);
    const roles = accounts.json().accounts.flatMap((a: { role: string | null }) => (a.role ? [a.role] : []));
    expect(roles).toEqual(
      expect.arrayContaining(['bank', 'payables', 'receivables', 'suspense', 'rounding']),
    );
    const again = await call('POST', '/administrations', HOLDING);
    expect(again.json().error.details.code).toBe('name_taken');
  });

  it('refuses a change made against an older version, with the administration as it is now', async () => {
    const first = await call('PATCH', `/administrations/${adminRowId}`, {
      expectedVersion: 1,
      changes: { vatPeriod: 'month' },
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().administration.version).toBe(2);
    const stale = await call('PATCH', `/administrations/${adminRowId}`, {
      expectedVersion: 1,
      changes: { legalForm: 'N.V.' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details).toMatchObject({
      code: 'stale',
      current: { version: 2, vatPeriod: 'month' },
    });
    const chart = await call('PUT', `/administrations/${adminRowId}/accounts`, {
      expectedVersion: 1,
      accounts: [{ code: '4250', name: 'Hosting', type: 'expense' }],
    });
    expect(chart.json().error.details.code).toBe('stale');
  });

  it('keeps a VAT change with the day it counts from, and a chart change as a new version', async () => {
    // The day a change counts from is the box's own, not UTC's (they differ just after midnight in Amsterdam).
    const today = dayIn(t.services.clock(), TEST_TZ);
    const detail = await call('GET', `/administrations/${adminRowId}`);
    expect(detail.json().changes[0]).toMatchObject({
      version: 2,
      effectiveFrom: today,
      changed: { vatPeriod: { from: 'quarter', to: 'month' } },
    });
    const chart = await call('PUT', `/administrations/${adminRowId}/accounts`, {
      expectedVersion: 2,
      accounts: [{ code: '4250', name: 'Hosting', type: 'expense', defaultVatCode: 'nl_high' }],
      effectiveFrom: '2026-11-01',
    });
    expect(chart.statusCode, chart.body).toBe(200);
    expect(chart.json()).toMatchObject({ administrationVersion: 3, accounts: [{ code: '4250' }] });
    const role = await call('PUT', `/administrations/${adminRowId}/accounts`, {
      expectedVersion: 3,
      accounts: [{ code: '4260', name: 'Tweede vraagposten', type: 'asset', role: 'suspense' }],
    });
    expect(role.json().error.details.code).toBe('role_taken');
    const template = await call('POST', `/administrations/${adminRowId}/accounts/template`, {
      expectedVersion: 3,
      template: 'nl_small_business',
    });
    // Everything the template has is there already.
    expect(template.json()).toMatchObject({ administrationVersion: 3, accounts: [] });
  });

  it('refuses a change that counts from a later day, and still knows the business by its earlier VAT id', async () => {
    const tomorrow = dayIn(new Date(t.services.clock().getTime() + 86_400_000), TEST_TZ);
    const detail = (await call('GET', `/administrations/${adminRowId}`)).json();
    const version = detail.administration.version as number;
    const later = await call('PATCH', `/administrations/${adminRowId}`, {
      expectedVersion: version,
      changes: { vatId: 'NL000099970B01' },
      effectiveFrom: tomorrow,
    });
    expect(later.statusCode, later.body).toBe(400);
    const laterChart = await call('PUT', `/administrations/${adminRowId}/accounts`, {
      expectedVersion: version,
      accounts: [{ code: '4251', name: 'Software', type: 'expense' }],
      effectiveFrom: tomorrow,
    });
    expect(laterChart.statusCode, laterChart.body).toBe(400);
    expect((await call('GET', `/administrations/${adminRowId}`)).json().administration.version).toBe(version);

    const changed = await call('PATCH', `/administrations/${adminRowId}`, {
      expectedVersion: version,
      changes: { vatId: 'NL000099970B01' },
      effectiveFrom: '2026-11-01',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const admins = await routingAdministrations(t.services.db, TEST_BURROW_ID);
    const fields = (issueDate: string) => ({
      ...emptyInvoiceFields(),
      documentType: 'invoice' as const,
      issueDate,
      supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
      buyer: { ...emptyInvoiceFields().buyer, vatId: HOLDING.vatId },
    });
    // An October invoice names the VAT id the business had then.
    expect(routeFor('purchase_invoice', fields('2026-10-15'), admins, sourceHints([]))).toMatchObject({
      decision: 'assigned',
      candidates: [adminRowId],
    });
    expect(routeFor('purchase_invoice', fields('2026-11-02'), admins, sourceHints([])).decision).toBe('ask');
  });

  it('names the template a chart that started empty took later', async () => {
    const bare = await call('POST', '/administrations', { ...HOLDING, name: 'Bare', chart: 'empty' });
    expect(bare.statusCode, bare.body).toBe(201);
    const id = bare.json().administration.id;
    expect(bare.json().administration.chartTemplate).toBeNull();
    const applied = await call('POST', `/administrations/${id}/accounts/template`, {
      expectedVersion: 1,
      template: 'nl_small_business',
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect((await call('GET', `/administrations/${id}`)).json().administration.chartTemplate).toBe(
      'nl_small_business',
    );
  });

  it('swaps a role between two accounts in one save', async () => {
    const version = (await call('GET', `/administrations/${adminRowId}/accounts?limit=1`)).json()
      .administrationVersion;
    const swap = await call('PUT', `/administrations/${adminRowId}/accounts`, {
      expectedVersion: version,
      accounts: [
        { code: '1500', name: 'Te betalen btw', type: 'liability', role: 'vat_reverse_charge' },
        { code: '1530', name: 'Btw verlegd', type: 'liability', role: 'vat_payable' },
      ],
    });
    expect(swap.statusCode, swap.body).toBe(200);
    const roles = Object.fromEntries(
      swap.json().accounts.map((a: { code: string; role: string }) => [a.code, a.role]),
    );
    expect(roles).toEqual({ '1500': 'vat_reverse_charge', '1530': 'vat_payable' });
  });

  it('gives an IBAN to one bank account only', async () => {
    const bank = await call('PUT', `/administrations/${adminRowId}/bank-accounts`, {
      iban: 'NL91ABNA0417164300',
      name: 'Zakelijke rekening',
      accountCode: '1100',
    });
    expect(bank.statusCode, bank.body).toBe(200);
    const twice = await call('PUT', `/administrations/${adminRowId}/bank-accounts`, {
      iban: 'NL91ABNA0417164300',
      name: 'Nog een keer',
      accountCode: '1100',
    });
    expect(twice.json().error.details.code).toBe('iban_taken');
  });
});

describe('the journal', () => {
  let adminRowId = '';
  const accountIds = new Map<string, string>();

  beforeAll(async () => {
    const made = await call('POST', '/administrations', {
      ...HOLDING,
      name: 'Trading',
      legalName: 'Example Trading B.V.',
    });
    adminRowId = made.json().administration.id;
    const rows = await t.services.db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, adminRowId));
    for (const r of rows) accountIds.set(r.code, r.id);
  });

  /** Writes an entry with lines straight into the database, as a path that forgot the ledger would. */
  async function rawEntry(
    day: string,
    lines: { code: string; debit: number; credit: number }[],
  ): Promise<string> {
    const entryId = newId('financeEntry');
    const [{ next }] = (await t.services.sql`
      select coalesce(max(number), 0) + 1 as next from finance_entries where admin_id = ${adminRowId}
    `) as unknown as [{ next: number }];
    await t.services.sql.begin(async (tx) => {
      await tx`
        insert into finance_entries (id, burrow_id, admin_id, number, entry_date, kind, description, line_count, at)
        values (${entryId}, ${TEST_BURROW_ID}, ${adminRowId}, ${next}, ${day}, 'memorial', 'Test', ${lines.length},
          now())
      `;
      for (const [i, l] of lines.entries())
        await tx`
          insert into finance_lines (id, burrow_id, entry_id, admin_id, line_no, account_id, debit, credit, description)
          values (${newId('financeLine')}, ${TEST_BURROW_ID}, ${entryId}, ${adminRowId}, ${i + 1},
            ${accountIds.get(l.code) as string}, ${l.debit}, ${l.credit}, 'Test')
        `;
    });
    return entryId;
  }

  it('refuses an unbalanced entry and an entry of one line at commit', async () => {
    await expect(
      rawEntry('2027-03-03', [
        { code: '4200', debit: 1000, credit: 0 },
        { code: '1600', debit: 0, credit: 900 },
      ]),
    ).rejects.toThrow(/does not balance/);
    await expect(rawEntry('2027-03-03', [{ code: '4200', debit: 0, credit: 0 }])).rejects.toThrow(
      /at least two/,
    );
    await expect(
      rawEntry('2027-03-03', [
        { code: '4200', debit: 1000, credit: 1000 },
        { code: '1600', debit: 0, credit: 0 },
      ]),
    ).rejects.toThrow(/finance_lines_one_side/);
    const [left] = await t.services.db
      .select({ n: count() })
      .from(financeEntries)
      .where(eq(financeEntries.adminId, adminRowId));
    expect(left?.n).toBe(0);
  });

  it('refuses changing or removing a posted line or entry', async () => {
    const entryId = await rawEntry('2027-03-04', [
      { code: '4200', debit: 1000, credit: 0 },
      { code: '1600', debit: 0, credit: 1000 },
    ]);
    const sql = t.services.sql;
    await expect(
      sql`update finance_lines set debit = 2000 where entry_id = ${entryId} and line_no = 1`,
    ).rejects.toThrow(/append-only/);
    await expect(sql`delete from finance_lines where entry_id = ${entryId}`).rejects.toThrow(/append-only/);
    await expect(sql`update finance_entries set description = 'x' where id = ${entryId}`).rejects.toThrow(
      /append-only/,
    );
    await expect(sql`delete from finance_entries where id = ${entryId}`).rejects.toThrow(/append-only/);
    await expect(sql`truncate finance_lines`).rejects.toThrow(/append-only/);
  });

  it('refuses lines added to a posted entry later, even a balanced pair', async () => {
    const entryId = await rawEntry('2027-03-05', [
      { code: '4200', debit: 1000, credit: 0 },
      { code: '1600', debit: 0, credit: 1000 },
    ]);
    const append = t.services.sql.begin(async (tx) => {
      for (const [i, l] of [
        { code: '4200', debit: 700, credit: 0 },
        { code: '1600', debit: 0, credit: 700 },
      ].entries())
        await tx`
          insert into finance_lines (id, burrow_id, entry_id, admin_id, line_no, account_id, debit, credit, description)
          values (${newId('financeLine')}, ${TEST_BURROW_ID}, ${entryId}, ${adminRowId}, ${i + 3},
            ${accountIds.get(l.code) as string}, ${l.debit}, ${l.credit}, 'Test')
        `;
    });
    await expect(append).rejects.toThrow(/takes no new lines/);
    const [left] = await t.services
      .sql`select count(*)::int as n from finance_lines where entry_id = ${entryId}`;
    expect(left?.n).toBe(2);
  });

  it('refuses an entry dated in a closed month, and takes it again once reopened', async () => {
    const closed = await call('POST', `/administrations/${adminRowId}/periods/2027-04/close`);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().period).toMatchObject({ period: '2027-04', status: 'closed', endsOn: '2027-04-30' });
    const lines = [
      { code: '4200', debit: 500, credit: 0 },
      { code: '1600', debit: 0, credit: 500 },
    ];
    await expect(rawEntry('2027-04-15', lines)).rejects.toThrow(/closed period/);
    const reopened = await call('POST', `/administrations/${adminRowId}/periods/2027-04/reopen`, {
      reason: 'A late invoice',
    });
    expect(reopened.json()).toMatchObject({ period: { status: 'reopened' }, proposalsToDraft: 0 });
    await expect(rawEntry('2027-04-15', lines)).resolves.toMatch(/^fen_/);
    const year = await call('GET', `/administrations/${adminRowId}/periods?year=2027`);
    const april = year.json().periods.find((p: { period: string }) => p.period === '2027-04');
    expect(year.json().periods).toHaveLength(12);
    expect(april).toMatchObject({ status: 'reopened', reason: 'A late invoice' });
  });

  it('posts an approved proposal once per key, and reverses it once per key', async () => {
    const proposalId = newId('financeProposal');
    const line = {
      description: 'Hosting',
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
    };
    // The open item names a counterparty of this box, as a draft's line must.
    await t.services.db
      .insert(financeCounterparties)
      .values({
        id: 'fcp_aaaaaaaaaaaa',
        burrowId: TEST_BURROW_ID,
        name: 'Acme Supplies B.V.',
        nameNorm: 'acme supplies',
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
    await t.services.db.insert(financeProposals).values({
      id: proposalId,
      burrowId: TEST_BURROW_ID,
      adminId: adminRowId,
      kind: 'purchase',
      status: 'draft',
      version: 1,
      entryDate: '2027-05-02',
      description: 'Hosting',
      lines: [
        {
          ...line,
          accountCode: '4220',
          debit: 12100,
          credit: 0,
          vatCode: 'nl_high',
          vatRate: '21',
          vatBase: 10000,
          sourceCurrency: 'USD',
          sourceAmount: 13310,
          fxRate: '0.9091',
          fxSource: 'document',
        },
        { ...line, accountCode: '1600', debit: 0, credit: 12100, itemRef: 'fcp_aaaaaaaaaaaa:2027-001' },
      ],
      madeBy: 'person',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const key = 'approve-hosting-0001';
    const first = await call('POST', `/proposals/${proposalId}/approve`, {
      expectedVersion: 1,
      idempotencyKey: key,
    });
    expect(first.statusCode, first.body).toBe(200);
    const posted = first.json();
    expect(posted.proposal).toMatchObject({ status: 'posted', version: 2, entryId: posted.entry.id });
    expect(posted.entry.lines).toHaveLength(2);
    const again = await call('POST', `/proposals/${proposalId}/approve`, {
      expectedVersion: 1,
      idempotencyKey: key,
    });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().entry.id).toBe(posted.entry.id);
    const otherKey = await call('POST', `/proposals/${proposalId}/approve`, {
      expectedVersion: 1,
      idempotencyKey: 'approve-hosting-0002',
    });
    expect(otherKey.json().error.details).toMatchObject({ code: 'stale', current: { status: 'posted' } });
    const byProposal = await t.services.sql`
      select count(*)::int as n from finance_entries e join finance_postings p on p.id = e.posting_id
      where p.proposal_id = ${proposalId}
    `;
    expect(byProposal[0]?.n).toBe(1);

    const undo = { entryDate: '2027-05-03', reason: 'Booked twice', idempotencyKey: 'reverse-hosting-0001' };
    const reversed = await call('POST', `/entries/${posted.entry.id}/reverse`, undo);
    expect(reversed.statusCode, reversed.body).toBe(200);
    const { entry, reversal } = reversed.json();
    expect(entry.reversedByEntryId).toBe(reversal.id);
    expect(reversal.reversesEntryId).toBe(entry.id);
    // The reversal says what it undoes in that entry's words, and keeps the owner's reason beside them.
    expect(reversal).toMatchObject({ description: entry.description, reason: 'Booked twice' });
    expect(entry.reason).toBeNull();
    expect(reversal.lines.map((l: { debit: number; credit: number }) => [l.debit, l.credit])).toEqual([
      [0, 12100],
      [12100, 0],
    ]);
    // The sides swap; the amounts kept beside a line stay as the original has them, unsigned like every line's.
    expect(reversal.lines[0]).toMatchObject({ vatBase: 10000, sourceAmount: 13310, sourceCurrency: 'USD' });
    const twice = await call('POST', `/entries/${posted.entry.id}/reverse`, undo);
    expect(twice.json().reversal.id).toBe(reversal.id);
    const otherUndo = await call('POST', `/entries/${posted.entry.id}/reverse`, {
      ...undo,
      idempotencyKey: 'reverse-hosting-0002',
    });
    expect(otherUndo.statusCode).toBe(409);
    // Numbers stay gapless: the earlier raw entries took 1 to 3, the posting 4, its reversal 5.
    expect([posted.entry.number, reversal.number]).toEqual([4, 5]);
    // Each names the other's number, also in a list that leaves the other out (another month).
    expect([reversal.reversesNumber, entry.reversedByNumber]).toEqual([4, 5]);
    const dayOnly = await call(
      'GET',
      `/entries?administrationId=${adminRowId}&from=2027-05-03&to=2027-05-03`,
    );
    expect(
      dayOnly
        .json()
        .entries.map((e: { number: number; reversesNumber: number }) => [e.number, e.reversesNumber]),
    ).toEqual([[5, 4]]);

    // The invoice booked again, corrected: the item's original is the corrected amount, not both bookings.
    const corrected = newId('financeProposal');
    await t.services.db.insert(financeProposals).values({
      id: corrected,
      burrowId: TEST_BURROW_ID,
      adminId: adminRowId,
      kind: 'purchase',
      status: 'draft',
      version: 1,
      entryDate: '2027-05-04',
      description: 'Hosting',
      lines: [
        { ...line, accountCode: '4220', debit: 10000, credit: 0 },
        { ...line, accountCode: '1600', debit: 0, credit: 10000, itemRef: 'fcp_aaaaaaaaaaaa:2027-001' },
      ],
      madeBy: 'person',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const rebooked = await call('POST', `/proposals/${corrected}/approve`, {
      expectedVersion: 1,
      idempotencyKey: 'approve-hosting-0003',
    });
    expect(rebooked.statusCode, rebooked.body).toBe(200);
    const open = await call('GET', `/reports/open-items?administrationId=${adminRowId}&at=2027-05-31`);
    expect(open.json().items).toEqual([
      expect.objectContaining({ itemRef: 'fcp_aaaaaaaaaaaa:2027-001', original: 10000, open: 10000 }),
    ]);
  });

  it('keeps the month the fiscal year starts in once something is booked', async () => {
    const version = (await call('GET', `/administrations/${adminRowId}`)).json().administration.version;
    const moved = await call('PATCH', `/administrations/${adminRowId}`, {
      expectedVersion: version,
      changes: { fiscalYearStartMonth: 7 },
    });
    expect(moved.statusCode, moved.body).toBe(409);
    expect(moved.json().error.details).toMatchObject({ code: 'in_use' });
    expect((await call('GET', `/administrations/${adminRowId}`)).json().administration).toMatchObject({
      version,
      fiscalYearStartMonth: 1,
    });
  });

  it('keeps the kind of an account with bookings, and its role while a closed month shows them', async () => {
    expect((await call('POST', `/administrations/${adminRowId}/periods/2027-03/close`)).statusCode).toBe(200);
    const version = async () =>
      (await call('GET', `/administrations/${adminRowId}/accounts?limit=1`)).json().administrationVersion;
    const save = async (account: Record<string, unknown>) =>
      call('PUT', `/administrations/${adminRowId}/accounts`, {
        expectedVersion: await version(),
        accounts: [account],
      });
    // 4200 has lines: a new kind would change the trial balance and VAT return of every month they are in.
    const kind = await save({
      code: '4200',
      name: 'Kantoorbenodigdheden',
      type: 'asset',
      defaultVatCode: 'nl_high',
    });
    expect(kind.statusCode).toBe(409);
    expect(kind.json().error.details).toMatchObject({ code: 'in_use', accountCode: '4200', field: 'type' });
    const role = await save({
      code: '4200',
      name: 'Kantoorbenodigdheden',
      type: 'expense',
      defaultVatCode: 'nl_high',
      role: 'bank',
    });
    expect(role.json().error.details.code).toBe('account_in_closed_month');
    // Its name may change, and an account without bookings there may change its kind.
    const name = await save({ code: '4200', name: 'Kantoor', type: 'expense', defaultVatCode: 'nl_high' });
    expect(name.statusCode, name.body).toBe(200);
    const other = await save({ code: '4310', name: 'Brandstof', type: 'asset', defaultVatCode: 'nl_high' });
    expect(other.statusCode, other.body).toBe(200);
    // Once March is open again, so is a role nothing reads back; the kind stays.
    await call('POST', `/administrations/${adminRowId}/periods/2027-03/reopen`, {
      reason: 'A new account kind',
    });
    const reopened = await save({ code: '4200', name: 'Kantoor', type: 'asset', defaultVatCode: 'nl_high' });
    expect(reopened.json().error.details).toMatchObject({ code: 'in_use', field: 'type' });
    const bank = await save({
      code: '4200',
      name: 'Kantoor',
      type: 'expense',
      defaultVatCode: 'nl_high',
      role: 'bank',
    });
    expect(bank.statusCode, bank.body).toBe(200);
  });

  it('refuses a posting whose proposal can’t be posted, saying why', async () => {
    const proposalId = newId('financeProposal');
    await t.services.db.insert(financeProposals).values({
      id: proposalId,
      burrowId: TEST_BURROW_ID,
      adminId: adminRowId,
      kind: 'memorial',
      status: 'draft',
      version: 1,
      entryDate: '2026-12-31',
      description: 'Before the books start',
      lines: [
        {
          accountCode: '9999',
          debit: 100,
          credit: 0,
          description: 'x',
          vatCode: 'review',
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
        },
      ],
      madeBy: 'person',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const refused = await call('POST', `/proposals/${proposalId}/approve`, {
      expectedVersion: 1,
      idempotencyKey: 'approve-refused-0001',
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'proposal_problems',
      problems: ['unbalanced', 'too_few_lines', 'unknown_account', 'before_start', 'vat_review'],
    });
  });
});

describe('the archive', () => {
  it('keeps one document for two uploads of the same bytes, and gives it back', async () => {
    const bytes = Buffer.from('%PDF-1.7\nAcme Supplies B.V. invoice 2027-001\n%%EOF\n');
    const [burrow] = await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    if (!burrow || !person) throw new Error('seed');
    const access = { burrow, principal: person };
    const stored: { document: { id: string }; duplicate: boolean }[] = [];
    for (const name of ['factuur.pdf', 'factuur (1).pdf']) {
      const reserved = await call('POST', '/document-uploads', { name, size: bytes.length });
      expect(reserved.statusCode, reserved.body).toBe(201);
      const target = await financeUploadTarget(t.services, access, reserved.json().upload.id, {
        size: bytes.length,
      });
      await writeFile(target.path, bytes);
      stored.push(await target.complete(undefined));
    }
    expect(stored.map((s) => s.duplicate)).toEqual([false, true]);
    expect(stored[1]?.document.id).toBe(stored[0]?.document.id);
    const id = stored[0]?.document.id as string;
    const [{ n }] = (await t.services.db
      .select({ n: count() })
      .from(financeDocuments)
      .where(eq(financeDocuments.burrowId, TEST_BURROW_ID))) as [{ n: number }];
    expect(n).toBe(1);
    const detail = await call('GET', `/documents/${id}`);
    expect(detail.json()).toMatchObject({ document: { mediaType: 'application/pdf', size: bytes.length } });
    expect(
      detail
        .json()
        .sources.map((s: { name: string }) => s.name)
        .sort(),
    ).toEqual(['factuur (1).pdf', 'factuur.pdf']);
    const content = await call('GET', `/documents/${id}/content`);
    expect(content.json()).toMatchObject({ status: 'pending', pages: [] });
    const file = await financeDownloadable(t.services, access, id);
    expect(file).toMatchObject({ size: bytes.length, contentType: 'application/pdf', name: 'factuur.pdf' });
    const readable = await financeArchive(t.services).open(file.path);
    const back: Buffer[] = [];
    for await (const chunk of readable ?? []) back.push(chunk as Buffer);
    expect(Buffer.concat(back)).toEqual(bytes);
  });
});

describe('an upload stored', () => {
  it('answers that it is stored though tidying its partial file up fails afterwards', async () => {
    const bytes = Buffer.from('%PDF-1.7\nVoorbeeld B.V. invoice 2027-002\n%%EOF\n');
    const [burrow] = await t.services.db.select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
    if (!burrow || !person) throw new Error('seed');
    const reserved = await call('POST', '/document-uploads', { name: 'tidy.pdf', size: bytes.length });
    const target = await financeUploadTarget(
      t.services,
      { burrow, principal: person },
      reserved.json().upload.id,
      { size: bytes.length },
    );
    await writeFile(target.path, bytes);
    // A folder nobody may remove from: the partial file can't go once the document is stored.
    const dir = dirname(target.path);
    await chmod(dir, 0o500);
    try {
      const stored = await target.complete(undefined);
      expect(stored.document.id).toMatch(/^fdc_/);
      const [row] = await t.services.db
        .select({ id: financeDocuments.id })
        .from(financeDocuments)
        .where(eq(financeDocuments.id, stored.document.id));
      expect(row).toBeDefined();
    } finally {
      await chmod(dir, 0o700);
    }
  });
});

describe('what Finance signs', () => {
  it('puts ids, counts and versions in its events, never names, IBANs or amounts', async () => {
    const rows = await t.services.db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), like(events.type, 'finance.%')));
    expect(rows.length).toBeGreaterThan(5);
    const said = JSON.stringify(rows.map((r) => r.payload));
    for (const secret of [
      'Voorbeeld',
      'Example Trading',
      'NL91ABNA0417164300',
      'NL000099998B57',
      '12100',
      'Hosting',
    ])
      expect(said).not.toContain(secret);
  });
});
