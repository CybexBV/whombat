/**
 * The assistant's Finance tools in real turns (docs/architecture/finance.md, “Assistant”): in the owner's own Chat turn
 * it reads the overview and a document's text, fills in a dossier's fields with where it read them, drafts a booking
 * as its own, and posting it waits for the owner's card, whose yes posts exactly that booking; the tools are neither
 * served nor run in a turn a member asked for, in a channel or a branch room, in a turn Whombat woke by itself, or while
 * Finance is off, and the switch stays the owner's. The signed log keeps ids and counts, never the amounts or names; a
 * card's words stay on the card (the Inbox, search and a member's copy say only which act it was); a session Finance's
 * tools ran in goes on only in another Finance turn, the engine's search of past sessions is off wherever others read
 * the answer, and a turn continuing a session a Finance tool was called in writes nothing to memory; a read that
 * Finance was switched off during answers `finance_off`; and Finance's two signers run only their own background
 * commands.
 * Needs Postgres: turns, approvals, dossiers, drafts, sessions and the journal are rows, and every change goes through
 * the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type DispatchTrigger, FINANCE_TOOL_NAMES, type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { and, asc, eq, gte } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeCardWaits } from '../../approvals/finance-card';
import type { AgentAuth } from '../../auth/agent-tokens';
import { createChannel } from '../../channels/commands';
import { addTestMember } from '../../channels/testing';
import { decideApproval } from '../../commands/approvals';
import { sendMessage } from '../../commands/messages';
import { loadBurrowRow } from '../../commit/pipeline';
import { drizzleFor } from '../../db/client';
import {
  approvals,
  dispatches,
  events,
  financeAccounts,
  financeCounterparties,
  financeDocumentPages,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeModule,
  financeProposals,
  notifications,
  searchDocuments,
} from '../../db/schema/index';
import { thePersonAccountId } from '../../domain/the-person';
import { needsYou } from '../../home/overview';
import { callTool, mcpToolList } from '../../mcp/server';
import { approvalForMember } from '../../members/approval-view';
import { loadPrincipalRow } from '../../read/principals';
import { toApproval } from '../../read/work';
import { workOverview } from '../../read/work-overview';
import { withToolActivity } from '../../runtime/activity-mcp';
import { buildDispatchContext } from '../../runtime/context';
import { chooseSession, claimedSession } from '../../runtime/sessions';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { afterFirst } from '../../test/after-first';
import { useTestServer } from '../../test/harness';
import { agentTokenFor } from '../../test/tokens';
import { financeCreateAdministration, financeSetEnabled } from '../commands/settings';
import { financeMailPrincipal } from '../mail/principal';
import { financePrincipal } from '../principal';

const t = useTestServer({ seed: true });
const CHAT = IDS.dmDusty;
const db = () => t.services.db;
const now = () => new Date();

const SUPPLIER = 'Acme Supplies B.V.';
const NUMBER = '2027-001';

let holding = '';
let expense = '';
let liability = '';
let dossierId = '';
let documentId = '';
let started = new Date();

async function post(conversationId: string, text: string): Promise<string> {
  const res = await t.commit(IDS.mara, sendMessage, { conversationId, text });
  if (res.status !== 'ok') throw new Error(`not posted: ${res.status}`);
  return res.result.id;
}

/** A turn of Dusty's, woken by the owner's message in their Chat unless said otherwise. */
async function turn(
  conversationId: string = CHAT,
  options: { askedById?: string; capped?: boolean; trigger?: DispatchTrigger; ownThread?: boolean } = {},
): Promise<AgentAuth> {
  const messageId = await post(conversationId, 'Can you look at my books?');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, conversationId, {
    trigger: options.trigger ?? 'dm',
    messageId,
    // A thread of its own: the cards earlier tests left in the Chat aren't in its view.
    ...(options.ownThread ? { threadRootId: messageId } : {}),
  });
  if (options.askedById || options.capped)
    await db()
      .update(dispatches)
      .set({ askedById: options.askedById ?? null, capped: options.capped ?? false })
      .where(eq(dispatches.id, dispatchId));
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

async function call(auth: AgentAuth, name: string, args: Record<string, unknown>) {
  const res = await callTool(t.services, auth, name, args);
  return {
    isError: res.isError === true,
    // biome-ignore lint/suspicious/noExplicitAny: a tool's answer, read by the test
    body: (res.structuredContent ?? {}) as any,
  };
}

const served = async (auth: AgentAuth) =>
  (await mcpToolList(t.services, auth.agentId, auth.dispatchId)).map((tool) => tool.name);

/** The owner pressed Try again on a turn: a `retry` of it, in the same place. */
async function retryOf(auth: AgentAuth): Promise<AgentAuth> {
  const [earlier] = await db().select().from(dispatches).where(eq(dispatches.id, auth.dispatchId));
  const { dispatchId } = await agentTokenFor(
    t.services,
    t.burrowId,
    IDS.dusty,
    earlier?.conversationId ?? CHAT,
    {
      trigger: 'retry',
      messageId: earlier?.messageId ?? null,
    },
  );
  await db().update(dispatches).set({ retryOfId: auth.dispatchId }).where(eq(dispatches.id, dispatchId));
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

/** Neither served nor run. */
async function refused(auth: AgentAuth): Promise<void> {
  const list = await served(auth);
  for (const name of FINANCE_TOOL_NAMES) expect(list, name).not.toContain(name);
  const res = await call(auth, 'finance_overview', {});
  expect(res.isError).toBe(true);
}

/** A draft of the assistant's with these lines, and the card that asks to post it. */
async function askToPost(lines: Record<string, unknown>[], description: string) {
  const mine = await turn();
  const drafted = await call(mine, 'finance_propose', {
    administrationId: holding,
    kind: 'memorial',
    entryDate: '2027-01-30',
    description,
    lines,
  });
  expect(drafted.isError, JSON.stringify(drafted.body)).toBe(false);
  const proposal = drafted.body.proposal;
  const asked = await call(mine, 'finance_post', {
    proposalId: proposal.id,
    expectedVersion: proposal.version,
  });
  expect(asked.body.status).toBe('pending_approval');
  const [card] = await db().select().from(approvals).where(eq(approvals.id, asked.body.approvalId));
  if (!card) throw new Error('no card');
  return { proposal, card };
}

/** An invoice the documents part read, waiting for the owner's check, with its PDF's text. */
async function seedDossier(): Promise<void> {
  ({ dossierId, documentId } = await newDossier());
}

/** A purchase invoice in the holding waiting for review, with its one page of text. */
async function newDossier(): Promise<{ dossierId: string; documentId: string }> {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/pdf',
      originalName: 'factuur.pdf',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      textExtracted: true,
      pageCount: 1,
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  await db()
    .insert(financeDocumentPages)
    .values({
      burrowId: TEST_BURROW_ID,
      documentId,
      page: 1,
      text: `Factuur ${NUMBER} van ${SUPPLIER}. Totaal € 121,00`,
      createdAt: now(),
    });
  const fields: InvoiceFields = { ...emptyInvoiceFields(), documentType: 'invoice', currency: 'EUR' };
  const dossierId = newId('financeDossier');
  await db().insert(financeDossiers).values({
    id: dossierId,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    kind: 'purchase_invoice',
    status: 'needs_review',
    fields,
    createdAt: now(),
    updatedAt: now(),
  });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId, documentId, role: 'pdf', createdAt: now() });
  return { dossierId, documentId };
}

beforeAll(async () => {
  started = new Date();
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
  const made = await t.commit(IDS.mara, financeCreateAdministration, {
    name: 'Holding',
    legalName: 'Voorbeeld Holding B.V.',
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: '12345678',
    vatId: 'NL000099998B57',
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
  if (made.status !== 'ok') throw new Error('no administration');
  holding = made.result.id;
  const accounts = await db()
    .select()
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, holding))
    .orderBy(asc(financeAccounts.code));
  expense = accounts.find((a) => a.type === 'expense' && !a.role)?.code ?? '';
  liability = accounts.find((a) => a.type === 'liability' && !a.role)?.code ?? '';
  expect([expense, liability].every(Boolean)).toBe(true);
  await seedDossier();
});

describe('in the owner’s own turn', () => {
  it('serves every Finance tool and reads the books as the owner’s screens show them', async () => {
    const mine = await turn();
    expect(await served(mine)).toEqual(expect.arrayContaining([...FINANCE_TOOL_NAMES]));
    const all = await call(mine, 'finance_overview', {});
    expect(all.isError, JSON.stringify(all.body)).toBe(false);
    expect(all.body.administrations.map((a: { id: string }) => a.id)).toEqual([holding]);
    const one = await call(mine, 'finance_overview', { administrationId: holding });
    expect(one.body.administration.administration.id).toBe(holding);
    expect(one.body.administration.accounts.map((a: { code: string }) => a.code)).toContain(expense);
    const text = await call(mine, 'finance_document_text', { documentId });
    expect(text.body).toMatchObject({ status: 'read', truncated: false });
    expect(text.body.pages[0].text).toContain(NUMBER);
  });

  it('fills in a dossier’s fields as its own, with where it read them, and leaves the owner’s alone', async () => {
    const mine = await turn();
    const [before] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId));
    const set = await call(mine, 'finance_set_fields', {
      dossierId,
      expectedVersion: before?.version,
      values: [
        {
          field: 'invoiceNumber',
          value: NUMBER,
          evidence: { documentId, page: 1, text: `Factuur ${NUMBER}` },
        },
        { field: 'supplier.name', value: SUPPLIER, evidence: { documentId, page: 1, text: SUPPLIER } },
      ],
    });
    expect(set.isError, JSON.stringify(set.body)).toBe(false);
    expect(set.body.status).toBe('ok');
    const [after] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dossierId));
    expect(after?.fields.invoiceNumber).toBe(NUMBER);
    expect(after?.evidence.invoiceNumber).toMatchObject({ source: 'assistant', documentId, page: 1 });
    expect(after?.evidence['supplier.name']).toMatchObject({ source: 'assistant', documentId });

    // A value from a document that isn't the dossier's is refused.
    const elsewhere = await call(mine, 'finance_set_fields', {
      dossierId,
      expectedVersion: after?.version,
      values: [{ field: 'dueDate', value: '2027-02-15', evidence: { documentId: 'fdoc_other' } }],
    });
    expect(elsewhere.isError).toBe(true);
  });

  it('sets a value only with the words it was read from, on the page it names', async () => {
    const own = await newDossier();
    const mine = await turn();
    const version = async () =>
      (await db().select().from(financeDossiers).where(eq(financeDossiers.id, own.dossierId)))[0]?.version;
    const total = async (evidence?: Record<string, unknown>) =>
      call(mine, 'finance_set_fields', {
        dossierId: own.dossierId,
        expectedVersion: await version(),
        values: [{ field: 'totalGross', value: 12100, ...(evidence ? { evidence } : {}) }],
      });
    const start = await version();
    for (const refused of [
      await total(),
      await total({ documentId: own.documentId, page: 1 }),
      await total({ documentId: own.documentId, page: 1, text: 'Totaal € 999,00' }),
      await total({ documentId: own.documentId, page: 2, text: 'Totaal € 121,00' }),
    ])
      expect(refused.isError, JSON.stringify(refused.body)).toBe(true);
    expect(await version()).toBe(start);
    // As they are on the page, whatever the spacing and case.
    const set = await total({ documentId: own.documentId, text: 'totaal €121,00' });
    expect(set.isError, JSON.stringify(set.body)).toBe(false);
    const [after] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, own.dossierId));
    expect(after?.fields.totalGross).toBe(12100);
    expect(after?.evidence.totalGross).toMatchObject({ source: 'assistant', documentId: own.documentId });
  });

  it('takes another currency as one change with the amounts, read as the same amounts in its decimals', async () => {
    const own = await newDossier();
    const mine = await turn();
    const read = async () =>
      (await db().select().from(financeDossiers).where(eq(financeDossiers.id, own.dossierId)))[0];
    const evidence = { documentId: own.documentId, page: 1, text: 'Totaal € 121,00' };
    const set = async (values: { field: string; value: unknown }[]) =>
      call(mine, 'finance_set_fields', {
        dossierId: own.dossierId,
        expectedVersion: (await read())?.version,
        values: values.map((v) => ({ ...v, evidence })),
      });
    const amounts = await set([
      { field: 'totalGross', value: 150000 },
      { field: 'vat', value: [{ vatCode: null, rate: null, base: 123900, vat: 26100 }] },
    ]);
    expect(amounts.isError, JSON.stringify(amounts.body)).toBe(false);
    const yen = await set([{ field: 'currency', value: 'JPY' }]);
    expect(yen.isError, JSON.stringify(yen.body)).toBe(false);
    expect((await read())?.fields).toMatchObject({
      currency: 'JPY',
      totalGross: 1500,
      vat: [{ base: 1239, vat: 261 }],
    });
    // Given with the currency, an amount is taken as it is in it.
    const back = await set([
      { field: 'currency', value: 'EUR' },
      { field: 'totalGross', value: 151000 },
    ]);
    expect(back.isError, JSON.stringify(back.body)).toBe(false);
    expect((await read())?.fields).toMatchObject({
      currency: 'EUR',
      totalGross: 151000,
      vat: [{ base: 123900, vat: 26100 }],
    });
    // Cents yen can't hold: refused rather than rounded.
    await set([{ field: 'totalGross', value: 151050 }]);
    const before = await read();
    expect((await set([{ field: 'currency', value: 'JPY' }])).isError).toBe(true);
    expect((await read())?.fields).toEqual(before?.fields);
  });

  it('drafts a booking as its own, and posting it waits for the owner’s yes on a card with exactly that booking', async () => {
    const mine = await turn();
    const drafted = await call(mine, 'finance_propose', {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2027-01-31',
      description: 'Office chairs',
      lines: [
        { accountCode: expense, debit: 12100, description: 'Office chairs' },
        { accountCode: liability, credit: 12100, description: 'Office chairs' },
      ],
    });
    expect(drafted.isError, JSON.stringify(drafted.body)).toBe(false);
    const proposal = drafted.body.proposal;
    expect(proposal).toMatchObject({ status: 'draft', madeBy: 'assistant', problems: [] });

    const asked = await call(mine, 'finance_post', {
      proposalId: proposal.id,
      expectedVersion: proposal.version,
    });
    expect(asked.isError, JSON.stringify(asked.body)).toBe(false);
    expect(asked.body.status).toBe('pending_approval');
    expect(await db().select().from(financeEntries).where(eq(financeEntries.adminId, holding))).toEqual([]);

    const [card] = await db().select().from(approvals).where(eq(approvals.id, asked.body.approvalId));
    expect(card?.keyId).toBe('billing.write');
    expect(card?.action).toMatchObject({ type: 'custom', params: { data: { finance: 'post' } } });
    // The card shows the booking; its title says what kind of change it is, without amounts.
    const lines = card?.whatHappens.join('\n') ?? '';
    expect(lines).toContain('€121,00');
    expect(lines).toContain(expense);
    expect(lines).toContain('2027-01-31');
    expect(card?.title).toContain('Holding');
    expect(card?.title).not.toContain('121');

    const yes = await t.commit(IDS.mara, decideApproval, { number: card?.number, decision: 'approve' });
    expect(yes.status).toBe('ok');
    await t.services.background.settle();
    const [done] = await db()
      .select()
      .from(approvals)
      .where(eq(approvals.id, card?.id ?? ''));
    expect(done?.execution.state, JSON.stringify(done?.execution)).toBe('succeeded');
    const [posted] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposal.id));
    expect(posted?.status).toBe('posted');
    const journal = await db().select().from(financeEntries).where(eq(financeEntries.adminId, holding));
    expect(journal).toHaveLength(1);

    // The entry's trail names the card's yes.
    const trail = await call(mine, 'finance_entries', { entryId: journal[0]?.id });
    expect(trail.body.trail.approval).toMatchObject({ decisionRef: card?.id, version: proposal.version });
  });

  it('asks no yes for a draft that can’t be posted: the assistant hears what is wrong instead', async () => {
    const mine = await turn();
    const drafted = await call(mine, 'finance_propose', {
      administrationId: holding,
      kind: 'memorial',
      entryDate: '2027-01-29',
      description: 'Desk lamp',
      lines: [
        { accountCode: expense, debit: 10000, description: 'Desk lamp' },
        { accountCode: liability, credit: 9000, description: 'Desk lamp' },
      ],
    });
    expect(drafted.isError, JSON.stringify(drafted.body)).toBe(false);
    const proposal = drafted.body.proposal;
    expect(proposal.problems).toContain('unbalanced');

    const cardsBefore = (await db().select({ id: approvals.id }).from(approvals)).length;
    const asked = await call(mine, 'finance_post', {
      proposalId: proposal.id,
      expectedVersion: proposal.version,
    });
    expect(asked.isError).toBe(true);
    expect(asked.body.error.details).toMatchObject({ code: 'proposal_problems' });
    expect(asked.body.error.details.problems).toContain('unbalanced');
    expect((await db().select({ id: approvals.id }).from(approvals)).length).toBe(cardsBefore);
  });

  it('asks no yes for a draft that no longer fits what it books', async () => {
    const moved = newId('financeDossier');
    await db()
      .insert(financeDossiers)
      .values({
        id: moved,
        burrowId: TEST_BURROW_ID,
        adminId: holding,
        kind: 'purchase_invoice',
        status: 'ready',
        fields: { ...emptyInvoiceFields(), documentType: 'invoice', currency: 'EUR' },
        createdAt: now(),
        updatedAt: now(),
      });
    const mine = await turn();
    const drafted = await call(mine, 'finance_propose', {
      administrationId: holding,
      kind: 'purchase',
      entryDate: '2027-01-28',
      description: 'Paper',
      dossierId: moved,
      lines: [
        { accountCode: expense, debit: 5000, description: 'Paper' },
        { accountCode: liability, credit: 5000, description: 'Paper' },
      ],
    });
    expect(drafted.isError, JSON.stringify(drafted.body)).toBe(false);
    const proposal = drafted.body.proposal;
    expect(proposal.problems).toEqual([]);
    // The document went back to be checked after the draft was made: posting would book what it no longer says.
    await db().update(financeDossiers).set({ status: 'needs_review' }).where(eq(financeDossiers.id, moved));
    const cardsBefore = (await db().select({ id: approvals.id }).from(approvals)).length;
    const asked = await call(mine, 'finance_post', {
      proposalId: proposal.id,
      expectedVersion: proposal.version,
    });
    expect(asked.isError).toBe(true);
    expect(asked.body.error.details).toMatchObject({ code: 'draft_outdated' });
    expect((await db().select({ id: approvals.id }).from(approvals)).length).toBe(cardsBefore);
  });

  it('names the rate on a card that drafts an invoice in another currency; a rate of zero isn’t asked; the draft is the assistant’s', async () => {
    const party = newId('financeCounterparty');
    await db()
      .insert(financeCounterparties)
      .values({
        id: party,
        burrowId: TEST_BURROW_ID,
        name: 'Example Trading B.V.',
        nameNorm: 'example trading',
        country: 'NL',
        defaultAccountCode: { [holding]: expense },
        createdAt: now(),
        updatedAt: now(),
      });
    const dollars = newId('financeDossier');
    const empty = emptyInvoiceFields();
    await db()
      .insert(financeDossiers)
      .values({
        id: dollars,
        burrowId: TEST_BURROW_ID,
        adminId: holding,
        kind: 'purchase_invoice',
        // Checked, and waiting only for its rate: booking drafts nothing in another currency without one.
        status: 'ready',
        counterpartyId: party,
        fields: {
          ...empty,
          documentType: 'invoice',
          currency: 'USD',
          invoiceNumber: 'INV-7731',
          issueDate: '2026-11-20',
          supplier: { ...empty.supplier, name: 'Example Trading B.V.' },
          totalNet: 2000,
          totalVat: 420,
          totalGross: 2420,
          vat: [{ vatCode: null, rate: '21', base: 2000, vat: 420 }],
        },
        createdAt: now(),
        updatedAt: now(),
      });
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, dollars));
    const expectedVersion = row?.version ?? 0;
    const mine = await turn();
    const cards = async () => (await db().select({ id: approvals.id }).from(approvals)).length;
    const before = await cards();
    const zero = await call(mine, 'finance_dossier_act', {
      dossierId: dollars,
      act: { action: 'ready', expectedVersion, fxRate: '0' },
    });
    expect(zero.isError).toBe(true);
    expect(await cards()).toBe(before);

    const asked = await call(mine, 'finance_dossier_act', {
      dossierId: dollars,
      act: { action: 'ready', expectedVersion, fxRate: '0.9' },
    });
    expect(asked.body.status, JSON.stringify(asked.body)).toBe('pending_approval');
    const [card] = await db().select().from(approvals).where(eq(approvals.id, asked.body.approvalId));
    // What the yes does names the rate it drafts at.
    const rate = card?.whatHappens.find((line) => line.includes(' 0.9 '));
    expect(rate).toContain('EUR');
    expect(rate).toContain('USD');

    const yes = await t.commit(IDS.mara, decideApproval, { number: card?.number, decision: 'approve' });
    expect(yes.status).toBe('ok');
    await t.services.background.settle();
    const [done] = await db()
      .select()
      .from(approvals)
      .where(eq(approvals.id, card?.id ?? ''));
    expect(done?.execution.state, JSON.stringify(done?.execution)).toBe('succeeded');
    const drafts = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, dollars), eq(financeProposals.status, 'draft')));
    expect(drafts.map((d) => d.madeBy)).toEqual(['assistant']);
    expect(drafts[0]?.lines.some((l) => l.fxRate === '0.9' && l.fxSource === 'manual')).toBe(true);
  });

  it('keeps the amounts, names and numbers out of the signed log', async () => {
    const rows = await db()
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), gte(events.createdAt, started)));
    const finance = rows.filter((e) => e.type.startsWith('finance.') || e.type.startsWith('approval.'));
    expect(finance.length).toBeGreaterThan(0);
    const signed = JSON.stringify(finance.map((e) => [e.type, e.text, e.where, e.payload]));
    for (const secret of ['12100', '121,00', SUPPLIER, NUMBER, 'Office chairs'])
      expect(signed).not.toContain(secret);
  });

  it('shows every line of the draft on its card, in the business’s currency, with the version the yes posts', async () => {
    const lines = Array.from({ length: 7 }, (_, i) => [
      { accountCode: expense, debit: 1001 + i, description: 'Desk lamp' },
      { accountCode: liability, credit: 1001 + i, description: 'Desk lamp' },
    ]).flat();
    const { proposal, card } = await askToPost(lines, 'Desk lamps');
    const shown = card.whatHappens.filter((line) => line.startsWith(expense) || line.startsWith(liability));
    expect(shown).toHaveLength(lines.length);
    for (let i = 0; i < 7; i++) expect(shown.join('\n')).toContain(`€10,${String(i + 1).padStart(2, '0')}`);
    expect(card.whatHappens.join('\n')).toContain(`version ${proposal.version}`);
  });

  it('keeps a card’s words on the card: Inbox, search, a member’s copy and the log name only the act', async () => {
    const { card } = await askToPost(
      [
        { accountCode: expense, debit: 4321, description: 'Printer ink' },
        { accountCode: liability, credit: 4321, description: 'Printer ink' },
      ],
      'Printer ink',
    );
    expect(card.title).toContain('Holding');
    await t.services.background.settle();
    // The Inbox row, which a push previews, says only that a Finance step waits.
    const inbox = await db().select().from(notifications).where(eq(notifications.approvalId, card.id));
    expect(inbox.length).toBeGreaterThan(0);
    for (const row of inbox) expect(row.text).toBe(financeCardWaits(null));
    // Search never finds it.
    expect(await db().select().from(searchDocuments).where(eq(searchDocuments.id, card.id))).toEqual([]);
    // A member's copy names the kind of change only.
    const member = approvalForMember(toApproval(card));
    expect(member.target).toBe('');
    expect(JSON.stringify(member)).not.toMatch(/Holding|43,21|Printer ink/);

    // A no with a note: the log keeps neither the note nor the card's words.
    const no = await t.commit(IDS.mara, decideApproval, {
      number: card.number,
      decision: 'decline',
      note: 'Printer ink from Holding’s other supplier',
    });
    expect(no.status).toBe('ok');
    await t.services.background.settle();
    const signed = await db().select().from(events).where(eq(events.approvalId, card.id));
    expect(signed.map((e) => e.type)).toEqual(
      expect.arrayContaining(['approval.requested', 'approval.declined']),
    );
    const declined = signed.find((e) => e.type === 'approval.declined');
    expect(declined?.payload).toMatchObject({ note: null });
    expect(declined?.text).toContain('post a booking in Finance');
    const words = JSON.stringify(signed.map((e) => [e.text, e.where, e.payload]));
    for (const secret of ['Holding', '4321', '43,21', 'Printer ink']) expect(words).not.toContain(secret);
    expect(await db().select().from(searchDocuments).where(eq(searchDocuments.id, card.id))).toEqual([]);
  });

  it('is said yes to only on the approval itself: the Inbox offers Open, nothing runs tonight, the work list asks no yes', async () => {
    const { card } = await askToPost(
      [
        { accountCode: expense, debit: 2500, description: 'Desk lamp' },
        { accountCode: liability, credit: 2500, description: 'Desk lamp' },
      ],
      'Desk lamp',
    );
    const burrow = await loadBurrowRow(db(), TEST_BURROW_ID);
    const owner = await loadPrincipalRow(db(), IDS.mara);
    if (!burrow || !owner) throw new Error('no owner');
    // The Inbox's row: Open, to the approval with every line, and no yes of its own.
    const item = (await needsYou(t.services, { burrow, principal: owner })).find(
      (i) => i.approvalNumber === card.number,
    );
    expect(item?.actions.map((a) => a.kind)).toEqual(['open']);
    expect(item?.actions[0]?.href).toBe(`/chat?approval=${card.number}`);
    // Its words stay on the card: the row says only that a Finance step waits.
    expect(item?.title).toBe(financeCardWaits(null));
    expect(JSON.stringify(item)).not.toMatch(/Holding|25,00|Desk lamp/);
    // A yes for tonight would book a draft that may change before then.
    await expect(
      t.commit(IDS.mara, decideApproval, {
        number: card.number,
        decision: 'approve',
        executeAt: new Date(now().getTime() + 3_600_000).toISOString(),
      }),
    ).rejects.toThrow(/now or not at all/);
    // The work list's item can be opened or declined, not approved.
    const work = await workOverview(t.services, owner, TEST_BURROW_ID);
    const listed = work.sections
      .flatMap((section) => section.items)
      .find((i) => i.refs?.approvalNumber === card.number);
    expect(listed?.actions).toEqual(['decline', 'open']);
    expect(JSON.stringify(listed)).not.toMatch(/Holding|25,00|Desk lamp/);
    // On the approval itself the yes posts it.
    const yes = await t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve' });
    expect(yes.status).toBe('ok');
  });
});

describe('anywhere else', () => {
  it('a turn a member asked for, or a channel’s: not served, and refused when called', async () => {
    const member = await addTestMember(t, 'Noor', 'talk', IDS.mara);
    const asked = await turn(CHAT, { askedById: member });
    const capped = await turn(CHAT, { capped: true });
    const made = await t.commit(IDS.mara, createChannel, { name: 'general' });
    if (made.status !== 'ok') throw new Error('no channel');
    const channel = await turn(made.result.conversationId, { trigger: 'mention' });
    const step = await turn(CHAT, { trigger: 'automation' });
    for (const auth of [asked, capped, channel, step]) {
      const list = await served(auth);
      for (const name of FINANCE_TOOL_NAMES) expect(list, name).not.toContain(name);
      const res = await call(auth, 'finance_overview', {});
      expect(res.isError).toBe(true);
      expect(['forbidden', 'not_allowed']).toContain(res.body.error?.code);
    }
  });

  it('a branch room, or a turn Whombat or the assistant woke by itself: not served, and refused when called', async () => {
    await refused(await turn(IDS.general, { trigger: 'mention' }));
    for (const trigger of ['schedule', 'notify', 'task_finished'] as const)
      await refused(await turn(CHAT, { trigger }));
  });

  it('a retry counts only when the turn it tries again did', async () => {
    const again = await retryOf(await turn());
    expect(await served(again)).toEqual(expect.arrayContaining([...FINANCE_TOOL_NAMES]));
    expect(await served(await retryOf(again))).toEqual(expect.arrayContaining([...FINANCE_TOOL_NAMES]));
    await refused(await retryOf(await turn(CHAT, { trigger: 'schedule' })));
  });

  it('a session Finance’s tools ran in goes on only in another turn served Finance', async () => {
    const owner = await thePersonAccountId(db(), TEST_BURROW_ID);
    const root = await post(CHAT, 'What do I owe this month?');
    const session = `hermes:finance-${newId('dispatch')}`;
    const at = now();
    const base = {
      burrowId: TEST_BURROW_ID,
      agentId: IDS.dusty,
      mode: 'reply' as const,
      conversationId: CHAT,
      threadRootId: root,
      onBehalfOfAccountId: owner,
    };
    await db()
      .insert(dispatches)
      .values({
        ...base,
        id: newId('dispatch'),
        trigger: 'dm',
        state: 'done',
        messageId: root,
        providerSessionId: session,
        servedTools: ['post_message', ...FINANCE_TOOL_NAMES],
        claimedAt: at,
        finishedAt: at,
        createdAt: at,
      });
    const nextId = newId('dispatch');
    const [next] = await db()
      .insert(dispatches)
      .values({ ...base, id: nextId, trigger: 'dm', state: 'queued', messageId: root, createdAt: now() })
      .returning();
    if (!next) throw new Error('no turn');
    // The thread's next turn, served Finance, carries it on; one served less (Finance off since) starts afresh.
    expect(await chooseSession(db(), next, ['post_message', ...FINANCE_TOOL_NAMES])).toBe(session);
    expect(await chooseSession(db(), next, ['post_message'])).toBeNull();

    // A turn the assistant woke by itself doesn't keep that session, even as its own retry.
    const [woken] = await db()
      .insert(dispatches)
      .values({
        ...base,
        id: newId('dispatch'),
        trigger: 'schedule',
        state: 'queued',
        providerSessionId: session,
        createdAt: now(),
      })
      .returning();
    if (!woken) throw new Error('no turn');
    const kept = await db().transaction((tx) =>
      claimedSession({ tx, services: t.services, background: () => {}, now: now() }, woken, {
        capped: false,
        engine: 'hermes',
        hidden: [],
      }),
    );
    expect(kept).toBeNull();
  });

  it('the engine’s search of past sessions is off in every turn once Finance was on, the owner’s Chat included', async () => {
    const made = await t.commit(IDS.mara, createChannel, { name: 'books-elsewhere' });
    if (made.status !== 'ok') throw new Error('no channel');
    const channel = made.result.conversationId;
    const pastSessions = async (auth: AgentAuth) => {
      const [row] = await db().select().from(dispatches).where(eq(dispatches.id, auth.dispatchId));
      if (!row) throw new Error('no turn');
      return (await buildDispatchContext(t.services, row)).pastSessions;
    };
    // The owner's own words in a channel or a branch room, and an automation posting in a channel: members read along.
    expect(await pastSessions(await turn(channel, { trigger: 'mention' }))).toBe(false);
    expect(await pastSessions(await turn(IDS.general, { trigger: 'mention' }))).toBe(false);
    expect(await pastSessions(await turn(channel, { trigger: 'automation' }))).toBe(false);
    // The owner's private Chat too, whatever woke the turn: what the search finds reaches Whombat too late to mark the
    // reply built on it.
    expect(await pastSessions(await turn())).toBe(false);
    expect(await pastSessions(await turn(CHAT, { trigger: 'schedule' }))).toBe(false);
    // Switched off, the sessions still hold what Finance gave back.
    await t.commit(IDS.mara, financeSetEnabled, { enabled: false });
    try {
      expect(await pastSessions(await turn(channel, { trigger: 'mention' }))).toBe(false);
      expect(await pastSessions(await turn())).toBe(false);
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }
    // A box that never had Finance searches as before.
    await db().delete(financeModule).where(eq(financeModule.burrowId, TEST_BURROW_ID));
    try {
      expect(await pastSessions(await turn(channel, { trigger: 'mention' }))).toBeUndefined();
      expect(await pastSessions(await turn())).toBeUndefined();
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }
  });

  it('a turn that continues a session a Finance tool was called in writes nothing to memory; one only offered it does', async () => {
    const memoryWrites = async (auth: AgentAuth) => {
      const [row] = await db().select().from(dispatches).where(eq(dispatches.id, auth.dispatchId));
      if (!row) throw new Error('no turn');
      return (await buildDispatchContext(t.services, row)).memoryWrites;
    };
    const inSession = async (auth: AgentAuth, session: string, state: 'done' | 'queued') =>
      db()
        .update(dispatches)
        .set({ providerSessionId: session, state, ...(state === 'done' ? { finishedAt: now() } : {}) })
        .where(eq(dispatches.id, auth.dispatchId));
    // The first turn of a session: nothing to keep out yet. It reads the books, through the server's own record.
    const books = await turn(CHAT, { ownThread: true });
    expect(await memoryWrites(books)).toBeUndefined();
    const read = await withToolActivity(t.services, books, 'finance_overview', {}, () =>
      callTool(t.services, books, 'finance_overview', {}),
    );
    expect(read.isError).not.toBe(true);
    const used = `hermes:books-${newId('dispatch')}`;
    await inSession(books, used, 'done');
    const next = await turn(CHAT, { ownThread: true });
    await inSession(next, used, 'queued');
    expect(await memoryWrites(next)).toBe(false);

    // A session whose turns were offered Finance but never called it keeps memory as ever.
    const chat = await turn(CHAT, { ownThread: true });
    await withToolActivity(t.services, chat, 'post_message', {}, async () => ({ content: [] }));
    const offered = `hermes:chat-${newId('dispatch')}`;
    await inSession(chat, offered, 'done');
    const later = await turn(CHAT, { ownThread: true });
    await inSession(later, offered, 'queued');
    expect(await memoryWrites(later)).toBeUndefined();
  });

  it('Finance’s own signers run only their own background commands; no other system signer acts on the books', async () => {
    const finance = await financePrincipal.ensure(t.services, TEST_BURROW_ID);
    const mail = await financeMailPrincipal.ensure(t.services, TEST_BURROW_ID);
    for (const signer of [finance, mail]) {
      await expect(t.commit(signer, financeSetEnabled, { enabled: false })).rejects.toThrow(/owner/);
      await expect(
        t.commit(signer, financeCreateAdministration, {
          name: 'Trading',
          legalName: 'Example Trading B.V.',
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
        }),
      ).rejects.toThrow(/owner/);
    }
  });

  it('answers finance_off for a read that Finance was switched off during', async () => {
    const mine = await turn();
    // The owner switches Finance off on another device right after the tool read the dossiers.
    const paused = {
      ...t.services,
      db: drizzleFor(
        afterFirst(
          t.services.sql,
          (q) => q.includes('from "finance_dossiers"'),
          async () => {
            await t.commit(IDS.mara, financeSetEnabled, { enabled: false });
          },
        ),
      ),
    };
    try {
      const res = await callTool(paused, mine, 'finance_dossiers', {});
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({ error: { details: { code: 'finance_off' } } });
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }
  });

  it('while Finance is off: not served; and only the owner turns it on or off', async () => {
    await expect(t.commit(IDS.dusty, financeSetEnabled, { enabled: false })).rejects.toThrow();
    await t.commit(IDS.mara, financeSetEnabled, { enabled: false });
    try {
      const mine = await turn();
      const list = await served(mine);
      for (const name of FINANCE_TOOL_NAMES) expect(list, name).not.toContain(name);
      expect((await call(mine, 'finance_overview', {})).isError).toBe(true);
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }
  });
});
