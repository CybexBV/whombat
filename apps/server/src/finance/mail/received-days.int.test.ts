/**
 * The day stored mail came in, looked up again in the mailbox (docs/architecture/finance.md, "Mail intake"): mail
 * Finance stored before it kept each message's date waits for the round, which asks the fake Gmail, stores the day
 * through the commit pipeline and dates Whombat's own drafts again; until then nothing asks the owner or suggests the
 * day it was stored. A message gone from its folder falls back to asking, copies under one Message-ID take one day
 * (every place asked, also past the round's cap and after one failed), a paused source or a folder the owner took out
 * of Finance is left alone (also when the owner changes it while the round waits to ask again, and not signed in to),
 * switching Finance off stops the round, a busy or signed-out mailbox waits for the next round without holding up the
 * box's other mailboxes, and a message stored hundreds of times is dated in parts. A later copy's mail day never moves
 * an invoice past the day Whombat had it, and a year-end invoice waits for the lookup too. Whombat's untouched draft is
 * only made again, never moved in place, and one in a business that stopped before its day stays for routing. The
 * owner may give the day while the lookup keeps failing, and a copy whose connection is signed out keeps its message
 * waiting. Needs Postgres: the round reads source rows by their mail source and connection, and every answer is a
 * commit.
 */
import { googleScopesFor, newId } from '@whombat/core';
import { FINANCE_ARRIVAL_LOOKUP_MINOR, FINANCE_RATES_BEFORE_START_MINOR } from '@whombat/protocol/session';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { storeGoogleConnection } from '../../connectors/store';
import { GoogleApiError } from '../../connectors/types';
import type { FakeGoogleWorkspace } from '../../connectors/workspace-fake';
import {
  accounts,
  connections,
  events,
  financeAdministrations,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeMailSources,
  financeProposals,
  principals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { draftDossier, line, MINOR, vat, vatFilingKit } from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { FAKE_ACCESS_TOKEN, FAKE_REFRESH_TOKEN } from '../../test/personal';
import { financeApproveProposal, financeUpdateProposal } from '../commands/booking';
import { financeMailSourceUpsert } from '../commands/mail';
import { financeSetEnabled } from '../commands/settings';
import { isUntouchedRuleDraft } from '../documents/before-start';
import { untouchedInStoppedBusiness } from '../documents/stopped';
import { dateStoredMail } from './received-days';

const t = useTestServer({ seed: true });
const kit = vatFilingKit(t);
const { db, apiCall, covered, purchaseDossier, balance } = kit;
const LOOKUP = FINANCE_ARRIVAL_LOOKUP_MINOR;
/** The day Finance stored the mail, before it kept each message's date. */
const STORED = new Date('2025-12-03T09:00:00Z');

let fake: FakeGoogleWorkspace;
let connectionId = '';
let label = '';
let sourceId = '';
let seq = 0;

beforeAll(async () => {
  await kit.init();
  const [mara] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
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
  sourceId = await mailSource(label, true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A mail source of the owner's mailbox, as the owner adds one. */
async function mailSource(folderId: string, enabled: boolean, connection = connectionId): Promise<string> {
  const id = newId('financeMailSource');
  await db().insert(financeMailSources).values({
    id,
    burrowId: TEST_BURROW_ID,
    connectionId: connection,
    provider: 'google',
    folderId,
    folderName: folderId,
    adminIds: [],
    activeFrom: '2025-01-01',
    enabled,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return id;
}

/** A message in the owner's mailbox, delivered on `date`. */
function deliver(id: string, date: string, labelIds = [label]): void {
  fake.deliverMail(FAKE_ACCESS_TOKEN, {
    id,
    from: 'Voorbeeld Leverancier <billing@example.com>',
    to: ['you@example.com'],
    subject: `Invoice ${id}`,
    body: 'Attached.',
    date: new Date(date),
    labelIds,
    messageId: `<${id}@example.com>`,
    attachments: [],
  });
}

/**
 * A purchase invoice Finance stored from mail on `STORED`, before it kept the mail's date: its document came by mail,
 * and its source names the message but not the day.
 */
async function storedMail(
  admin: string,
  issueDate: string,
  message: string,
  more: {
    rfc?: string;
    source?: string;
    receivedAt?: string;
    connection?: string;
    folder?: string;
    storedAt?: Date;
  } = {},
) {
  const dossierId = await purchaseDossier(admin, issueDate, more.storedAt ?? STORED);
  const [link] = await db()
    .select({ documentId: financeDossierDocuments.documentId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.dossierId, dossierId));
  if (!link) throw new Error('no document');
  await db()
    .update(financeDocuments)
    .set({ firstSource: 'mail' })
    .where(eq(financeDocuments.id, link.documentId));
  await db()
    .update(financeDocumentSources)
    .set({
      source: 'mail',
      sourceRef: {
        mailSourceId: more.source ?? sourceId,
        connectionId: more.connection ?? connectionId,
        provider: 'google',
        folderId: more.folder ?? label,
        messageId: message,
        rfcMessageId: more.rfc ?? `<${message}@example.com>`,
        sender: 'billing@example.com',
        attachmentId: `att-${++seq}`,
        ...(more.receivedAt ? { receivedAt: more.receivedAt } : {}),
      },
    })
    .where(eq(financeDocumentSources.documentId, link.documentId));
  return { dossierId, documentId: link.documentId };
}

/** The source row's reference of a stored document. */
async function refOf(documentId: string) {
  const [row] = await db()
    .select({ ref: financeDocumentSources.sourceRef })
    .from(financeDocumentSources)
    .where(eq(financeDocumentSources.documentId, documentId));
  return row?.ref as Record<string, unknown>;
}

/** Drafts a dossier as intake does, with lines a rule could place. */
async function drafted(dossierId: string): Promise<string> {
  const out = await t.commit(IDS.mara, draftDossier, { dossierId });
  if (out.status !== 'ok' || !out.result) throw new Error(JSON.stringify(out));
  await placeLines(out.result.id);
  return out.result.id;
}

async function placeLines(proposalId: string) {
  await db()
    .update(financeProposals)
    .set({
      lines: [
        line('4200', 100_000, 0, vat('nl_high', 100_000)),
        line('1520', 21_000, 0, vat('nl_high', 100_000)),
        line('1600', 0, 121_000),
      ],
    })
    .where(eq(financeProposals.id, proposalId));
}

async function rowOf(proposalId: string) {
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  return row;
}

/** The dossier's live draft. */
async function liveDraft(dossierId: string) {
  const [row] = await db()
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
  if (!row) throw new Error('no live draft');
  return row;
}

async function todoRow(admin: string, proposalId: string, minor = LOOKUP) {
  const todo = await apiCall('finance.todo', { query: { administrationId: admin } }, minor);
  return todo.items.find((i: { proposal: { id: string } | null }) => i.proposal?.id === proposalId);
}

const arrival = (dossierId: string, minor = LOOKUP) =>
  apiCall('finance.dossierArrival', { query: { dossierId } }, minor);

/** The mail's own date the document's page shows (`mailedAt` of its first document). */
async function mailedAt(dossierId: string) {
  const answer = await apiCall('finance.dossiersGet', { params: { dossierId } });
  return answer.dossier.documents[0]?.document.mailedAt;
}

async function approveAt(proposalId: string, minor = LOOKUP) {
  const [p] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  return t.commit(IDS.mara, financeApproveProposal, {
    proposalId,
    expectedVersion: p?.version ?? 0,
    idempotencyKey: `approve-${proposalId}-${p?.version}-${minor}`,
    protocolMinor: minor,
  });
}

const refusedFor = (reason: string) => ({
  extra: { details: expect.objectContaining({ code: 'not_ready', reason }) },
});

/** One round, without waiting on a busy mailbox. */
const round = () => dateStoredMail(t.services, undefined, { busyWaitsMs: [], sleep: async () => {} });

/** The owner points a mail source at another folder of the same mailbox, as Settings → Finance → Mail does. */
async function moveSource(id: string, admin: string, folderId: string) {
  const out = await t.commit(IDS.mara, financeMailSourceUpsert, {
    id,
    connectionId,
    folderId,
    folderName: folderId,
    administrationIds: [admin],
    activeFrom: '2025-01-01',
    enabled: true,
    provider: 'google',
  });
  if (out.status !== 'ok') throw new Error(JSON.stringify(out));
}

/** A second Gmail connection of the box, on another account, reading `folderId` of the same fake mailbox. */
async function secondMailbox(folderId: string, email = 'second@example.com') {
  const accountId = newId('account');
  await db().insert(accounts).values({ id: accountId, email });
  const conn = await storeGoogleConnection(t.services, {
    accountId,
    requested: ['mail'],
    tokens: {
      accessToken: FAKE_ACCESS_TOKEN,
      refreshToken: FAKE_REFRESH_TOKEN,
      expiresAt: new Date(Date.now() + 3_600_000),
      scopes: googleScopesFor(['mail']),
    },
    user: { sub: `sub-${email}`, email, name: 'Second' },
  });
  return { accountId, connectionId: conn.id, sourceId: await mailSource(folderId, true, conn.id) };
}

describe('the day stored mail came in', () => {
  it('waits for the mailbox, then dates a Q1 invoice the earlier runtime put in Q4 back in Q1', async () => {
    const { admin } = await covered('Mailbox Q1 BV');
    deliver('q1', '2025-02-12T10:00:00Z');
    const { dossierId, documentId } = await storedMail(admin, '2025-02-10', 'q1');
    const draftId = await drafted(dossierId);
    // As the runtime before this one drafted it: on the day the mail was stored, in Q4.
    await db()
      .update(financeProposals)
      .set({ entryDate: '2025-12-03' })
      .where(eq(financeProposals.id, draftId));

    // Until the mailbox says, nothing asks the owner or offers the day it was stored, and it doesn't book.
    expect(await arrival(dossierId)).toMatchObject({ state: 'looking_up', suggested: null, arrivedOn: null });
    expect(await mailedAt(dossierId)).toBeNull();
    expect(await todoRow(admin, draftId)).toMatchObject({ group: 'look', waitsOn: 'arrival_lookup' });
    const older = await todoRow(admin, draftId, MINOR);
    expect(older).toMatchObject({ group: 'look' });
    expect(older).not.toHaveProperty('waitsOn');
    expect(await arrival(dossierId, MINOR)).toMatchObject({ state: 'unknown' });
    await expect(approveAt(draftId)).rejects.toMatchObject(refusedFor('arrival_lookup'));
    await expect(approveAt(draftId, MINOR)).rejects.toMatchObject(refusedFor('arrival_lookup'));
    const listed = await apiCall('finance.proposalsList', {
      query: { administrationId: admin, status: 'draft' },
    });
    expect(listed.proposals.find((p: { id: string }) => p.id === draftId)).toMatchObject({ refuses: true });

    expect(await round()).toMatchObject({ dated: 1, missing: 0, redrafted: 1, failed: 0 });
    expect(await refOf(documentId)).toMatchObject({ receivedAt: '2025-02-12T10:00:00.000Z' });
    expect(await arrival(dossierId)).toMatchObject({ state: 'on_time', arrivedOn: '2025-02-12' });
    // The page dates the mail by the mailbox's day, not the day Whombat stored it.
    expect(await mailedAt(dossierId)).toBe('2025-02-12T10:00:00.000Z');
    const live = await liveDraft(dossierId);
    expect(live.entryDate).toBe('2025-02-10');
    await placeLines(live.id);
    expect(await todoRow(admin, live.id)).toMatchObject({ group: 'ready' });
    expect((await approveAt(live.id)).status).toBe('ok');
    expect(await balance(admin, '1520')).toBe(21_000);
    const [event] = await db()
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.type, 'finance.mail_dated'))
      .orderBy(sql`${events.seq} desc`)
      .limit(1);
    expect(event?.payload).toMatchObject({ dated: 1, missing: 0, redrafted: 1 });

    // Asked once: the next round has nothing to look up.
    expect(await round()).toMatchObject({ dated: 0, missing: 0, failed: 0 });
  });

  it('dates a late invoice by the mailbox’s day, so its draft no longer waits', async () => {
    const { admin } = await covered('Mailbox late BV');
    deliver('late', '2025-04-05T08:00:00Z');
    const { dossierId } = await storedMail(admin, '2025-03-28', 'late');
    const draftId = await drafted(dossierId);
    // Nothing says it came later than its invoice date yet, so the draft stays there.
    expect((await liveDraft(dossierId)).entryDate).toBe('2025-03-28');

    expect(await round()).toMatchObject({ dated: 1, redrafted: 1 });
    expect(await arrival(dossierId)).toMatchObject({ state: 'late', arrivedOn: '2025-04-05' });
    const live = await liveDraft(dossierId);
    expect(live.entryDate).toBe('2025-04-05');
    await placeLines(live.id);
    expect(await todoRow(admin, live.id)).toMatchObject({ group: 'ready' });
    expect(await todoRow(admin, live.id)).not.toHaveProperty('waitsOn');
    expect((await approveAt(live.id)).status).toBe('ok');
    if (live.id !== draftId) expect((await rowOf(draftId))?.status).not.toBe('draft');
  });

  it('keeps a day someone picked for the draft, and keeps their words on the rule’s day', async () => {
    const { admin } = await covered('Mailbox picked BV');
    deliver('picked', '2025-04-05T08:00:00Z');
    deliver('worded', '2025-04-06T08:00:00Z');
    const picked = await storedMail(admin, '2025-03-28', 'picked');
    const worded = await storedMail(admin, '2025-03-27', 'worded');
    const pickedDraft = await drafted(picked.dossierId);
    const wordedDraft = await drafted(worded.dossierId);
    const before = await rowOf(pickedDraft);
    const dated = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pickedDraft,
      expectedVersion: before?.version ?? 0,
      entryDate: '2025-03-31',
    });
    expect(dated.status).toBe('ok');
    const row = await rowOf(wordedDraft);
    if (!row) throw new Error('missing draft');
    const reworded = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: wordedDraft,
      expectedVersion: row.version,
      description: 'Office chairs',
      lines: row.lines.map((l, i) => (i === 0 ? { ...l, description: 'Chairs' } : l)),
    });
    expect(reworded.status).toBe('ok');

    expect(await round()).toMatchObject({ dated: 2, redrafted: 1 });
    expect(await liveDraft(picked.dossierId)).toMatchObject({ id: pickedDraft, entryDate: '2025-03-31' });
    expect(await liveDraft(worded.dossierId)).toMatchObject({
      id: wordedDraft,
      entryDate: '2025-04-06',
      description: 'Office chairs',
    });
  });

  it('leaves Whombat’s draft of an invoice from before the books as it is, so it can still be set aside', async () => {
    const { admin } = await covered('Mailbox before start BV');
    deliver('pre-start', '2025-04-05T08:00:00Z');
    const { dossierId } = await storedMail(admin, '2025-03-28', 'pre-start');
    const draftId = await drafted(dossierId);
    // The books start after the invoice's day, as on a box whose drafts were made before drafting stopped there.
    await db()
      .update(financeAdministrations)
      .set({ startDate: '2025-04-01' })
      .where(eq(financeAdministrations.id, admin));

    // The mailbox's day would make it a late purchase on 5 April, inside the books: its draft stays where it was.
    expect(await round()).toMatchObject({ dated: 1, redrafted: 0 });
    expect(await rowOf(draftId)).toMatchObject({ status: 'draft', version: 1, entryDate: '2025-03-28' });
    const todo = await apiCall(
      'finance.todo',
      { query: { administrationId: admin } },
      FINANCE_RATES_BEFORE_START_MINOR,
    );
    expect(todo.beforeStart).toHaveLength(1);
    expect(todo.beforeStart[0]).toMatchObject({ administrationId: admin, startDate: '2025-04-01', count: 1 });
    expect(todo.beforeStart[0].dossiers.map((d: { id: string }) => d.id)).toEqual([dossierId]);
    const rows = todo.items.map((i: { proposal: { id: string } | null }) => i.proposal?.id);
    expect(rows).not.toContain(draftId);
  });

  it('leaves Whombat’s draft in a business that stopped before the invoice’s day, so routing can still move it', async () => {
    const { admin } = await covered('Mailbox stopped BV');
    deliver('stopped', '2025-04-05T08:00:00Z');
    const { dossierId } = await storedMail(admin, '2025-03-28', 'stopped');
    const draftId = await drafted(dossierId);
    // Routed there by a rule, and the business stopped before the invoice's day.
    await db()
      .update(financeDossiers)
      .set({ routing: { decision: 'assigned', rule: 'buyer_legal_name' } as never })
      .where(eq(financeDossiers.id, dossierId));
    await db()
      .update(financeAdministrations)
      .set({ endedOn: '2025-03-15' })
      .where(eq(financeAdministrations.id, admin));
    const movable = async () => {
      const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId));
      if (!row) throw new Error('no dossier');
      return (await untouchedInStoppedBusiness(db(), row, [{ id: admin, endedOn: '2025-03-15' }])).ok;
    };
    expect(await movable()).toBe(true);

    expect(await round()).toMatchObject({ dated: 1, redrafted: 0 });
    expect(await rowOf(draftId)).toMatchObject({ status: 'draft', version: 1, entryDate: '2025-03-28' });
    expect(await movable()).toBe(true);
  });

  it('leaves Whombat’s draft as it is when the rule can’t make it again, rather than moving it in place', async () => {
    const { admin } = await covered('Mailbox unmade BV');
    deliver('unmade', '2025-04-05T08:00:00Z');
    const { dossierId } = await storedMail(admin, '2025-03-28', 'unmade');
    const draftId = await drafted(dossierId);
    // An amount AI read waits to be confirmed, so the rule can't draft it now.
    await db()
      .update(financeDossiers)
      .set({
        aiRead: {
          status: 'done',
          provider: 'local',
          model: 'stand-in',
          modelLabel: null,
          where: { kind: 'local', label: 'Studio', host: 'http://10.100.0.12:11434/v1' },
          startedAt: '2025-04-06T10:00:00Z',
          finishedAt: '2025-04-06T10:01:00Z',
          problem: null,
          totalsCheck: null,
          unconfirmedFields: [],
          receipt: null,
          suggested: [{ path: 'totalGross', value: 1210, page: 1, text: null }],
          suggestedVat: [],
        } as never,
      })
      .where(eq(financeDossiers.id, dossierId));

    expect(await round()).toMatchObject({ dated: 1, redrafted: 0 });
    const row = await rowOf(draftId);
    expect(row).toMatchObject({ status: 'draft', version: 1, entryDate: '2025-03-28', edited: false });
    if (!row) throw new Error('no draft');
    expect(isUntouchedRuleDraft(row)).toBe(true);
  });

  it('asks the owner when the mailbox gives a message no date, rather than dating it', async () => {
    const { admin } = await covered('Mailbox undated BV');
    deliver('undated', '2025-04-02T10:00:00Z');
    const { dossierId, documentId } = await storedMail(admin, '2025-03-20', 'undated');
    await drafted(dossierId);
    const ask = fake.folderMessage.bind(fake);
    vi.spyOn(fake, 'folderMessage').mockImplementation(async (token, folderId, messageId) => {
      const header = await ask(token, folderId, messageId);
      return header && { ...header, date: null };
    });

    expect(await round()).toMatchObject({ dated: 0, missing: 1 });
    expect(await refOf(documentId)).toMatchObject({ receivedAtMissing: true });
    expect(await refOf(documentId)).not.toHaveProperty('receivedAt');
    expect(await arrival(dossierId)).toMatchObject({ state: 'ask', suggested: null, arrivedOn: null });
    expect((await liveDraft(dossierId)).entryDate).toBe('2025-03-20');
  });

  it('falls back to asking the owner when the message left its folder, without offering the day it was stored', async () => {
    const { admin } = await covered('Mailbox gone BV');
    deliver('moved', '2025-02-12T10:00:00Z', ['INBOX']);
    const { dossierId, documentId } = await storedMail(admin, '2025-02-10', 'moved');
    const { dossierId: goneId, documentId: goneDoc } = await storedMail(
      admin,
      '2025-02-11',
      'never-delivered',
    );
    await drafted(dossierId);

    expect(await round()).toMatchObject({ dated: 0, missing: 2 });
    expect(await refOf(documentId)).toMatchObject({ receivedAtMissing: true });
    expect(await refOf(documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(goneDoc)).toMatchObject({ receivedAtMissing: true });

    // As before: the page asks, now without a day it can't stand behind; an app from before offers the stored day.
    expect(await arrival(dossierId)).toMatchObject({ state: 'ask', suggested: null });
    expect(await arrival(goneId)).toMatchObject({ state: 'ask', suggested: null });
    expect(await arrival(dossierId, MINOR)).toMatchObject({ state: 'ask', suggested: '2025-12-03' });
    const live = await liveDraft(dossierId);
    expect(live.entryDate).toBe('2025-02-10');
    await placeLines(live.id);
    expect(await todoRow(admin, live.id)).toMatchObject({ group: 'look', waitsOn: 'arrival' });
    await expect(approveAt(live.id)).rejects.toMatchObject(refusedFor('arrival'));

    // The owner says when it came: dated on that day, and it books.
    await apiCall('finance.dossierArrivalSet', { body: { dossierId, arrivedOn: '2025-02-12' } }, LOOKUP);
    const answered = await liveDraft(dossierId);
    expect(answered.entryDate).toBe('2025-02-10');
    await placeLines(answered.id);
    expect((await approveAt(answered.id)).status).toBe('ok');
    // Asked once.
    expect(await round()).toMatchObject({ dated: 0, missing: 0 });
  });

  it('gives every copy under one Message-ID the same day, asking the mailbox once', async () => {
    const { admin } = await covered('Mailbox copies BV');
    deliver('copy-a', '2025-05-02T07:00:00Z');
    const a = await storedMail(admin, '2025-05-01', 'copy-a', { rfc: '<same@example.com>' });
    const b = await storedMail(admin, '2025-05-01', 'copy-b', { rfc: '<same@example.com>' });
    // A copy stored after Finance kept the date has it: its twin takes that day without asking.
    await storedMail(admin, '2025-05-03', 'known-1', {
      rfc: '<known@example.com>',
      receivedAt: '2025-05-04T12:00:00.000Z',
    });
    const twin = await storedMail(admin, '2025-05-03', 'known-2', { rfc: '<known@example.com>' });
    const asks = vi.spyOn(fake, 'folderMessage');

    // Counted by stored copy: three documents took a day.
    expect(await round()).toMatchObject({ dated: 3, missing: 0 });
    expect(asks).toHaveBeenCalledTimes(1);
    expect(await refOf(a.documentId)).toMatchObject({ receivedAt: '2025-05-02T07:00:00.000Z' });
    expect(await refOf(b.documentId)).toMatchObject({ receivedAt: '2025-05-02T07:00:00.000Z' });
    expect(await refOf(twin.documentId)).toMatchObject({ receivedAt: '2025-05-04T12:00:00.000Z' });
  });

  it('leaves a paused source as it is, waits for a busy mailbox, and stops while Finance is off', async () => {
    const { admin } = await covered('Mailbox busy BV');
    const paused = await mailSource('Label_paused', false);
    deliver('busy', '2025-07-08T09:00:00Z');
    deliver('paused', '2025-07-08T09:00:00Z');
    const busy = await storedMail(admin, '2025-07-07', 'busy');
    const held = await storedMail(admin, '2025-07-07', 'paused', { source: paused });

    // A paused source can't be looked up: the owner is asked, as before.
    expect(await arrival(held.dossierId)).toMatchObject({ state: 'ask', suggested: null });
    expect(await arrival(busy.dossierId)).toMatchObject({ state: 'looking_up' });

    vi.spyOn(fake, 'folderMessage').mockRejectedValueOnce(
      new GoogleApiError(429, 'Too many requests', 'rate_limited'),
    );
    expect(await round()).toMatchObject({ dated: 0, failed: 1 });
    expect(await refOf(busy.documentId)).not.toHaveProperty('receivedAt');
    expect(await arrival(busy.dossierId)).toMatchObject({ state: 'looking_up' });

    await t.commit(IDS.mara, financeSetEnabled, { enabled: false });
    try {
      expect(await round()).toMatchObject({ dated: 0, missing: 0, failed: 0 });
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }

    expect(await round()).toMatchObject({ dated: 1, failed: 0 });
    expect(await refOf(busy.documentId)).toMatchObject({ receivedAt: '2025-07-08T09:00:00.000Z' });
    expect(await refOf(held.documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(held.documentId)).not.toHaveProperty('receivedAtMissing');
  });

  it('never asks a folder the owner took out of Finance, nor keeps an answer from one', async () => {
    const { admin } = await covered('Mailbox moved BV');
    const before = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills before');
    const after = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills after');
    const early = await mailSource(before, true);
    deliver('early', '2025-08-04T09:00:00Z', [before]);
    const moved = await storedMail(admin, '2025-08-01', 'early', { source: early, folder: before });
    expect(await arrival(moved.dossierId)).toMatchObject({ state: 'looking_up' });

    // The owner points the same source at another folder: its earlier folder's mail isn't looked up any more.
    await moveSource(early, admin, after);
    expect(await arrival(moved.dossierId)).toMatchObject({ state: 'ask', suggested: null });
    const asks = vi.spyOn(fake, 'folderMessage');
    expect(await round()).toMatchObject({ dated: 0, missing: 0, failed: 0 });
    expect(asks).not.toHaveBeenCalled();
    expect(await refOf(moved.documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(moved.documentId)).not.toHaveProperty('receivedAtMissing');
    asks.mockRestore();

    // While a round goes: the owner moves both sources after the mailbox answered for the first message. Its answer
    // isn't kept, and the second message's folder isn't asked.
    const first = await mailSource(before, true);
    const second = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills second');
    const other = await mailSource(second, true);
    deliver('during-1', '2025-08-05T09:00:00Z', [before]);
    deliver('during-2', '2025-08-06T09:00:00Z', [second]);
    const one = await storedMail(admin, '2025-08-01', 'during-1', { source: first, folder: before });
    const two = await storedMail(admin, '2025-08-01', 'during-2', { source: other, folder: second });
    const ask = fake.folderMessage.bind(fake);
    const asked = vi.spyOn(fake, 'folderMessage').mockImplementation(async (token, folderId, messageId) => {
      const header = await ask(token, folderId, messageId);
      await moveSource(first, admin, fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills elsewhere'));
      await moveSource(other, admin, fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills elsewhere too'));
      return header;
    });
    expect(await round()).toMatchObject({ dated: 0, missing: 0, failed: 0 });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]?.[2]).toBe('during-1');
    expect(await refOf(one.documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(two.documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(two.documentId)).not.toHaveProperty('receivedAtMissing');
  });

  it('marks a message stored through two mailboxes missing only once both were asked', async () => {
    const { admin } = await covered('Mailbox twice BV');
    const theirs = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Shared bills');
    const second = await secondMailbox(theirs);
    // Only the second mailbox's folder has it: the first answers that it isn't there.
    deliver('twice', '2025-09-02T09:00:00Z', [theirs]);
    const mine = await storedMail(admin, '2025-09-01', 'twice', { rfc: '<twice@example.com>' });
    const shared = await storedMail(admin, '2025-09-01', 'twice', {
      rfc: '<twice@example.com>',
      source: second.sourceId,
      connection: second.connectionId,
      folder: theirs,
    });

    // The second mailbox can't be signed in to this round: nothing is marked, and it is still looked up.
    const tokens = t.services.google.tokens;
    const signIn = tokens.accessFor.bind(tokens);
    vi.spyOn(tokens, 'accessFor').mockImplementation((accountId, ...rest) =>
      accountId === second.accountId ? Promise.reject(new Error('signed out')) : signIn(accountId, ...rest),
    );
    expect(await round()).toMatchObject({ dated: 0, missing: 0 });
    expect(await refOf(mine.documentId)).not.toHaveProperty('receivedAtMissing');
    expect(await refOf(shared.documentId)).not.toHaveProperty('receivedAtMissing');
    expect(await arrival(mine.dossierId)).toMatchObject({ state: 'looking_up' });
    vi.restoreAllMocks();

    // Signed in again, it gives the day both copies take.
    expect(await round()).toMatchObject({ dated: 2, missing: 0 });
    expect(await refOf(mine.documentId)).toMatchObject({ receivedAt: '2025-09-02T09:00:00.000Z' });
    expect(await refOf(shared.documentId)).toMatchObject({ receivedAt: '2025-09-02T09:00:00.000Z' });
  });

  it('takes the owner’s day while a lookup keeps failing, and keeps it once the mailbox answers', async () => {
    const { admin } = await covered('Mailbox failing BV');
    deliver('failing', '2025-04-03T09:00:00Z');
    const { dossierId } = await storedMail(admin, '2025-03-25', 'failing');
    const draftId = await drafted(dossierId);
    const ask = fake.folderMessage.bind(fake);
    const failing = vi
      .spyOn(fake, 'folderMessage')
      .mockRejectedValue(new GoogleApiError(500, 'Backend error', 'other'));

    expect(await round()).toMatchObject({ dated: 0, missing: 0, failed: 1 });
    expect(await arrival(dossierId)).toMatchObject({ state: 'looking_up' });
    await placeLines(draftId);
    await expect(approveAt(draftId)).rejects.toMatchObject(refusedFor('arrival_lookup'));

    // The owner doesn't wait: their day dates the draft and it books, while the lookup still goes on.
    await apiCall('finance.dossierArrivalSet', { body: { dossierId, arrivedOn: '2025-04-01' } }, LOOKUP);
    expect(await arrival(dossierId)).toMatchObject({ state: 'late', arrivedOn: '2025-04-01', byOwner: true });
    const live = await liveDraft(dossierId);
    expect(live.entryDate).toBe('2025-04-01');
    await placeLines(live.id);
    expect(await todoRow(admin, live.id)).not.toHaveProperty('waitsOn');

    // The mailbox answers later: its day is kept beside the owner's, which stays in charge.
    failing.mockImplementation(ask);
    expect(await round()).toMatchObject({ dated: 1, missing: 0 });
    expect(await arrival(dossierId)).toMatchObject({ arrivedOn: '2025-04-01', byOwner: true });
    const after = await liveDraft(dossierId);
    expect(after.entryDate).toBe('2025-04-01');
    await placeLines(after.id);
    expect((await approveAt(after.id)).status).toBe('ok');
  });

  it('waits for a copy whose connection is signed out before marking a message missing', async () => {
    const { admin } = await covered('Mailbox signed out BV');
    const theirs = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Signed out bills');
    const second = await secondMailbox(theirs, 'signed-out@example.com');
    // Only the second mailbox's folder has it, and that connection was signed out before the round.
    deliver('signed-out', '2025-09-03T09:00:00Z', [theirs]);
    const mine = await storedMail(admin, '2025-09-01', 'signed-out', { rfc: '<signed-out@example.com>' });
    const shared = await storedMail(admin, '2025-09-01', 'signed-out', {
      rfc: '<signed-out@example.com>',
      source: second.sourceId,
      connection: second.connectionId,
      folder: theirs,
    });
    const signedIn = (status: 'active' | 'needs_reauth') =>
      db().update(connections).set({ status }).where(eq(connections.id, second.connectionId));
    await signedIn('needs_reauth');
    const asked = vi.spyOn(fake, 'folderMessage');

    // The first mailbox says it isn't there; the signed-out one isn't asked, and nothing is marked.
    expect(await round()).toMatchObject({ dated: 0, missing: 0 });
    expect(asked.mock.calls.map((c) => c[1])).toEqual([label]);
    expect(await refOf(mine.documentId)).not.toHaveProperty('receivedAtMissing');
    expect(await refOf(shared.documentId)).not.toHaveProperty('receivedAtMissing');
    expect(await arrival(mine.dossierId)).toMatchObject({ state: 'looking_up' });
    vi.restoreAllMocks();

    // Signed in again, it gives the day both copies take.
    await signedIn('active');
    expect(await round()).toMatchObject({ dated: 2, missing: 0 });
    expect(await refOf(mine.documentId)).toMatchObject({ receivedAt: '2025-09-03T09:00:00.000Z' });
    expect(await refOf(shared.documentId)).toMatchObject({ receivedAt: '2025-09-03T09:00:00.000Z' });
  });

  it('asks again only a folder Finance still reads, after a wait for a busy mailbox or a new sign-in', async () => {
    const { admin } = await covered('Mailbox retry BV');
    const waitedIn = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills waited');
    const waited = await mailSource(waitedIn, true);
    deliver('waited', '2025-10-02T09:00:00Z', [waitedIn]);
    const one = await storedMail(admin, '2025-10-01', 'waited', { source: waited, folder: waitedIn });
    const ask = fake.folderMessage.bind(fake);
    const refusedOnce = (err: GoogleApiError) => {
      let refused = false;
      return vi.spyOn(fake, 'folderMessage').mockImplementation(async (token, folderId, messageId) => {
        if (refused) return ask(token, folderId, messageId);
        refused = true;
        throw err;
      });
    };

    // The mailbox says to slow down; while the round waits, the owner points the source at another folder.
    let asked = refusedOnce(new GoogleApiError(429, 'Too many requests', 'rate_limited'));
    const run = await dateStoredMail(t.services, undefined, {
      busyWaitsMs: [1],
      sleep: () => moveSource(waited, admin, fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills waited elsewhere')),
    });
    expect(run).toMatchObject({ dated: 0, missing: 0, failed: 0 });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(await refOf(one.documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(one.documentId)).not.toHaveProperty('receivedAtMissing');
    vi.restoreAllMocks();

    // Google refuses the sign-in; while the round buys a new one, the owner points the source elsewhere.
    const signedIn = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills signed in');
    const again = await mailSource(signedIn, true);
    deliver('signed', '2025-10-03T09:00:00Z', [signedIn]);
    const two = await storedMail(admin, '2025-10-01', 'signed', { source: again, folder: signedIn });
    asked = refusedOnce(new GoogleApiError(401, 'Invalid credentials', 'unauthorized'));
    const tokens = t.services.google.tokens;
    const signIn = tokens.accessFor.bind(tokens);
    vi.spyOn(tokens, 'accessFor').mockImplementation(async (accountId, provider, opts) => {
      if (!opts?.forceRefresh) return signIn(accountId, provider, opts);
      await moveSource(again, admin, fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Bills signed in elsewhere'));
      return FAKE_ACCESS_TOKEN;
    });
    expect(await round()).toMatchObject({ dated: 0, missing: 0, failed: 0 });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(await refOf(two.documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(two.documentId)).not.toHaveProperty('receivedAtMissing');
  });

  it('asks every mailbox of the box in a round, while one keeps saying it is busy', async () => {
    const { admin } = await covered('Mailbox turns BV');
    const theirs = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Busy bills');
    const busy = await secondMailbox(theirs, 'busy@example.com');
    // The busy mailbox's mail was stored first, more of it than one round reads.
    const stuck = [];
    for (const n of [1, 2, 3]) {
      deliver(`stuck-${n}`, '2025-10-06T09:00:00Z', [theirs]);
      stuck.push(
        await storedMail(admin, '2025-10-05', `stuck-${n}`, {
          source: busy.sourceId,
          connection: busy.connectionId,
          folder: theirs,
        }),
      );
    }
    deliver('free', '2025-10-07T09:00:00Z');
    const free = await storedMail(admin, '2025-10-05', 'free');
    const ask = fake.folderMessage.bind(fake);
    const asked = vi.spyOn(fake, 'folderMessage').mockImplementation(async (token, folderId, messageId) => {
      if (messageId.startsWith('stuck-')) throw new GoogleApiError(429, 'Too many requests', 'rate_limited');
      return ask(token, folderId, messageId);
    });
    const small = () =>
      dateStoredMail(t.services, undefined, { perRound: 2, busyWaitsMs: [], sleep: async () => {} });

    expect(await small()).toMatchObject({ dated: 1, failed: 1 });
    expect(asked.mock.calls.map((c) => c[2])).toEqual(['stuck-1', 'free']);
    expect(await refOf(free.documentId)).toMatchObject({ receivedAt: '2025-10-07T09:00:00.000Z' });
    for (const s of stuck) expect(await refOf(s.documentId)).not.toHaveProperty('receivedAt');

    // Once it answers again, the rounds that follow date its mail too.
    asked.mockRestore();
    expect(await small()).toMatchObject({ dated: 2, failed: 0 });
    expect(await small()).toMatchObject({ dated: 1, failed: 0 });
    for (const s of stuck)
      expect(await refOf(s.documentId)).toMatchObject({ receivedAt: '2025-10-06T09:00:00.000Z' });
  });

  it('dates a message stored more often than one command item holds', async () => {
    const { admin } = await covered('Mailbox many copies BV');
    deliver('many', '2025-11-04T09:00:00Z');
    const { documentId } = await storedMail(admin, '2025-11-03', 'many');
    const [first] = await db()
      .select({ ref: financeDocumentSources.sourceRef })
      .from(financeDocumentSources)
      .where(eq(financeDocumentSources.documentId, documentId));
    if (!first) throw new Error('no source row');
    // The same mail stored over and over under its Message-ID: more copies than one item of the command holds.
    await db()
      .insert(financeDocumentSources)
      .values(
        Array.from({ length: 250 }, (_, i) => ({
          burrowId: TEST_BURROW_ID,
          documentId,
          source: 'mail' as const,
          sourceRef: { ...first.ref, attachmentId: `att-many-${i}` },
          seenAt: STORED,
        })),
      );
    const asks = vi.spyOn(fake, 'folderMessage');

    expect(await round()).toMatchObject({ dated: 251, missing: 0, failed: 0 });
    expect(asks).toHaveBeenCalledTimes(1);
    const undated = await db()
      .select({ id: financeDocumentSources.id })
      .from(financeDocumentSources)
      .where(
        and(
          eq(financeDocumentSources.documentId, documentId),
          sql`${financeDocumentSources.sourceRef}->>'receivedAt' is null`,
        ),
      );
    expect(undated).toHaveLength(0);
  });

  it('never lets a later copy’s mail day move an invoice past the day Whombat had it', async () => {
    const { admin } = await covered('Mailbox later copy BV');
    await round();
    deliver('first-copy', '2025-04-20T10:00:00Z');
    // Stored in May from a mail whose own date isn't known yet: it had come in by then.
    const { dossierId, documentId } = await storedMail(admin, '2025-02-10', 'first-copy', {
      storedAt: new Date('2025-05-12T09:00:00Z'),
    });
    // The same file came again in October, forwarded, with that mail's own date.
    const [first] = await db()
      .select({ ref: financeDocumentSources.sourceRef })
      .from(financeDocumentSources)
      .where(eq(financeDocumentSources.documentId, documentId));
    if (!first) throw new Error('no source row');
    await db()
      .insert(financeDocumentSources)
      .values({
        burrowId: TEST_BURROW_ID,
        documentId,
        source: 'mail',
        sourceRef: {
          ...first.ref,
          messageId: 'forwarded',
          rfcMessageId: '<forwarded@example.com>',
          attachmentId: `att-${++seq}`,
          receivedAt: '2025-10-20T10:00:00.000Z',
        },
        seenAt: new Date('2025-10-20T11:00:00Z'),
      });
    const draftId = await drafted(dossierId);

    // Not put in Q4 by the October copy: it waits for the mailbox, on its invoice date.
    expect(await arrival(dossierId)).toMatchObject({ state: 'looking_up', arrivedOn: null });
    expect((await rowOf(draftId))?.entryDate).toBe('2025-02-10');
    await expect(approveAt(draftId)).rejects.toMatchObject(refusedFor('arrival_lookup'));

    // The mailbox says April: it goes in Q2.
    expect(await round()).toMatchObject({ dated: 1, missing: 0, failed: 0 });
    expect(await arrival(dossierId)).toMatchObject({ state: 'late', arrivedOn: '2025-04-20' });
    expect((await liveDraft(dossierId)).entryDate).toBe('2025-04-20');
  });

  it('asks a message’s next place when its first mailbox fails, in the same round', async () => {
    const { admin } = await covered('Mailbox next place BV');
    await round();
    const theirs = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Failing bills');
    const second = await secondMailbox(theirs, 'next@example.com');
    deliver('next', '2025-11-12T09:00:00Z', [label, theirs]);
    const mine = await storedMail(admin, '2025-11-10', 'next', { rfc: '<next@example.com>' });
    const shared = await storedMail(admin, '2025-11-10', 'next', {
      rfc: '<next@example.com>',
      source: second.sourceId,
      connection: second.connectionId,
      folder: theirs,
    });
    const ask = fake.folderMessage.bind(fake);
    const asked = vi.spyOn(fake, 'folderMessage').mockImplementation(async (token, folderId, messageId) => {
      if (folderId === label) throw new Error('mailbox fault');
      return ask(token, folderId, messageId);
    });

    expect(await round()).toMatchObject({ dated: 2, missing: 0, failed: 0 });
    expect(asked.mock.calls.map((c) => c[1])).toEqual([label, theirs]);
    expect(await refOf(mine.documentId)).toMatchObject({ receivedAt: '2025-11-12T09:00:00.000Z' });
    expect(await refOf(shared.documentId)).toMatchObject({ receivedAt: '2025-11-12T09:00:00.000Z' });
  });

  it('asks every copy of a message the round picked, also those past its cap, before marking it missing', async () => {
    const { admin } = await covered('Mailbox capped BV');
    await round();
    const theirs = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Capped bills');
    const second = await secondMailbox(theirs, 'capped@example.com');
    // Only the second mailbox's folder has it; the cap leaves its copy out of the rows the round reads.
    deliver('capped', '2025-11-20T09:00:00Z', [theirs]);
    const mine = await storedMail(admin, '2025-11-18', 'capped', { rfc: '<capped@example.com>' });
    const shared = await storedMail(admin, '2025-11-18', 'capped', {
      rfc: '<capped@example.com>',
      source: second.sourceId,
      connection: second.connectionId,
      folder: theirs,
    });
    const one = () =>
      dateStoredMail(t.services, undefined, { perRound: 1, busyWaitsMs: [], sleep: async () => {} });

    expect(await one()).toMatchObject({ dated: 2, missing: 0, failed: 0 });
    expect(await refOf(mine.documentId)).toMatchObject({ receivedAt: '2025-11-20T09:00:00.000Z' });
    expect(await refOf(mine.documentId)).not.toHaveProperty('receivedAtMissing');
    expect(await refOf(shared.documentId)).toMatchObject({ receivedAt: '2025-11-20T09:00:00.000Z' });
  });

  it('stops asking once Finance is off, and never signs in for a folder no longer read', async () => {
    const { admin } = await covered('Mailbox switched off BV');
    await round();
    const tokens = t.services.google.tokens;
    const off = () => t.commit(IDS.mara, financeSetEnabled, { enabled: false });
    const on = () => t.commit(IDS.mara, financeSetEnabled, { enabled: true });

    // The owner switches Finance off while the round waits for a busy mailbox: it isn't asked again.
    deliver('off-wait', '2025-11-25T09:00:00Z');
    const waited = await storedMail(admin, '2025-11-24', 'off-wait');
    let asked = vi
      .spyOn(fake, 'folderMessage')
      .mockRejectedValueOnce(new GoogleApiError(429, 'Too many requests', 'rate_limited'));
    try {
      const run = await dateStoredMail(t.services, undefined, {
        busyWaitsMs: [1],
        sleep: async () => {
          await off();
        },
      });
      expect(run).toMatchObject({ dated: 0, missing: 0, failed: 0 });
      expect(asked).toHaveBeenCalledTimes(1);
    } finally {
      await on();
    }
    vi.restoreAllMocks();

    // … or when Google refuses the sign-in: no new one is bought.
    asked = vi.spyOn(fake, 'folderMessage').mockImplementationOnce(async () => {
      await off();
      throw new GoogleApiError(401, 'Invalid credentials', 'unauthorized');
    });
    const signIns = vi.spyOn(tokens, 'accessFor');
    try {
      expect(await round()).toMatchObject({ dated: 0, missing: 0, failed: 0 });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(signIns.mock.calls.filter((c) => c[2]?.forceRefresh)).toHaveLength(0);
    } finally {
      await on();
    }
    vi.restoreAllMocks();
    expect(await refOf(waited.documentId)).not.toHaveProperty('receivedAt');
    expect(await refOf(waited.documentId)).not.toHaveProperty('receivedAtMissing');

    // A mailbox whose only folder the owner paused while the round went isn't signed in to.
    const theirs = fake.addUserLabel(FAKE_ACCESS_TOKEN, 'Paused later');
    const later = await secondMailbox(theirs, 'paused-later@example.com');
    deliver('paused-later', '2025-11-26T09:00:00Z', [theirs]);
    const pausedLater = await storedMail(admin, '2025-11-24', 'paused-later', {
      source: later.sourceId,
      connection: later.connectionId,
      folder: theirs,
    });
    const ask = fake.folderMessage.bind(fake);
    vi.spyOn(fake, 'folderMessage').mockImplementation(async (token, folderId, messageId) => {
      const header = await ask(token, folderId, messageId);
      await db()
        .update(financeMailSources)
        .set({ enabled: false })
        .where(eq(financeMailSources.id, later.sourceId));
      return header;
    });
    const signedIn = vi.spyOn(tokens, 'accessFor');
    expect(await round()).toMatchObject({ dated: 1, missing: 0, failed: 0 });
    expect(signedIn.mock.calls.map((c) => c[0])).not.toContain(later.accountId);
    expect(await refOf(waited.documentId)).toMatchObject({ receivedAt: '2025-11-25T09:00:00.000Z' });
    expect(await refOf(pausedLater.documentId)).not.toHaveProperty('receivedAt');
  });

  it('holds a December invoice stored in January while its mail’s day is looked up, as its page says', async () => {
    const { admin } = await covered('Mailbox year end BV');
    await round();
    deliver('year-end', '2026-01-05T09:00:00Z');
    const { dossierId } = await storedMail(admin, '2025-12-15', 'year-end', {
      storedAt: new Date('2026-01-08T09:00:00Z'),
    });
    const draftId = await drafted(dossierId);
    // On its invoice date whatever the mailbox says, but not booked before it said: the page says it looks it up.
    expect((await rowOf(draftId))?.entryDate).toBe('2025-12-15');
    expect(await arrival(dossierId)).toMatchObject({ state: 'looking_up' });
    expect(await todoRow(admin, draftId)).toMatchObject({ group: 'look', waitsOn: 'arrival_lookup' });
    await expect(approveAt(draftId)).rejects.toMatchObject(refusedFor('arrival_lookup'));

    expect(await round()).toMatchObject({ dated: 1, missing: 0, failed: 0 });
    expect(await arrival(dossierId)).toMatchObject({ state: 'late', arrivedOn: '2026-01-05' });
    const live = await liveDraft(dossierId);
    expect(live.entryDate).toBe('2025-12-15');
    await placeLines(live.id);
    expect((await approveAt(live.id)).status).toBe('ok');
  });
});
