/**
 * The assistant's Finance tools in real turns (docs/architecture/finance.md, “Assistant”): in the owner's own Chat turn
 * it reads the overview and a document's text, fills in a dossier's fields with where it read them, drafts a booking
 * as its own, and posting it waits for the owner's card, whose yes posts exactly that booking; the tools are neither
 * served nor run in a turn a member asked for, in a channel, or while Finance is off, and the switch stays the owner's.
 * The signed log keeps ids and counts, never the amounts or names. Needs Postgres: turns, approvals, dossiers, drafts
 * and the journal are rows, and every change goes through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { FINANCE_TOOL_NAMES, type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { and, asc, eq, gte } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import { createChannel } from '../../channels/commands';
import { addTestMember } from '../../channels/testing';
import { decideApproval } from '../../commands/approvals';
import { sendMessage } from '../../commands/messages';
import {
  approvals,
  dispatches,
  events,
  financeAccounts,
  financeDocumentPages,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeProposals,
} from '../../db/schema/index';
import { callTool, mcpToolList } from '../../mcp/server';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { agentTokenFor } from '../../test/tokens';
import { financeCreateAdministration, financeSetEnabled } from '../commands/settings';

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
  options: { askedById?: string; capped?: boolean; trigger?: 'dm' | 'mention' | 'automation' } = {},
): Promise<AgentAuth> {
  const messageId = await post(conversationId, 'Can you look at my books?');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, conversationId, {
    trigger: options.trigger ?? 'dm',
    messageId,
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

/** An invoice the documents part read, waiting for the owner's check, with its PDF's text. */
async function seedDossier(): Promise<void> {
  documentId = newId('financeDocument');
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
  dossierId = newId('financeDossier');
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
        { field: 'supplier.name', value: SUPPLIER, evidence: { documentId, page: 1 } },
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
