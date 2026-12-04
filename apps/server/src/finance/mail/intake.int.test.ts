/**
 * Finance's own mail intake against the fake Gmail (docs/architecture/finance.md, "Mail intake"): the owner picks a
 * label of their own mailbox; Finance stores the PDFs and XML files of mail in that label (with the source's
 * administrations for routing), and reads nothing outside it; a label put on after delivery is seen; a stop between
 * storing and moving on, and a history Gmail forgot, lose and double nothing; a failed read waits and a deleted message
 * is a visible gap; a backfill reaches older mail; Looks ahead leaves the label's mail out; members and admins are
 * refused. The inbox and all received mail can be sources too: Looks ahead then holds back inbox mail until Finance read
 * it, and gets back what had no invoice; what isn't an invoice there is never stored. An invoice the owner calls private
 * is put aside, and its supplier's next private ones are left alone until the owner reopens it. Needs Postgres: every step is a commit through the pipeline, and dedupe and
 * counts are rows.
 */
import { googleScopesFor, microsoftScopesFor } from '@whombat/core';
import { MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED } from '@whombat/core/finance';
import { and, count, eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { addTestMember } from '../../channels/testing';
import { readPdf } from '../../connectors/pdf-read';
import { storeGoogleConnection } from '../../connectors/store';
import { GoogleApiError } from '../../connectors/types';
import type { FakeGoogleWorkspace } from '../../connectors/workspace-fake';
import {
  events,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeMailItems,
  financeMailSources,
  principals,
} from '../../db/schema/index';
import { ApiError } from '../../lib/errors';
import { sweepMail } from '../../looks-ahead/mail';
import { IDS } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { minimalPdf, minimalPdfPages } from '../../test/pdf';
import { FAKE_ACCESS_TOKEN, FAKE_REFRESH_TOKEN } from '../../test/personal';
import { sessionFor } from '../../test/tokens';
import { financeArchive, onFinanceDocumentStored } from '../archive';
import { financeMailSetState } from '../commands/mail';
import { readStoredDocument, readWaitingDocuments } from '../documents/process';
import { FinanceMailIntake, financeMailIntakeFor } from './intake';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const DAY = 24 * 3_600_000;
let owner = '';
let member = '';
let admin = '';
let fake: FakeGoogleWorkspace;
let connectionId = '';
let accountId = '';
let label = '';
let administrationId = '';
let sourceId = '';
const activeFrom = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`).toString('base64');

/** A made-up supplier's invoice as PDF text: `buyer` is the block under “Factuur aan:”, paid to the supplier's IBAN. */
function bill(o: { number: string; supplier?: string; iban?: string; buyer?: string[] }): Buffer {
  const supplier = o.supplier ?? 'Vendor B.V.';
  const iban = o.iban ?? 'NL13 TEST 0123 4567 89';
  return minimalPdfPages([
    [
      supplier,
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
      `Gelieve te betalen op ${iban} t.n.v. ${supplier}`,
    ],
  ]);
}
const TO_HOLDING = [
  'Voorbeeld Holding B.V.',
  'Voorbeeldstraat 1',
  '1234 AB Utrecht',
  'Uw btw-nummer: NL000099998B57',
];

function deliver(
  id: string,
  options: {
    labels: string[];
    attachments?: boolean;
    date?: Date;
    messageId?: string;
    pdfText?: string;
    /** A real PDF's bytes instead of the stand-in. */
    pdfBytes?: Buffer;
    from?: string;
  },
): void {
  fake.deliverMail(FAKE_ACCESS_TOKEN, {
    id,
    from: options.from ?? 'Acme Supplies B.V. <billing@example.com>',
    to: ['you@example.com'],
    subject: `Invoice ${id}`,
    body: 'Attached.',
    date: options.date ?? new Date(Date.now() - 3_600_000),
    labelIds: options.labels,
    messageId: options.messageId ?? `<${id}@example.com>`,
    attachments:
      options.attachments === false
        ? []
        : [
            {
              id: 'a1',
              name: `${id}.pdf`,
              mimeType: 'application/pdf',
              size: 40,
              contentBase64: options.pdfBytes
                ? options.pdfBytes.toString('base64')
                : pdf(options.pdfText ?? id),
            },
            { id: 'a2', name: 'logo.png', mimeType: 'image/png', size: 4, contentBase64: 'iVBORw==' },
          ],
  });
}

/** Reads the source until it has nothing more to do (each run reads a few pages at most). */
async function readMail(): Promise<void> {
  for (let i = 0; i < 4; i++) await financeMailIntakeFor(t.services).syncSource(sourceId);
  await t.services.background.settle();
}

/** Reads every source (the inbox and all received mail too, once added), then each stored document into a dossier. */
async function readAllSources(): Promise<void> {
  for (let i = 0; i < 4; i++) await financeMailIntakeFor(t.services).pollOnce();
  await t.services.background.settle();
  while ((await readWaitingDocuments(t.services)).read > 0);
}

/** How many documents Finance stored from a message, over every source. */
async function storedFrom(messageId: string): Promise<number> {
  const [row] = await t.services.db
    .select({ n: count() })
    .from(financeDocumentSources)
    .where(sql`${financeDocumentSources.sourceRef}->>'messageId' = ${messageId}`);
  return row?.n ?? 0;
}

/** What each source's record says of a message. */
async function statusesOf(messageId: string): Promise<string[]> {
  const rows = await t.services.db
    .select({ status: financeMailItems.status })
    .from(financeMailItems)
    .where(eq(financeMailItems.messageId, messageId));
  return [...new Set(rows.map((r) => r.status))];
}

/** The dossier a message's document went into. */
async function dossierOf(messageId: string) {
  const [row] = await t.services.db
    .select({ dossier: financeDossiers })
    .from(financeDocumentSources)
    .innerJoin(
      financeDossierDocuments,
      eq(financeDossierDocuments.documentId, financeDocumentSources.documentId),
    )
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
    .where(sql`${financeDocumentSources.sourceRef}->>'messageId' = ${messageId}`);
  return row?.dossier;
}

/** The mail Looks ahead takes now. */
async function sweep(): Promise<string[]> {
  return (
    await sweepMail(
      t.services,
      [{ connectionId, accountId, provider: 'google', email: 'you@example.com' }],
      new Date(),
      true,
    )
  ).mails.map((m) => m.message.id);
}

async function mailSources(): Promise<(typeof financeDocumentSources.$inferSelect)[]> {
  return t.services.db.select().from(financeDocumentSources).where(eq(financeDocumentSources.source, 'mail'));
}

async function item(messageId: string) {
  const [row] = await t.services.db
    .select()
    .from(financeMailItems)
    .where(and(eq(financeMailItems.sourceId, sourceId), eq(financeMailItems.messageId, messageId)));
  return row;
}

const opened = () => fake.stateFor(FAKE_ACCESS_TOKEN).opened;

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const memberId = await addTestMember(t, 'Noor', 'work', IDS.mara);
  const adminId = await addTestMember(t, 'Ada', 'work', IDS.mara);
  await t.services.db.update(principals).set({ memberRole: 'admin' }).where(eq(principals.id, adminId));
  member = (await sessionFor(t.services, memberId)).cookie;
  admin = (await sessionFor(t.services, adminId)).cookie;
  const [mara] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  accountId = mara?.accountId ?? '';
  const conn = await storeGoogleConnection(t.services, {
    accountId,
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
  administrationId = made.json().administration.id;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('choosing a folder', () => {
  it('lists the inbox, all received mail and the owner’s own labels, and refuses members, admins and unknown connections', async () => {
    const res = await call('GET', `/mail-sources/folders?connectionId=${connectionId}`);
    expect(res.statusCode, res.body).toBe(200);
    const folders = res.json().folders as { id: string; name: string }[];
    expect(folders.slice(0, 2).map((f) => f.id)).toEqual([MAIL_FOLDER_INBOX, MAIL_FOLDER_RECEIVED]);
    expect(folders).toContainEqual({ id: label, name: 'Invoices' });
    expect(folders.map((f) => f.id)).not.toContain('SENT');
    for (const who of [member, admin]) {
      for (const [method, path, body] of [
        ['GET', '/mail-sources'],
        ['GET', `/mail-sources/folders?connectionId=${connectionId}`],
        [
          'PUT',
          '/mail-sources',
          {
            connectionId,
            folderId: label,
            folderName: 'x',
            administrationIds: [administrationId],
            activeFrom,
          },
        ],
      ] as const) {
        const refused = await call(method, path, body, who);
        expect(refused.statusCode, `${method} ${path}`).toBe(403);
        expect(refused.json().error.details.code).toBe('owner_only');
      }
    }
    expect((await call('GET', '/mail-sources/folders?connectionId=con_nobody')).statusCode).toBe(404);
  });

  it('says Outlook can’t be read this way yet', async () => {
    const outlook = await storeGoogleConnection(t.services, {
      accountId,
      provider: 'microsoft',
      requested: ['mail'],
      tokens: {
        accessToken: 'outlook-access',
        refreshToken: 'outlook-refresh',
        expiresAt: new Date(Date.now() + 3_600_000),
        scopes: microsoftScopesFor(['mail']),
      },
      user: { sub: 'sub-mara-outlook', email: 'you@example.com', name: 'You' },
    });
    const res = await call('GET', `/mail-sources/folders?connectionId=${outlook.id}`);
    expect(res.statusCode).toBe(501);
    expect(res.json().error.details).toMatchObject({ code: 'not_built', provider: 'microsoft' });
  });

  it('adds a source with the label’s own name', async () => {
    const res = await call('PUT', '/mail-sources', {
      connectionId,
      folderId: label,
      folderName: 'Typed by the app',
      administrationIds: [administrationId],
      activeFrom,
    });
    expect(res.statusCode, res.body).toBe(200);
    const source = res.json().source;
    expect(source).toMatchObject({
      provider: 'google',
      folderId: label,
      folderName: 'Invoices',
      enabled: true,
    });
    sourceId = source.id;
    const missing = await call('PUT', '/mail-sources', {
      connectionId,
      folderId: 'Label_none',
      folderName: 'Nope',
      administrationIds: [administrationId],
      activeFrom,
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe('reading the label', () => {
  it('stores the PDFs of mail in the label with its administrations, and reads nothing outside it', async () => {
    deliver('m-in', { labels: ['INBOX', label] });
    deliver('m-out', { labels: ['INBOX'] });
    deliver('m-plain', { labels: [label], attachments: false });
    await readMail();
    const sources = await mailSources();
    expect(sources).toHaveLength(1);
    expect(sources[0]?.sourceRef).toMatchObject({
      mailSourceId: sourceId,
      connectionId,
      folderId: label,
      messageId: 'm-in',
      attachmentId: 'a1',
      adminIds: [administrationId],
    });
    const [doc] = await t.services.db
      .select()
      .from(financeDocuments)
      .where(eq(financeDocuments.id, sources[0]?.documentId ?? ''));
    expect(doc?.mediaType).toBe('application/pdf');
    expect(await financeArchive(t.services).size(doc?.path ?? '')).toBeGreaterThan(0);
    expect((await item('m-in'))?.status).toBe('stored');
    expect((await item('m-plain'))?.status).toBe('no_documents');
    expect(await item('m-out')).toBeUndefined();
    expect(opened()).not.toContain('m-out');
    const list = (await call('GET', '/mail-sources')).json().sources;
    expect(list).toMatchObject([{ id: sourceId, counts: { stored: 1, waiting: 0 }, problem: null }]);
    expect(list[0].lastSuccessAt).not.toBeNull();
  });

  it('picks up a label put on after the mail arrived', async () => {
    deliver('m-later', { labels: ['INBOX'] });
    await readMail();
    expect(await item('m-later')).toBeUndefined();
    expect(opened()).not.toContain('m-later');
    fake.addLabel(FAKE_ACCESS_TOKEN, 'm-later', label);
    await readMail();
    expect((await item('m-later'))?.status).toBe('stored');
  });

  it('loses and doubles nothing when it stops between storing a message and moving on', async () => {
    deliver('m-crash', { labels: [label] });
    const before = (await mailSources()).length;
    const commit = t.services.pipeline.commit.bind(t.services.pipeline);
    let stopped = false;
    vi.spyOn(t.services.pipeline, 'commit').mockImplementation(async (command, input, options) => {
      if (command === financeMailSetState && !stopped && (input as { cursor?: unknown }).cursor) {
        stopped = true;
        throw new Error('the box stopped');
      }
      return commit(command as never, input, options);
    });
    await financeMailIntakeFor(t.services).syncSource(sourceId);
    expect(stopped).toBe(true);
    expect((await item('m-crash'))?.status).toBe('stored');
    vi.restoreAllMocks();
    const seen = opened().filter((id) => id === 'm-crash').length;
    await readMail();
    // The place in the label didn't move: the message came again, and its record said it was done.
    expect(opened().filter((id) => id === 'm-crash').length).toBeGreaterThan(seen);
    const after = await mailSources();
    expect(after).toHaveLength(before + 1);
    expect(after.filter((s) => s.sourceRef.messageId === 'm-crash')).toHaveLength(1);
    const list = (await call('GET', '/mail-sources')).json().sources;
    expect(list[0].problem).toBeNull();
  });

  it('looks through the label again when Gmail forgot the history, and stores nothing twice', async () => {
    const before = (await mailSources()).length;
    deliver('m-reset', { labels: [label] });
    // The history that told of it is lost with the feed: only a new look through the label finds it.
    const state = fake.stateFor(FAKE_ACCESS_TOKEN);
    state.labelLog = state.labelLog.filter((e) => e.messageId !== 'm-reset');
    await readMail();
    expect(await item('m-reset')).toBeUndefined();
    state.expireNextCursor = true;
    await readMail();
    const after = await mailSources();
    expect(after).toHaveLength(before + 1);
    expect(after.filter((s) => s.sourceRef.messageId === 'm-reset')).toHaveLength(1);
    const [row] = await t.services.db
      .select()
      .from(financeMailSources)
      .where(eq(financeMailSources.id, sourceId));
    expect(row?.cursor).toMatchObject({ scan: null });
  });

  it('matches a message the folder gave under another id to what it stored already', async () => {
    const before = (await mailSources()).length;
    deliver('m-renumbered', { labels: [label], messageId: '<m-in@example.com>', pdfText: 'm-in' });
    await readMail();
    expect((await item('m-renumbered'))?.status).toBe('stored');
    expect(await mailSources()).toHaveLength(before);
  });

  it('stores the new file of a message sent again under its Message-ID with another attachment', async () => {
    const [first] = (await mailSources()).filter((s) => s.sourceRef.messageId === 'm-in');
    deliver('m-corrected', { labels: [label], messageId: '<m-in@example.com>', pdfText: 'm-in corrected' });
    await readMail();
    const corrected = await item('m-corrected');
    expect(corrected?.status).toBe('stored');
    expect(corrected?.documentIds).toHaveLength(1);
    expect(corrected?.documentIds).not.toContain(first?.documentId);
    expect((await mailSources()).filter((s) => s.sourceRef.messageId === 'm-corrected')).toHaveLength(1);
  });

  it('tries a failed read again later, and marks a message deleted meanwhile as gone', async () => {
    deliver('m-flaky', { labels: [label] });
    vi.spyOn(fake, 'mailAttachment').mockRejectedValueOnce(new Error('connection reset'));
    await readMail();
    const failed = await item('m-flaky');
    expect(failed).toMatchObject({ status: 'retry', attempts: 1 });
    expect((failed?.nextAttemptAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(4 * 60_000);
    expect((await call('GET', '/mail-sources')).json().sources[0].counts.waiting).toBe(1);
    fake.deleteMail(FAKE_ACCESS_TOKEN, 'm-flaky');
    const later = new Date(Date.now() + 10 * 60_000);
    vi.spyOn(t.services, 'clock').mockImplementation(() => later);
    await readMail();
    expect((await item('m-flaky'))?.status).toBe('gone');
    // The gap stays in the counts the owner sees until they say they dealt with it.
    const [gap] = (await call('GET', '/mail-sources')).json().sources;
    expect(gap.counts).toMatchObject({ waiting: 0, gone: 1 });
    const cleared = await call('PUT', '/mail-sources', {
      id: sourceId,
      connectionId,
      folderId: label,
      folderName: gap.folderName,
      administrationIds: gap.administrationIds,
      activeFrom: gap.activeFrom,
      enabled: true,
      forgetGone: true,
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json().source.counts.gone).toBe(0);
    expect(await item('m-flaky')).toBeUndefined();
  });

  it('waits while Gmail asks to slow down, and goes on from the same message when it keeps asking', async () => {
    const waits: number[] = [];
    const intake = new FinanceMailIntake(t.services, {
      busyWaitsMs: [5, 5],
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const busy = () => new GoogleApiError(429, 'Too many requests', 'rate_limited');
    const problem = async () => (await call('GET', '/mail-sources')).json().sources[0].problem;
    deliver('m-slow', { labels: [label] });
    vi.spyOn(fake, 'mailAttachment').mockRejectedValueOnce(busy());
    await intake.syncSource(sourceId);
    expect(waits).toEqual([5]);
    expect(await item('m-slow')).toMatchObject({ status: 'stored', attempts: 0 });

    // Busy through every wait: the run stops before the message, which stays to do, and the source shows nothing.
    deliver('m-slower', { labels: [label] });
    const refusing = vi.spyOn(fake, 'mailAttachment').mockRejectedValue(busy());
    await intake.syncSource(sourceId);
    expect(await item('m-slower')).toBeUndefined();
    expect(await problem()).toBeNull();

    // Still busy half an hour later: now the source says the mailbox couldn't be reached.
    const later = new Date(Date.now() + 31 * 60_000);
    vi.spyOn(t.services, 'clock').mockImplementation(() => later);
    await intake.syncSource(sourceId);
    expect(await item('m-slower')).toBeUndefined();
    expect(await problem()).toBe('unavailable');

    refusing.mockRestore();
    await intake.syncSource(sourceId);
    expect(await item('m-slower')).toMatchObject({ status: 'stored', attempts: 0 });
    expect(await problem()).toBeNull();

    // A fault of Gmail's own that outlasts the waits is that message's failed read: the folder goes on.
    deliver('m-fault', { labels: [label] });
    vi.spyOn(fake, 'mailAttachment').mockRejectedValue(new GoogleApiError(503, 'Backend error', 'other'));
    await intake.syncSource(sourceId);
    expect(await item('m-fault')).toMatchObject({ status: 'retry', attempts: 1 });
  });

  it('buys a new sign-in once when Google refuses the one a long read started with', async () => {
    deliver('m-signed-out', { labels: [label] });
    vi.spyOn(fake, 'mailAttachment').mockRejectedValueOnce(
      new GoogleApiError(401, 'Invalid credentials', 'unauthorized'),
    );
    const signIn = vi.spyOn(t.services.google.tokens, 'accessFor');
    await financeMailIntakeFor(t.services).syncSource(sourceId);
    expect(await item('m-signed-out')).toMatchObject({ status: 'stored', attempts: 0 });
    expect(signIn).toHaveBeenCalledWith(accountId, 'google', { forceRefresh: true });
  });

  it('stores at most 50 documents of one message and goes on with the folder', async () => {
    const many = Array.from({ length: 52 }, (_, i) => ({
      id: `p${i}`,
      name: `part-${i}.pdf`,
      mimeType: 'application/pdf',
      size: 40,
      contentBase64: pdf(`m-many part ${i}`),
    }));
    fake.deliverMail(FAKE_ACCESS_TOKEN, {
      id: 'm-many',
      from: 'Acme Supplies B.V. <billing@example.com>',
      to: ['you@example.com'],
      subject: 'Invoices',
      body: 'Attached.',
      date: new Date(Date.now() - 3_600_000),
      labelIds: [label],
      messageId: '<m-many@example.com>',
      attachments: many,
    });
    deliver('m-after-many', { labels: [label] });
    await readMail();
    expect(await item('m-many')).toMatchObject({ status: 'stored' });
    expect((await item('m-many'))?.documentIds).toHaveLength(50);
    expect((await item('m-after-many'))?.status).toBe('stored');
    expect((await call('GET', '/mail-sources')).json().sources[0].problem).toBeNull();
  });

  it('shows a message whose files couldn’t be taken as a gap, not as mail without invoices', async () => {
    const one = (id: string, size: number) =>
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id,
        from: 'Acme Supplies B.V. <billing@example.com>',
        to: ['you@example.com'],
        subject: `Invoice ${id}`,
        body: 'Attached.',
        date: new Date(Date.now() - 3_600_000),
        labelIds: [label],
        messageId: `<${id}@example.com>`,
        attachments: [
          { id: 'a1', name: `${id}.pdf`, mimeType: 'application/pdf', size, contentBase64: pdf(id) },
        ],
      });
    one('m-huge', 11 * 1024 * 1024);
    one('m-refused', 40);
    const read = fake.mailAttachment.bind(fake);
    vi.spyOn(fake, 'mailAttachment').mockImplementation(async (token, ref) => {
      if (ref.messageId === 'm-refused') throw new ApiError('bad_request', 'Nothing to download.');
      return read(token, ref);
    });
    const [before] = (await call('GET', '/mail-sources')).json().sources;
    await readMail();
    vi.restoreAllMocks();
    expect(await item('m-huge')).toMatchObject({ status: 'skipped', documentIds: [] });
    expect(await item('m-refused')).toMatchObject({ status: 'skipped', documentIds: [] });
    const [after] = (await call('GET', '/mail-sources')).json().sources;
    expect(after.counts.gone).toBe((before.counts.gone ?? 0) + 2);
  });

  it('counts an empty attachment, or one gone from a message that is still there, as a file it couldn’t take', async () => {
    const one = (id: string, contentBase64: string) =>
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id,
        from: 'Acme Supplies B.V. <billing@example.com>',
        to: ['you@example.com'],
        subject: `Invoice ${id}`,
        body: 'Attached.',
        date: new Date(Date.now() - 3_600_000),
        labelIds: [label],
        messageId: `<${id}@example.com>`,
        attachments: [{ id: 'a1', name: `${id}.pdf`, mimeType: 'application/pdf', size: 40, contentBase64 }],
      });
    one('m-empty', '');
    one('m-missing', pdf('m-missing'));
    const read = fake.mailAttachment.bind(fake);
    vi.spyOn(fake, 'mailAttachment').mockImplementation(async (token, ref) => {
      if (ref.messageId === 'm-missing') throw new ApiError('not_found', 'No such attachment.');
      return read(token, ref);
    });
    const [before] = (await call('GET', '/mail-sources')).json().sources;
    await readMail();
    vi.restoreAllMocks();
    expect(await item('m-empty')).toMatchObject({ status: 'skipped', documentIds: [] });
    expect(await item('m-missing')).toMatchObject({ status: 'skipped', documentIds: [] });
    const [after] = (await call('GET', '/mail-sources')).json().sources;
    expect(after.counts.gone).toBe((before.counts.gone ?? 0) + 2);
  });

  it('backfills older mail back to a day', async () => {
    deliver('m-old', { labels: [label], date: new Date(Date.now() - 60 * DAY) });
    await readMail();
    expect(await item('m-old')).toBeUndefined();
    const from = new Date(Date.now() - 90 * DAY).toISOString().slice(0, 10);
    const res = await call('POST', `/mail-sources/${sourceId}/backfill`, { from });
    expect(res.statusCode, res.body).toBe(200);
    // The apps say Finance is reading older mail until the look reaches the day.
    const reading = async () =>
      (await call('GET', '/mail-sources')).json().sources.find((s: { id: string }) => s.id === sourceId)
        ?.reading;
    expect(await reading()).toEqual({ reachedAt: null });
    await readMail();
    expect((await item('m-old'))?.status).toBe('stored');
    expect(await reading()).toBeNull();
  });

  it('signs events with ids and counts only', async () => {
    const rows = await t.services.db.select().from(events).where(eq(events.type, 'finance.mail_stored'));
    expect(rows.length).toBeGreaterThan(0);
    for (const e of rows)
      expect(Object.keys(e.payload).sort()).toEqual(['attempts', 'documents', 'mailSourceId', 'status']);
  });
});

describe('around the intake', () => {
  it('Looks ahead leaves out mail in a Finance label', async () => {
    deliver('m-ahead-invoice', { labels: ['INBOX', label] });
    deliver('m-ahead-news', { labels: ['INBOX'] });
    const sweep = await sweepMail(
      t.services,
      [{ connectionId, accountId, provider: 'google', email: 'you@example.com' }],
      new Date(),
      true,
    );
    const ids = sweep.mails.map((m) => m.message.id);
    expect(ids).toContain('m-ahead-news');
    expect(ids).not.toContain('m-ahead-invoice');
  });

  it('reads nothing while Finance is off', async () => {
    expect((await call('PUT', '/enabled', { enabled: false })).statusCode).toBe(200);
    deliver('m-off', { labels: [label] });
    await readMail();
    expect(await item('m-off')).toBeUndefined();
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    await readMail();
    expect((await item('m-off'))?.status).toBe('stored');
  });

  it('forgets the old folder’s messages when a source moves to another folder', async () => {
    const [before] = (await call('GET', '/mail-sources')).json().sources;
    expect(before.counts.stored).toBeGreaterThan(0);
    const other = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills');
    const moved = await call('PUT', '/mail-sources', {
      id: sourceId,
      connectionId,
      folderId: other,
      folderName: 'Bills',
      administrationIds: [administrationId],
      activeFrom,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().source.counts).toMatchObject({ stored: 0, waiting: 0, gone: 0 });
    const [items] = await t.services.db
      .select({ n: count() })
      .from(financeMailItems)
      .where(eq(financeMailItems.sourceId, sourceId));
    expect(items?.n).toBe(0);
  });

  it('records nothing a read brought in after the source moved or was switched off meanwhile', async () => {
    const [now] = (await call('GET', '/mail-sources')).json().sources;
    const save = (over: { folderId: string; folderName: string; enabled: boolean }) =>
      call('PUT', '/mail-sources', {
        id: sourceId,
        connectionId,
        administrationIds: [administrationId],
        activeFrom,
        ...over,
      });
    /** The owner's change lands while the intake is reading the message's attachment. */
    const duringRead = (change: () => Promise<unknown>) => {
      const read = fake.mailAttachment.bind(fake);
      vi.spyOn(fake, 'mailAttachment').mockImplementationOnce(async (...args) => {
        await change();
        return read(...args);
      });
    };
    const fromMessage = async (messageId: string) =>
      (await mailSources()).filter((s) => s.sourceRef.messageId === messageId);

    deliver('m-moving', { labels: [now.folderId] });
    const receipts = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Receipts');
    duringRead(() => save({ folderId: receipts, folderName: 'Receipts', enabled: true }));
    await financeMailIntakeFor(t.services).syncSource(sourceId);
    vi.restoreAllMocks();
    expect(await item('m-moving')).toBeUndefined();
    expect(await fromMessage('m-moving')).toEqual([]);

    deliver('m-paused', { labels: [receipts] });
    duringRead(() => save({ folderId: receipts, folderName: 'Receipts', enabled: false }));
    await financeMailIntakeFor(t.services).syncSource(sourceId);
    vi.restoreAllMocks();
    expect(await item('m-paused')).toBeUndefined();
    // Switched on again, the message is read as it should be.
    expect((await save({ folderId: receipts, folderName: 'Receipts', enabled: true })).statusCode).toBe(200);
    await readMail();
    expect((await item('m-paused'))?.status).toBe('stored');
    expect((await fromMessage('m-paused')).map((s) => s.sourceRef.folderId)).toEqual([receipts]);
  });

  it('records nothing a read brought in under settings the owner changed meanwhile, even moved away and back', async () => {
    const [now] = (await call('GET', '/mail-sources')).json().sources;
    const save = (over: Record<string, unknown>) =>
      call('PUT', '/mail-sources', {
        id: sourceId,
        connectionId,
        administrationIds: [administrationId],
        activeFrom,
        folderId: now.folderId,
        folderName: now.folderName,
        enabled: true,
        ...over,
      });
    const duringRead = (change: () => Promise<unknown>) => {
      const read = fake.mailAttachment.bind(fake);
      vi.spyOn(fake, 'mailAttachment').mockImplementationOnce(async (...args) => {
        await change();
        return read(...args);
      });
    };
    // Another start day, in the same folder.
    deliver('m-restarted', { labels: [now.folderId] });
    const earlier = new Date(Date.now() - 40 * DAY).toISOString().slice(0, 10);
    duringRead(() => save({ activeFrom: earlier }));
    await financeMailIntakeFor(t.services).syncSource(sourceId);
    vi.restoreAllMocks();
    expect(await item('m-restarted')).toBeUndefined();
    // To another folder and back while the message is read: the same folder, but not the same reading.
    deliver('m-back', { labels: [now.folderId] });
    const elsewhere = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Elsewhere');
    duringRead(async () => {
      await save({ folderId: elsewhere, folderName: 'Elsewhere' });
      await save({});
    });
    await financeMailIntakeFor(t.services).syncSource(sourceId);
    vi.restoreAllMocks();
    expect(await item('m-back')).toBeUndefined();
    await readMail();
    expect((await item('m-restarted'))?.status).toBe('stored');
    expect((await item('m-back'))?.status).toBe('stored');
  });

  it('removes a source and keeps its documents', async () => {
    const docs = await t.services.db.select({ n: count() }).from(financeDocuments);
    const res = await call('DELETE', `/mail-sources/${sourceId}`);
    expect(res.statusCode, res.body).toBe(200);
    expect((await call('GET', '/mail-sources')).json().sources).toEqual([]);
    const [items] = await t.services.db
      .select({ n: count() })
      .from(financeMailItems)
      .where(eq(financeMailItems.sourceId, sourceId));
    expect(items?.n).toBe(0);
    expect(await t.services.db.select({ n: count() }).from(financeDocuments)).toEqual(docs);
  });
});

describe('the inbox as a source', () => {
  it('reads the inbox, and Looks ahead holds back its mail until Finance read it', async () => {
    const added = await call('PUT', '/mail-sources', {
      connectionId,
      folderId: MAIL_FOLDER_INBOX,
      folderName: 'Typed by the app',
      administrationIds: [administrationId],
      activeFrom,
    });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.json().source).toMatchObject({ folderId: MAIL_FOLDER_INBOX, folderName: 'Inbox' });
    const inboxId = added.json().source.id as string;
    deliver('m-inbox-invoice', { labels: ['INBOX'], pdfBytes: bill({ number: 'IN-1' }) });
    deliver('m-inbox-note', { labels: ['INBOX'], attachments: false });

    // Not read by Finance yet: neither goes to Looks ahead.
    const before = await sweep();
    expect(before).not.toContain('m-inbox-invoice');
    expect(before).not.toContain('m-inbox-note');

    for (let i = 0; i < 4; i++) await financeMailIntakeFor(t.services).syncSource(inboxId);
    await t.services.background.settle();
    const status = async (messageId: string) =>
      (
        await t.services.db
          .select({ status: financeMailItems.status })
          .from(financeMailItems)
          .where(and(eq(financeMailItems.sourceId, inboxId), eq(financeMailItems.messageId, messageId)))
      )[0]?.status;
    expect(await status('m-inbox-invoice')).toBe('stored');
    expect(await status('m-inbox-note')).toBe('no_documents');

    // Looks ahead finds Finance's records under its own ids: the note comes back, the invoice stays Finance's.
    const after = await sweep();
    expect(after).toContain('m-inbox-note');
    expect(after).not.toContain('m-inbox-invoice');
  });

  it('takes all received mail as a source', async () => {
    const res = await call('PUT', '/mail-sources', {
      connectionId,
      folderId: MAIL_FOLDER_RECEIVED,
      folderName: 'Typed by the app',
      administrationIds: [administrationId],
      activeFrom,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().source).toMatchObject({ folderId: MAIL_FOLDER_RECEIVED });
    const receivedId = res.json().source.id as string;
    deliver('m-archived', { labels: ['CATEGORY_UPDATES'] });
    deliver('m-sent', { labels: ['SENT'] });
    for (let i = 0; i < 4; i++) await financeMailIntakeFor(t.services).syncSource(receivedId);
    await t.services.background.settle();
    const rows = await t.services.db
      .select({ messageId: financeMailItems.messageId })
      .from(financeMailItems)
      .where(eq(financeMailItems.sourceId, receivedId));
    const ids = rows.map((r) => r.messageId);
    expect(ids).toContain('m-archived');
    expect(ids).toContain('m-inbox-invoice');
    expect(ids).not.toContain('m-sent');
  });
  it('leaves alone what doesn’t read like an invoice, and its mail is Looks ahead’s', async () => {
    const school = 'Hondsrug College <office@school.example.com>';
    const vendor = 'Vendor <bills@vendor.example.com>';
    deliver('m-letter', {
      labels: ['INBOX'],
      from: school,
      pdfBytes: minimalPdf([
        'Hondsrug College',
        'Welcome to the new school year',
        'Parents evening on 14 January',
      ]),
    });
    deliver('m-bill', { labels: ['INBOX'], from: vendor, pdfBytes: bill({ number: '2027-118' }) });
    deliver('m-scan', { labels: ['INBOX'], from: school });
    await readAllSources();

    // Nothing of the letter or the scan is stored: their mail has no documents for Finance.
    expect(await storedFrom('m-letter')).toBe(0);
    expect(await storedFrom('m-scan')).toBe(0);
    expect(await statusesOf('m-letter')).toEqual(['no_documents']);
    const kept = await dossierOf('m-bill');
    expect(kept?.setAsideAt).toBeNull();
    expect(kept?.status).not.toBe('not_invoice');

    // Its mail is Looks ahead's; the invoice stays Finance's.
    const swept = await sweep();
    expect(swept).toContain('m-letter');
    expect(swept).toContain('m-scan');
    expect(swept).not.toContain('m-bill');

    // Terms from a sender Finance knows are no invoice either; a scan from that sender can't tell, so it is kept.
    deliver('m-terms', {
      labels: ['INBOX'],
      from: vendor,
      pdfBytes: minimalPdf(['Vendor', 'Algemene voorwaarden', 'Artikel 1. Toepasselijkheid']),
    });
    deliver('m-scan-vendor', { labels: ['INBOX'], from: vendor });
    await readAllSources();
    expect(await storedFrom('m-terms')).toBe(0);
    expect(await storedFrom('m-scan-vendor')).toBeGreaterThan(0);
  });

  it('puts a private invoice aside and leaves that supplier’s next private ones alone, until told otherwise', async () => {
    const energy = 'Energie Thuis <factuur@energie.example.com>';
    const supplier = 'Energie Thuis B.V.';
    const iban = 'NL62 TEST 0987 6543 21';
    const home = ['J. de Vries', 'Thuisstraat 3', '9999 ZZ Dorp'];
    deliver('m-home-1', {
      labels: ['INBOX'],
      from: energy,
      pdfBytes: bill({ number: 'ET-1', supplier, iban, buyer: home }),
    });
    await readAllSources();
    const first = await dossierOf('m-home-1');
    expect(first).toMatchObject({ adminId: null });
    const page = (await call('GET', `/dossiers/${first?.id}`)).json().dossier;
    expect(
      page.questions.map((q: { reason: string; status: string }) => q.status === 'open' && q.reason),
    ).toContain('choose_administration');

    // The owner says it is private: it leaves To do and is put aside as private.
    const said = await call('POST', `/dossiers/${first?.id}/act`, {
      action: 'private',
      expectedVersion: page.version,
    });
    expect(said.statusCode, said.body).toBe(200);
    expect(said.json().dossier).toMatchObject({ status: 'not_invoice', setAside: true, private: true });
    expect(said.json().dossier.questions.filter((q: { status: string }) => q.status === 'open')).toEqual([]);
    const aside = (await call('GET', '/dossiers?limit=200&aside=true')).json();
    expect(aside.dossiers).toContainEqual(expect.objectContaining({ id: first?.id, private: true }));
    const todo = (await call('GET', '/dossiers?limit=200&todo=true')).json();
    expect(todo.dossiers.map((d: { id: string }) => d.id)).not.toContain(first?.id);

    // Its next private invoice is left alone; one to the business still comes in, in that business.
    deliver('m-home-2', {
      labels: ['INBOX'],
      from: energy,
      pdfBytes: bill({ number: 'ET-2', supplier, iban, buyer: home }),
    });
    deliver('m-work', {
      labels: ['INBOX'],
      from: energy,
      pdfBytes: bill({ number: 'ET-3', supplier, iban, buyer: TO_HOLDING }),
    });
    await readAllSources();
    expect(await storedFrom('m-home-2')).toBe(0);
    expect(await statusesOf('m-home-2')).toEqual(['no_documents']);
    expect((await dossierOf('m-work'))?.adminId).toBe(administrationId);

    // The owner says it was for a business after all: it is read again, and that supplier's mail comes in again.
    const back = await call('POST', `/dossiers/${first?.id}/act`, {
      action: 'reopen',
      expectedVersion: said.json().dossier.version,
    });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json().dossier.setAside).toBeUndefined();
    expect(back.json().dossier.private).toBeUndefined();
    deliver('m-home-3', {
      labels: ['INBOX'],
      from: energy,
      pdfBytes: bill({ number: 'ET-4', supplier, iban, buyer: home }),
    });
    await readAllSources();
    expect((await dossierOf('m-home-3'))?.setAsideAt).toBeNull();
  });
});

describe('invoices that wait for a business', () => {
  it('go to a business by its full legal name wherever they were sent, and to one added later once its folder reads for it', async () => {
    const bills = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Waiting bills');
    const folder = { connectionId, folderId: bills, folderName: 'Waiting bills', activeFrom };
    const added = await call('PUT', '/mail-sources', { ...folder, administrationIds: [administrationId] });
    expect(added.statusCode, added.body).toBe(200);
    const folderSourceId = added.json().source.id;
    const home = ['Thuisweg 3', '9999 ZZ Ergens'];
    deliver('m-name-home', {
      labels: [bills],
      pdfBytes: bill({ number: 'NH-1', buyer: ['Voorbeeld Holding B.V.', ...home] }),
    });
    deliver('m-new-business', {
      labels: [bills],
      pdfBytes: bill({ number: 'NB-1', buyer: ['Nieuw Voorbeeld B.V.', ...home] }),
    });
    await readAllSources();
    expect(await dossierOf('m-name-home')).toMatchObject({
      adminId: administrationId,
      routing: { decision: 'assigned', rule: 'buyer_legal_name' },
    });
    expect(await dossierOf('m-new-business')).toMatchObject({ adminId: null, routing: { decision: 'ask' } });

    // A business added later: the folder reads only for the first one, so the invoice still waits.
    const made = await call('POST', '/administrations', {
      name: 'Nieuw',
      legalName: 'Nieuw Voorbeeld',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: null,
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
    });
    expect(made.statusCode, made.body).toBe(201);
    const nieuw = made.json().administration.id;
    const waiting = await dossierOf('m-new-business');
    await t.services.background.settle();
    // Routing sees it as before, so it isn't saved again.
    expect(await dossierOf('m-new-business')).toMatchObject({ adminId: null, version: waiting?.version });

    // Once the folder reads for it too, the invoice that names it goes there, by Finance's own signer.
    const both = await call('PUT', '/mail-sources', {
      ...folder,
      id: folderSourceId,
      administrationIds: [administrationId, nieuw],
    });
    expect(both.statusCode, both.body).toBe(200);
    await t.services.background.settle();
    const moved = await dossierOf('m-new-business');
    expect(moved).toMatchObject({
      adminId: nieuw,
      routing: { decision: 'assigned', rule: 'buyer_legal_name' },
    });
    const page = (await call('GET', `/dossiers/${moved?.id}`)).json().dossier;
    expect(
      page.questions
        .filter((q: { status: string }) => q.status === 'open')
        .map((q: { reason: string }) => q.reason),
    ).not.toContain('choose_administration');
    const [signed] = await t.services.db
      .select()
      .from(events)
      .where(
        and(eq(events.type, 'finance.dossier_routed'), sql`${events.payload}->>'dossierId' = ${moved?.id}`),
      );
    expect(signed?.payload).toEqual({
      dossierId: moved?.id,
      administrationId: nieuw,
      rule: 'buyer_legal_name',
      version: moved?.version,
    });
    const [signer] = await t.services.db
      .select()
      .from(principals)
      .where(eq(principals.id, signed?.actorId ?? ''));
    expect(signer?.system).toBe('finance');
  });

  it('reads each kept inbox PDF only once, reusing its fields and evidence for the dossier', async () => {
    const [inbox] = await t.services.db
      .select({ id: financeMailSources.id })
      .from(financeMailSources)
      .where(eq(financeMailSources.folderId, MAIL_FOLDER_INBOX));
    expect(inbox?.id).toBeTruthy();
    const inboxId = inbox?.id ?? '';

    const invoiceBytes = bill({ number: 'RO-2027-01', buyer: TO_HOLDING });
    const letterBytes = minimalPdf([
      'Hondsrug College',
      'Newsletter for May',
      'Sports day is on Friday afternoon',
    ]);
    deliver('m-read-once-invoice', {
      labels: ['INBOX'],
      from: 'Supplier <billing@supplier.example.com>',
      pdfBytes: invoiceBytes,
    });
    deliver('m-read-once-letter', {
      labels: ['INBOX'],
      from: 'Hondsrug College <office@school.example.com>',
      pdfBytes: letterBytes,
    });

    const spy = vi.fn((bytes: Uint8Array, maxChars: number) => readPdf(bytes, maxChars));
    const intake = new FinanceMailIntake(t.services, { read: { readPdf: spy } });
    const stop = onFinanceDocumentStored(readStoredDocument({ readPdf: spy }));
    try {
      for (let i = 0; i < 4; i++) await intake.syncSource(inboxId);
      await t.services.background.settle();
      // Catch-up finds nothing unread and reads nothing again.
      const catchUp = await readWaitingDocuments(t.services, { readPdf: spy });
      expect(catchUp).toEqual({ read: 0, failed: 0 });
    } finally {
      stop();
    }

    const callsFor = (target: Buffer) =>
      spy.mock.calls.filter(([b]) => Buffer.compare(Buffer.from(b), target) === 0).length;
    expect(callsFor(invoiceBytes)).toBe(1);
    expect(callsFor(letterBytes)).toBe(1);

    expect(await storedFrom('m-read-once-letter')).toBe(0);
    const kept = await dossierOf('m-read-once-invoice');
    expect(kept?.fields.invoiceNumber).toBe('RO-2027-01');
    expect(kept?.fields.totalGross).toBe(12100);
    const [docLink] = await t.services.db
      .select({ documentId: financeDossierDocuments.documentId })
      .from(financeDossierDocuments)
      .where(eq(financeDossierDocuments.dossierId, kept?.id ?? ''));
    expect(docLink?.documentId).toBeTruthy();
    expect(kept?.evidence.invoiceNumber).toMatchObject({
      source: 'pdf_text',
      documentId: docLink?.documentId,
      page: 1,
    });
    expect(kept?.evidence.totalGross).toMatchObject({
      source: 'pdf_text',
      documentId: docLink?.documentId,
      page: 2,
    });
  });
});
