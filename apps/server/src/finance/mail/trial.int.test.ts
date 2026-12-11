/**
 * A mailbox's test run against the fake Gmail (docs/architecture/finance.md, "Mail intake"): it reads the newest mail of
 * the folders asked the way the intake would and says per file what Finance would do (take it into its business, ask
 * which, leave it alone and why, see it has it, or not take it), and it keeps nothing. The assistant's test runs the
 * same. Owner only; root on the box lists the runs, starts one the same way and reads a file of one again through the
 * root socket. Needs Postgres: what it judges by is rows (the archive, suppliers, a private mark), and that it writes
 * none is counted in them.
 */
import { createHash } from 'node:crypto';
import { googleScopesFor } from '@whombat/core';
import { MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED } from '@whombat/core/finance';
import { and, count, eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../../channels/testing';
import { storeGoogleConnection } from '../../connectors/store';
import type { FakeGoogleWorkspace } from '../../connectors/workspace-fake';
import {
  burrows,
  connections,
  events,
  financeAdministrations,
  financeCounterparties,
  financeDocumentSources,
  financeDocuments,
  financeDossiers,
  financeMailItems,
  financeMailSources,
  principals,
} from '../../db/schema/index';
import { rootAnswer } from '../../managed/root-socket';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { READ_IN_THREAD } from '../../test/finance-read';
import { useTestServer } from '../../test/harness';
import { minimalPdf, minimalPdfPages } from '../../test/pdf';
import { FAKE_ACCESS_TOKEN, FAKE_REFRESH_TOKEN } from '../../test/personal';
import { sessionFor } from '../../test/tokens';
import { testMailbox } from '../assistant/mail-test';
import { readWaitingDocuments } from '../documents/process';
import { financeBurrowId, mailTrialSettingsFromSources } from '../root-reads';
import { FinanceMailIntake } from './intake';
import { financeMailTrialsFor } from './trial';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let member = '';
let fake: FakeGoogleWorkspace;
let connectionId = '';
let label = '';
let holding = '';

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const HOLDING = [
  'Voorbeeld Holding B.V.',
  'Voorbeeldstraat 1',
  '1234 AB Utrecht',
  'Uw btw-nummer: NL000099998B57',
];

/** A made-up supplier's invoice as PDF text, paid to the supplier's IBAN; `buyer` is the block under “Factuur aan:”. */
function bill(o: {
  number: string;
  supplier: string;
  iban: string;
  buyer?: string[];
  note?: string;
}): Buffer {
  return minimalPdfPages([
    [
      ...(o.note ? [o.note] : []),
      o.supplier,
      'Leveranciersweg 2',
      '4321 BA Leiden',
      ...(o.buyer ? ['Factuur aan:', ...o.buyer] : []),
      'Factuur',
      `Factuurnummer: ${o.number}`,
      'Factuurdatum: 12-01-2027',
    ],
    [
      'Btw 21% over EUR 100,00 EUR 21,00',
      'Totaal te betalen EUR 121,00',
      `Gelieve te betalen op ${o.iban} t.n.v. ${o.supplier}`,
    ],
  ]);
}
const VENDOR = { supplier: 'Vendor B.V.', iban: 'NL13 TEST 0123 4567 89' };
const ENERGY = { supplier: 'Energie Thuis B.V.', iban: 'NL62 TEST 0987 6543 21' };

function deliver(
  id: string,
  o: {
    labels: string[];
    hoursAgo: number;
    from?: string;
    file?: { name: string; bytes: Buffer; size?: number } | null;
  },
): void {
  fake.deliverMail(FAKE_ACCESS_TOKEN, {
    id,
    from: o.from ?? 'Billing <billing@vendor.example.com>',
    to: ['you@example.com'],
    subject: `Mail ${id}`,
    body: 'Attached.',
    date: new Date(Date.now() - o.hoursAgo * 3_600_000),
    labelIds: o.labels,
    messageId: `<${id}@example.com>`,
    attachments: o.file
      ? [
          {
            id: 'a1',
            name: o.file.name,
            mimeType: 'application/pdf',
            size: o.file.size ?? o.file.bytes.length,
            contentBase64: o.file.bytes.toString('base64'),
          },
        ]
      : [],
  });
}

/** Rows a test run must never write. */
async function rows(): Promise<number[]> {
  const db = t.services.db;
  return Promise.all(
    [
      financeDocuments,
      financeDocumentSources,
      financeDossiers,
      financeCounterparties,
      financeMailItems,
      events,
    ].map(async (table) => Number((await db.select({ n: count() }).from(table))[0]?.n ?? 0)),
  );
}

const labelBill = bill({ number: 'V-1', ...VENDOR, buyer: HOLDING });

beforeAll(async () => {
  // The box's test runs, made first here so the routes and the root socket read PDFs in this thread.
  financeMailTrialsFor(t.services, READ_IN_THREAD);
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  member = (await sessionFor(t.services, await addTestMember(t, 'Noor', 'work', IDS.mara))).cookie;
  const [mara] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  const conn = await storeGoogleConnection(t.services, {
    accountId: mara?.accountId ?? '',
    requested: ['mail'],
    tokens: {
      accessToken: FAKE_ACCESS_TOKEN,
      refreshToken: FAKE_REFRESH_TOKEN,
      expiresAt: new Date(Date.now() + 3_600_000),
      scopes: googleScopesFor(['mail']),
    },
    user: { sub: 'sub-mara', email: 'you@example.com', name: 'You' },
  });
  connectionId = conn.id;
  fake = t.services.google.workspace as FakeGoogleWorkspace;
  label = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Invoices');
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  await expect(financeBurrowId(t.services.db)).rejects.toMatchObject({ code: 'not_found' });
  const made = await call('POST', '/administrations', {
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
  });
  expect(made.statusCode, made.body).toBe(201);
  holding = made.json().administration.id;

  // Finance already reads a label of the mailbox: one invoice from Vendor is in, and the owner said Vendor's invoices
  // that name no business are private.
  const added = await call('PUT', '/mail-sources', {
    connectionId,
    folderId: label,
    folderName: 'x',
    administrationIds: [holding],
    activeFrom: new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10),
  });
  expect(added.statusCode, added.body).toBe(200);
  deliver('m-label', { labels: [label], hoursAgo: 200, file: { name: 'v-1.pdf', bytes: labelBill } });
  const intake = new FinanceMailIntake(t.services, { read: READ_IN_THREAD });
  for (let i = 0; i < 3; i++) await intake.syncSource(added.json().source.id);
  await t.services.background.settle();
  while ((await readWaitingDocuments(t.services, READ_IN_THREAD)).read > 0);
  const marked = await t.services.db
    .update(financeCounterparties)
    .set({ privateAt: new Date() })
    .where(eq(financeCounterparties.name, 'Vendor B.V.'))
    .returning({ id: financeCounterparties.id });
  expect(marked).toHaveLength(1);

  // The inbox, newest first.
  const school = 'School <office@school.example.com>';
  deliver('m-in', {
    labels: ['INBOX'],
    hoursAgo: 1,
    file: { name: 'in.pdf', bytes: bill({ number: 'E-1', ...ENERGY, buyer: HOLDING }) },
  });
  deliver('m-ask', {
    labels: ['INBOX'],
    hoursAgo: 2,
    file: { name: 'ask.pdf', bytes: bill({ number: 'E-2', ...ENERGY }) },
  });
  deliver('m-private', {
    labels: ['INBOX'],
    hoursAgo: 3,
    file: { name: 'private.pdf', bytes: bill({ number: 'V-2', ...VENDOR }) },
  });
  deliver('m-letter', {
    labels: ['INBOX'],
    hoursAgo: 4,
    from: school,
    file: {
      name: 'letter.pdf',
      bytes: minimalPdf(['School', 'Welcome to the new school year', 'Parents evening']),
    },
  });
  deliver('m-scan', {
    labels: ['INBOX'],
    hoursAgo: 5,
    from: school,
    file: { name: 'scan.pdf', bytes: Buffer.from('%PDF-1.4\n% a scan\n%%EOF\n') },
  });
  deliver('m-stored', { labels: ['INBOX'], hoursAgo: 6, file: { name: 'again.pdf', bytes: labelBill } });
  deliver('m-in-again', {
    labels: ['INBOX'],
    hoursAgo: 7,
    // The same invoice sent again as another file (a reminder): a copy of one the run would take in already.
    file: {
      name: 'in-again.pdf',
      bytes: bill({ number: 'E-1', ...ENERGY, buyer: HOLDING, note: 'Herinnering' }),
    },
  });
  deliver('m-big', {
    labels: ['INBOX'],
    hoursAgo: 8,
    file: { name: 'big.pdf', bytes: Buffer.from('%PDF-1.4'), size: 11 * 1024 * 1024 },
  });
  deliver('m-note', { labels: ['INBOX'], hoursAgo: 9, file: null });
});

describe('a mailbox’s test run', () => {
  it('says per file what Finance would do with the inbox, and keeps nothing', async () => {
    const before = await rows();
    const started = await call('POST', '/mail-sources/trials', {
      connectionId,
      folders: [{ folderId: MAIL_FOLDER_INBOX, administrationIds: [holding] }],
    });
    expect(started.statusCode, started.body).toBe(200);
    const trialId = started.json().trialId as string;
    await t.services.background.settle();

    const res = await call('GET', `/mail-sources/trials/${trialId}`);
    expect(res.statusCode, res.body).toBe(200);
    const trial = res.json().trial;
    // Every mail of the inbox (the fake mailbox has a few of its own), each read once.
    const inbox = fake
      .stateFor(FAKE_ACCESS_TOKEN)
      .messages.filter((m) => m.labelIds.includes('INBOX')).length;
    expect(trial).toMatchObject({ status: 'done', problem: null, mails: inbox, read: inbox });
    expect(trial.withoutDocuments).toBe(inbox - 9);
    const byFile = Object.fromEntries(
      (trial.items as { fileName: string; outcome: string; reason: string | null }[]).map((i) => [
        i.fileName,
        [i.outcome, i.reason],
      ]),
    );
    expect(byFile).toEqual({
      'in.pdf': ['in', null],
      'ask.pdf': ['ask', 'no_evidence'],
      'private.pdf': ['left_alone', 'private'],
      'letter.pdf': ['left_alone', 'not_invoice'],
      'scan.pdf': ['left_alone', 'no_text'],
      'again.pdf': ['known', 'same_file'],
      'in-again.pdf': ['known', 'same_invoice'],
      'big.pdf': ['not_taken', 'too_large'],
      // One of the fake mailbox's own, whose file the mailbox won't hand over.
      'invoice-1042.pdf': ['not_taken', 'refused'],
    });
    const first = trial.items[0];
    expect(first).toMatchObject({
      party: 'Energie Thuis B.V.',
      invoiceNumber: 'E-1',
      total: 12100,
      currency: 'EUR',
      administrationIds: [holding],
    });
    expect(trial.counts).toEqual({ in: 1, ask: 1, leftAlone: 3, known: 2, notTaken: 2 });

    // Nothing was stored, recorded or made: no document, supplier, dossier, message record or event.
    expect(await rows()).toEqual(before);
    // The mail itself is as it was: Finance never marks, moves or labels it.
    expect(fake.stateFor(FAKE_ACCESS_TOKEN).messages.find((m) => m.id === 'm-in')?.labelIds).toEqual([
      'INBOX',
    ]);

    // Stopping a run that ended keeps what it read.
    expect((await call('POST', `/mail-sources/trials/${trialId}/stop`)).statusCode).toBe(200);
    expect((await call('GET', `/mail-sources/trials/${trialId}`)).json().trial.status).toBe('done');
  });

  it('refuses another person’s session, an unknown mailbox, a folder that isn’t there and an unknown run', async () => {
    const body = { connectionId, folders: [{ folderId: MAIL_FOLDER_INBOX, administrationIds: [holding] }] };
    const refused = await call('POST', '/mail-sources/trials', body, member);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.details.code).toBe('owner_only');
    expect(
      (await call('POST', '/mail-sources/trials', { ...body, connectionId: 'con_nobody' })).statusCode,
    ).toBe(404);
    const noFolder = { connectionId, folders: [{ folderId: 'Label_none', administrationIds: [holding] }] };
    expect((await call('POST', '/mail-sources/trials', noFolder)).statusCode).toBe(404);
    const noBusiness = {
      connectionId,
      folders: [{ folderId: MAIL_FOLDER_INBOX, administrationIds: ['fad_nobody'] }],
    };
    expect((await call('POST', '/mail-sources/trials', noBusiness)).statusCode).toBe(404);
    expect((await call('GET', '/mail-sources/trials/fmt_nobody')).statusCode).toBe(404);
    expect((await call('POST', '/mail-sources/trials/fmt_nobody/stop')).statusCode).toBe(404);
  });

  it('lets the assistant test the folders Finance reads of the mailbox, with their businesses', async () => {
    const answer = await testMailbox(t.services, TEST_BURROW_ID, {});
    expect(answer).toMatchObject({
      mailbox: 'you@example.com',
      added: true,
      folders: ['Invoices'],
      businesses: [{ id: holding, name: 'Holding' }],
    });
    expect(answer.trial).toMatchObject({ status: 'done', mails: 1 });
    expect(answer.trial.items.map((i) => [i.outcome, i.reason])).toEqual([['known', 'same_file']]);
    await expect(testMailbox(t.services, TEST_BURROW_ID, { mailbox: 'nobody@example.com' })).rejects.toThrow(
      /you@example.com/,
    );
  });

  it('lets root on the box list the runs, start one the same way and read one of its files again', async () => {
    const before = await rows();
    const root = async <T = Record<string, unknown>>(method: string, path: string, body: unknown = {}) => {
      const answer = await rootAnswer(t.services, method, path, body);
      return answer as { status: number; body: T };
    };
    type Run = {
      burrowId: string;
      settings: unknown;
      trial: { status: string; items: { fileName: string }[] };
    };
    const settings = {
      connectionId,
      folders: [{ folderId: MAIL_FOLDER_INBOX, administrationIds: [holding] }],
    };
    const first = await root<{ trialId: string }>('POST', '/finance/mail-trials', settings);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    await t.services.background.settle();
    const listed = await root<{ trials: (Run & { id: string })[] }>('GET', '/finance/mail-trials');
    expect(listed.body.trials[0]).toMatchObject({
      id: first.body.trialId,
      burrowId: TEST_BURROW_ID,
      settings,
      trial: { status: 'done' },
    });

    // Again the same way: by the run's id, as the newest run, or with the folders Finance reads.
    const again = await root<{ trialId: string }>('POST', '/finance/mail-trials', {
      like: first.body.trialId,
    });
    const newest = await root<{ trialId: string }>('POST', '/finance/mail-trials', {});
    const saved = await root<{ trialId: string }>('POST', '/finance/mail-trials', { sources: true });
    await t.services.background.settle();
    const runOf = async (id: string) => (await root<Run>('GET', `/finance/mail-trials/${id}`)).body;
    expect((await runOf(again.body.trialId)).settings).toEqual(settings);
    expect((await runOf(newest.body.trialId)).settings).toEqual(settings);
    expect((await runOf(saved.body.trialId)).settings).toEqual({
      connectionId,
      folders: [{ folderId: label, administrationIds: [holding] }],
    });

    // A file read again: where it came from, what Finance reads from it and what it would do with it.
    const run = await runOf(again.body.trialId);
    const n = run.trial.items.findIndex((i) => i.fileName === 'ask.pdf');
    const path = `/finance/mail-trials/${again.body.trialId}/files/${n}`;
    const file = await root<{ read: { rows: string[] }; contentBase64?: string; file: { sha256: string } }>(
      'GET',
      path,
    );
    expect(file.status, JSON.stringify(file.body)).toBe(200);
    expect(file.body).toMatchObject({
      item: { fileName: 'ask.pdf', outcome: 'ask' },
      mail: { messageId: 'm-ask', folderId: MAIL_FOLDER_INBOX },
      file: { name: 'ask.pdf', mediaType: 'application/pdf' },
      read: { format: 'pdf', fields: { invoiceNumber: 'E-2' } },
      kind: 'purchase_invoice',
      routing: { decision: 'ask', reason: 'no_evidence' },
      leftAlone: null,
      businesses: [{ id: holding, name: 'Voorbeeld Holding B.V.' }],
    });
    expect(file.body.read.rows.join('\n')).toContain('E-2');
    expect(file.body.contentBase64).toBeUndefined();
    const withBytes = await root<{ contentBase64: string; file: { sha256: string } }>(
      'GET',
      `${path}?bytes=1`,
    );
    const sha256 = createHash('sha256')
      .update(Buffer.from(withBytes.body.contentBase64, 'base64'))
      .digest('hex');
    expect(sha256).toBe(file.body.file.sha256);

    // Unknown runs and files, and paths it doesn't have, are refused; nothing was written.
    expect((await root('GET', '/finance/mail-trials/fmt_nobody')).status).toBe(404);
    expect((await root('GET', `/finance/mail-trials/${again.body.trialId}/files/999`)).status).toBe(404);
    expect((await root('POST', '/finance/mail-trials', { like: 'fmt_nobody' })).status).toBe(404);
    expect((await root('GET', '/finance/documents')).status).toBe(404);
    expect(await rows()).toEqual(before);
  });

  it('lets root on the box let a business be found by its address, which a test run then goes by', async () => {
    const root = async <T = Record<string, unknown>>(method: string, path: string, body: unknown = {}) =>
      (await rootAnswer(t.services, method, path, body)) as { status: number; body: T };
    type Business = { id: string; matchByAddress: boolean; addresses: unknown[] };
    const home = { street: 'Thuisweg 7', postcode: '1000 AA', city: 'Amsterdam', country: 'NL' };
    const person = ['J. Jansen', 'Thuisweg 7', '1000 AA Amsterdam'];
    deliver('m-home', {
      labels: ['INBOX'],
      hoursAgo: 0.5,
      file: { name: 'home.pdf', bytes: bill({ number: 'E-3', ...ENERGY, buyer: person }) },
    });
    deliver('m-home-private', {
      labels: ['INBOX'],
      hoursAgo: 0.6,
      file: { name: 'home-private.pdf', bytes: bill({ number: 'V-3', ...VENDOR, buyer: person }) },
    });

    const listed = await root<{ businesses: Business[] }>('GET', '/finance/businesses');
    expect(listed.body.businesses).toEqual([expect.objectContaining({ id: holding, matchByAddress: false })]);
    const was = listed.body.businesses[0] as Business;
    const changed = await root<Business>('POST', `/finance/businesses/${holding}`, {
      matchByAddress: true,
      addresses: [...was.addresses, home],
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ matchByAddress: true, addresses: [was.addresses[0], home] });
    expect((await call('GET', `/administrations/${holding}`)).json().administration.matchByAddress).toBe(
      true,
    );

    // Sent to the home address without the business's name: in, for the business; from the supplier the owner called
    // private, still left alone.
    const started = await root<{ trialId: string }>('POST', '/finance/mail-trials', {
      connectionId,
      folders: [{ folderId: MAIL_FOLDER_INBOX, administrationIds: [holding] }],
    });
    await t.services.background.settle();
    type Run = { trial: { items: { fileName: string; outcome: string; administrationIds: string[] }[] } };
    const run = (await root<Run>('GET', `/finance/mail-trials/${started.body.trialId}`)).body;
    const item = (name: string) => run.trial.items.find((i) => i.fileName === name);
    expect(item('home.pdf')).toMatchObject({ outcome: 'in', administrationIds: [holding] });
    expect(item('home-private.pdf')).toMatchObject({ outcome: 'left_alone' });

    expect((await root('POST', `/finance/businesses/${holding}`, {})).status).toBe(400);
    expect((await root('POST', '/finance/businesses/fad_nobody', { matchByAddress: true })).status).toBe(404);
    expect((await root('DELETE', `/finance/businesses/${holding}`)).status).toBe(405);
    const back = await root<Business>('POST', `/finance/businesses/${holding}`, {
      matchByAddress: false,
      addresses: was.addresses,
    });
    expect(back.body).toMatchObject({ matchByAddress: false, addresses: was.addresses });

    // The KvK number the owner told support, as the business form saves it.
    const kvk = await root<Business>('POST', `/finance/businesses/${holding}`, {
      registrationId: '00009999',
    });
    expect(kvk.status, JSON.stringify(kvk.body)).toBe(200);
    expect((await call('GET', `/administrations/${holding}`)).json().administration.registrationId).toBe(
      '00009999',
    );
  });

  it('lets root on the box add a mail folder for Finance as the owner would, and switch it off', async () => {
    const root = async <T = Record<string, unknown>>(method: string, path: string, body: unknown = {}) =>
      (await rootAnswer(t.services, method, path, body)) as { status: number; body: T };
    type Source = {
      id: string;
      folderId: string;
      folderName: string;
      administrationIds: string[];
      enabled: boolean;
    };
    const settings = {
      connectionId,
      folderId: MAIL_FOLDER_RECEIVED,
      administrationIds: [holding],
      activeFrom: '2027-01-01',
    };
    const added = await root<{ source: Source }>('POST', '/finance/mail-sources', settings);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const source = added.body.source;
    expect(source).toMatchObject({
      folderId: MAIL_FOLDER_RECEIVED,
      administrationIds: [holding],
      enabled: true,
    });
    // The owner's own list shows it, named as the provider names the folder.
    const theirs = (await call('GET', '/mail-sources')).json().sources as Source[];
    expect(theirs.find((s) => s.id === source.id)).toMatchObject({ folderName: source.folderName });
    const listed = await root<{ sources: Source[] }>('GET', '/finance/mail-sources');
    expect(listed.body.sources.map((s) => s.id)).toContain(source.id);

    // Another mailbox, a folder the provider doesn't list or half a source is refused; nothing else was added.
    await expect(
      root('POST', '/finance/mail-sources', { ...settings, connectionId: 'con_nobody' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      root('POST', '/finance/mail-sources', { ...settings, folderId: 'Label_nobody' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect((await root('POST', '/finance/mail-sources', { connectionId })).status).toBe(400);
    expect((await root('DELETE', '/finance/mail-sources')).status).toBe(405);
    expect((await root('GET', `/finance/mail-sources/${source.id}`)).status).toBe(404);
    expect((await root<{ sources: Source[] }>('GET', '/finance/mail-sources')).body.sources).toHaveLength(
      listed.body.sources.length,
    );

    const off = await root<{ source: Source }>('POST', '/finance/mail-sources', {
      ...settings,
      id: source.id,
      enabled: false,
    });
    expect(off.body.source).toMatchObject({ id: source.id, enabled: false });
    expect((await call('DELETE', `/mail-sources/${source.id}`)).statusCode).toBe(200);
  });

  it('lets root on the box add a business as the owner would in the business form', async () => {
    const root = async <T = Record<string, unknown>>(method: string, path: string, body: unknown = {}) =>
      (await rootAnswer(t.services, method, path, body)) as { status: number; body: T };
    const facts = {
      name: 'Tweede',
      legalName: 'Tweede Voorbeeld',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: 'NL000099981B01',
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
      formKind: 'bv',
    };
    const added = await root<{ id: string; legalName: string }>('POST', '/finance/businesses', facts);
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const page = (await call('GET', `/administrations/${added.body.id}`)).json().administration;
    expect(page).toMatchObject({ legalName: 'Tweede Voorbeeld', legalForm: 'B.V.', vatId: 'NL000099981B01' });
    // Saved as the owner, through the commit pipeline.
    const [saved] = await t.services.db
      .select()
      .from(events)
      .where(
        and(
          eq(events.type, 'finance.administration_saved'),
          sql`${events.payload}->>'administrationId' = ${added.body.id}`,
        ),
      );
    expect(saved?.actorId).toBe(IDS.mara);
    expect((await root('POST', '/finance/businesses', { ...facts, name: undefined })).status).toBe(400);
    // A name another business has is refused as the form would refuse it.
    await expect(root('POST', '/finance/businesses', facts)).rejects.toMatchObject({
      message: expect.any(String),
    });

    // Root-socket reads preserve creation order and single-business lookup, while member access stays refused.
    const listed = await root<{ businesses: { id: string; name: string }[] }>('GET', '/finance/businesses');
    expect(listed.body.businesses.map((b) => b.id)).toEqual([holding, added.body.id]);
    const single = await root<{ id: string; name: string }>('GET', `/finance/businesses/${added.body.id}`);
    expect(single).toMatchObject({ status: 200, body: { id: added.body.id, name: 'Tweede' } });
    expect((await root('GET', '/finance/businesses/fad_nobody')).status).toBe(404);
    expect((await call('GET', '/administrations', undefined, member)).statusCode).toBe(403);
    expect((await call('POST', '/administrations', facts, member)).statusCode).toBe(403);
  });

  it('resolves Finance burrow and saved-source trial settings behind Finance, preserving ordering and error cases', async () => {
    // 2 burrows -> bad_request (0 burrows is verified in beforeAll before creating the first business).
    await expect(
      t.services.db.transaction(async (tx) => {
        const now = new Date('2027-01-01T10:00:00Z');
        await tx.insert(burrows).values({
          id: 'bur_other_fin',
          slug: 'other-fin',
          name: 'Other Finance Burrow',
        });
        await tx.insert(financeAdministrations).values({
          id: 'fad_other_burrow',
          burrowId: 'bur_other_fin',
          name: 'Other BV',
          legalName: 'Other BV',
          country: 'NL',
          baseCurrency: 'EUR',
          fiscalYearStartMonth: 1,
          startDate: '2027-01-01',
          vatPeriod: 'quarter',
          officialFiler: 'accountant',
          createdAt: now,
          updatedAt: now,
        });
        await financeBurrowId(tx);
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // `mailTrialSettingsFromSources`: skips disabled rows, picks the connection with most enabled folders, newest first.
    await expect(
      t.services.db.transaction(async (tx) => {
        const accountId = (await tx.select().from(principals).where(eq(principals.id, IDS.mara)))[0]
          ?.accountId as string;
        const secondConnId = 'con_second_fin';
        await tx.insert(connections).values({
          id: secondConnId,
          accountId,
          provider: 'microsoft',
          externalId: 'ms-second',
          email: 'second@example.com',
          services: ['mail'],
          refreshTokenEnc: 'enc-second',
        });
        const t1 = new Date('2027-01-01T10:00:00Z');
        const t2 = new Date('2027-01-01T11:00:00Z');
        const t3 = new Date('2027-01-01T12:00:00Z');
        await tx.insert(financeMailSources).values([
          {
            id: 'fms_disabled',
            burrowId: TEST_BURROW_ID,
            connectionId,
            provider: 'google',
            folderId: 'Label_disabled',
            folderName: 'Disabled',
            adminIds: [holding],
            activeFrom: '2027-01-01',
            enabled: false,
            createdAt: t3,
            updatedAt: t3,
          },
          {
            id: 'fms_second_older',
            burrowId: TEST_BURROW_ID,
            connectionId: secondConnId,
            provider: 'microsoft',
            folderId: 'Label_older',
            folderName: 'Older',
            adminIds: [holding],
            activeFrom: '2027-01-01',
            enabled: true,
            createdAt: t1,
            updatedAt: t1,
          },
          {
            id: 'fms_second_newer',
            burrowId: TEST_BURROW_ID,
            connectionId: secondConnId,
            provider: 'microsoft',
            folderId: 'Label_newer',
            folderName: 'Newer',
            adminIds: [holding],
            activeFrom: '2027-01-01',
            enabled: true,
            createdAt: t2,
            updatedAt: t2,
          },
        ]);
        const picked = await mailTrialSettingsFromSources(tx, TEST_BURROW_ID);
        expect(picked).toEqual({
          connectionId: secondConnId,
          folders: [
            { folderId: 'Label_newer', administrationIds: [holding] },
            { folderId: 'Label_older', administrationIds: [holding] },
          ],
        });
        await tx.update(financeMailSources).set({ enabled: false });
        await mailTrialSettingsFromSources(tx, TEST_BURROW_ID);
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});
