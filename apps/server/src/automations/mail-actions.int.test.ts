/**
 * What a mail-arrives automation may do with the person's connections, end to end against real Postgres (testing/mail.ts):
 * the actions a run proposes, the approval card a person says yes to (in Whombat's words, asked again when the actions
 * or the connection change), the calls that follow only after it, and how each call's outcome settles the step.
 */ import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { turnPrompt } from '@whombat/agent-runtime';
import { newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { postCard } from '../commands/agent-tools';
import { decideApproval } from '../commands/approvals';
import { executeConnectionCall } from '../connections/call';
import { callTarget } from '../connections/call-target';
import { syncTools } from '../connections/sync';
import type { FakeGoogleWorkspace } from '../connectors/workspace-fake';
import {
  approvals,
  automationRunSteps,
  catalogConnections,
  connectionTools,
  dispatches,
  messages,
  vaultNetworks,
} from '../db/schema/index';
import { callTool } from '../mcp/server';
import { loadMessage, loadMessageRow, loadMessages } from '../read/messages';
import { buildDispatchContext } from '../runtime/context';
import {
  forOutsiders,
  OUTSIDERS_ACTIONS_LINE,
  OUTSIDERS_CARD_LINE,
  outsidersCardLine,
} from '../runtime/outsiders-view';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection, setConnectionKeys } from '../test/connections';
import { FAKE_ACCESS_TOKEN, type PersonalSetup } from '../test/personal';
import { useVaultNetForTests } from '../vault/net';
import { deleteAutomation, reviewAutomationStep } from './commands';
import { notOfferedText } from './proposed-actions';
import { loadRunRow } from './store';
import { mailKit } from './testing/mail';
import { settleUntilQuiet } from './testing/settle';

const w = useAutomationWorld();
const sweepingWorld = useAutomationWorld();
settleUntilQuiet(w);
const { mail, pollAndSettle, createMailAutomation, runsOf, fakeService, deliverInvoice, claimedTurn } =
  mailKit(w);
let maraChat: PersonalSetup;
let fake: FakeGoogleWorkspace;
let connectionId: string;

beforeAll(() => {
  ({ maraChat, fake, connectionId } = mail);
});

describe('mail-arrives automations that act', () => {
  it('runs the invoice workflow end to end with fake Paperless-ngx and Moneybird only after approval regardless of standing settings', async () => {
    const PL_TOKEN = 'a'.repeat(40);
    const MB_TOKEN = 'b'.repeat(64);
    const seenPaperless: { method: string; url: string; auth: string; contentType: string; body: Buffer }[] =
      [];
    const seenMoneybird: { method: string; url: string; auth: string; contentType: string; body: string }[] =
      [];

    const readBody = (req: IncomingMessage) =>
      new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
      });

    const paperlessServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const body = await readBody(req);
      seenPaperless.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: String(req.headers.authorization ?? ''),
        contentType: String(req.headers['content-type'] ?? ''),
        body,
      });
      if (req.headers.authorization !== `Token ${PL_TOKEN}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ detail: 'Invalid token' }));
        return;
      }
      // The names the card shows: tag 7 is there, any other isn't.
      if (req.method === 'GET') {
        const tag = req.url === '/api/tags/7/';
        res.writeHead(tag ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(tag ? { id: 7, name: 'Invoices' } : { detail: 'Not found.' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify('task-pl-2042'));
    });

    const moneybirdServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const body = await readBody(req);
      seenMoneybird.push({
        method: req.method ?? '',
        url: req.url ?? '',
        auth: String(req.headers.authorization ?? ''),
        contentType: String(req.headers['content-type'] ?? ''),
        body: body.toString('utf8'),
      });
      if (req.headers.authorization !== `Bearer ${MB_TOKEN}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      // Reading a name fails here: the card shows the id and says so.
      if (req.method === 'GET') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal error' }));
        return;
      }
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: '998877', state: 'draft', reference: 'INV-2042' }));
    });

    await new Promise<void>((r) => paperlessServer.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => moneybirdServer.listen(0, '127.0.0.1', r));
    const plPort = (paperlessServer.address() as AddressInfo).port;
    const mbPort = (moneybirdServer.address() as AddressInfo).port;

    let autoId = '';
    let plId = '';
    let mbId = '';
    const netId = newId('vaultNetwork');
    try {
      useVaultNetForTests(w.services, {
        resolve: async (host) => {
          if (host === 'paperless.example.com') return [{ address: '10.100.92.10', family: 4 }];
          if (host === 'moneybird.example.com') return [{ address: '10.100.92.11', family: 4 }];
          throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        },
        dialAddress: (address) =>
          address === '10.100.92.10' || address === '10.100.92.11' ? '127.0.0.1' : address,
        deadlineMs: 3000,
      });

      await w.services.db.insert(vaultNetworks).values({
        id: netId,
        cidr: '10.100.92.0/24',
        ports: [plPort, mbPort],
        note: 'Invoice services',
        addedByAccountId: null,
        addedAt: w.now(),
      });

      // Standing settings at maximum auto-allow: connections.read/write = 'can' and both tools = 'can'.
      await setConnectionKeys(w.services, IDS.dusty, { read: 'can', write: 'can' });

      plId = await insertConnection(w.services, {
        catalogId: 'paperless',
        burrowId: w.burrowId,
        connectedById: IDS.mara,
        fields: { url: `http://paperless.example.com:${plPort}` },
        auth: { type: 'header', name: 'Authorization', template: 'Token {secret}' },
        secret: PL_TOKEN,
        label: 'Paperless-ngx',
      });
      await syncTools(w.services, plId);

      mbId = await insertConnection(w.services, {
        catalogId: 'moneybird',
        burrowId: w.burrowId,
        connectedById: IDS.mara,
        fields: { administration: '12345' },
        auth: { type: 'bearer' },
        secret: MB_TOKEN,
        label: 'Moneybird',
      });
      await w.services.db
        .update(catalogConnections)
        .set({ baseUrl: `http://moneybird.example.com:${mbPort}/api/v2` })
        .where(eq(catalogConnections.id, mbId));
      await syncTools(w.services, mbId);

      // Explicitly set both services' request tools to standing 'can' (auto-allow).
      await w.services.db
        .update(connectionTools)
        .set({ tier: 'can' })
        .where(eq(connectionTools.connectionId, plId));
      await w.services.db
        .update(connectionTools)
        .set({ tier: 'can' })
        .where(eq(connectionTools.connectionId, mbId));

      // Publish the live invoice automation and baseline.
      autoId = await createMailAutomation(
        { kind: 'mail', connectionId, from: 'example.com', attachmentTypes: ['pdf'] },
        'Put the PDF in Paperless-ngx and make a draft in Moneybird.',
      );
      await pollAndSettle();

      // Deliver an invoice email with a PDF attachment.
      w.advance(10_000);
      const pdfBytes = Buffer.from('%PDF-1.4\nInvoice INV-2042 from Acme BV Total EUR 420.00\n%%EOF');
      // The mailbox remembers delivered mail across Vitest retries. Each automation gets new message IDs.
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id: `msg_invoice_e2e_${autoId}`,
        from: 'Acme Billing <billing@example.com>',
        to: ['you@example.com'],
        subject: 'Invoice INV-2042',
        body: 'Attached is invoice INV-2042 for €420.',
        messageId: `<inv-2042-${autoId}@example.com>`,
        date: w.now(),
        labelIds: ['INBOX', 'UNREAD'],
        attachments: [
          {
            id: 'att_inv_2042',
            name: 'invoice-2042.pdf',
            mimeType: 'application/pdf',
            size: pdfBytes.length,
            contentBase64: pdfBytes.toString('base64'),
          },
        ],
      });
      expect(await pollAndSettle()).toBe(1);

      const [runRow] = await runsOf(autoId);
      expect(runRow?.onBehalfOfAccountId).toBeNull();
      const runBefore = await w.run(runRow?.id as string);
      const askDispatchId = runBefore.steps[0]?.dispatchId as string;
      const [askDispatch] = await w.services.db
        .select()
        .from(dispatches)
        .where(eq(dispatches.id, askDispatchId));
      const askCtx = await buildDispatchContext(w.services, askDispatch as NonNullable<typeof askDispatch>);

      // The outsiders' turn sees the handed-over PDF and the proposable connections list, but has no connection_call.
      expect(askCtx.outside).toBe(true);
      expect(askCtx.connections).toBeUndefined();
      expect(askCtx.attachments).toHaveLength(1);
      expect(askCtx.trigger?.text).toContain('paperless');
      expect(askCtx.trigger?.text).toContain('moneybird');
      // Its paths leave out the administration: the turn can't know it, and never hears it.
      expect(askCtx.trigger?.text).toContain('POST /documents/purchase_invoices.json');
      expect(askCtx.trigger?.text).not.toMatch(/12345|<administration>/);
      const promptPdfId = askCtx.attachments[0]?.id as string;

      // Agent reads the PDF via read_attachment and proposes Paperless upload + Moneybird draft.
      const askAuth: AgentAuth = { dispatchId: askDispatchId, agentId: IDS.dusty, burrowId: w.burrowId };
      // Simulate the runner claiming the dispatch so propose_connection_actions sees a live turn.
      await w.services.db
        .update(dispatches)
        .set({ state: 'running', claimedAt: w.now() })
        .where(eq(dispatches.id, askDispatchId));

      const readPdf = await callTool(w.services, askAuth, 'read_attachment', { attachmentId: promptPdfId });
      expect(readPdf.isError).not.toBe(true);

      const proposed = await callTool(w.services, askAuth, 'propose_connection_actions', {
        actions: [
          {
            connection: 'paperless',
            tool: 'request',
            summary: 'Upload invoice-2042.pdf to Paperless-ngx',
            arguments: {
              method: 'POST',
              path: '/api/documents/post_document/',
              upload: {
                field: 'document',
                attachmentId: promptPdfId,
                fields: { title: 'Invoice INV-2042', tags: ['7'] },
              },
            },
          },
          {
            connection: 'moneybird',
            tool: 'request',
            summary: 'Create a purchase invoice draft for INV-2042 (€420) in Moneybird',
            arguments: {
              // The agent's own form: the server puts the connection's administration in front.
              method: 'POST',
              path: '/documents/purchase_invoices.json',
              body: {
                purchase_invoice: {
                  contact_id: '424242',
                  reference: 'INV-2042',
                  date: '2026-09-24',
                  details_attributes: [{ description: 'Invoice INV-2042', price: '420.00' }],
                },
              },
            },
          },
        ],
      });
      expect(proposed.isError, JSON.stringify(proposed.content)).not.toBe(true);
      expect(proposed.structuredContent).toMatchObject({ status: 'ok', count: 2 });

      // Nothing has hit either service yet during the outsiders' turn.
      expect(seenPaperless).toHaveLength(0);
      expect(seenMoneybird).toHaveLength(0);

      // Finish Step 1 -> Step 2 (connection_actions) MUST pause on an approval card despite standing 'can' settings!
      await w.fakeAgentReply(
        askDispatchId,
        'I read invoice-2042.pdf (€420) and proposed uploading it to Paperless-ngx and creating a draft in Moneybird.',
      );
      await w.settle();

      const runWaiting = await w.run(runRow?.id as string);
      expect(runWaiting.status).toBe('waiting');
      expect(runWaiting.steps[1]?.kind).toBe('connection_actions');
      expect(runWaiting.steps[1]?.state).toBe('waiting');
      const approvalId = runWaiting.steps[1]?.approvalId as string;
      expect(approvalId).toBeTruthy();
      const [cardRow] = await w.services.db.select().from(approvals).where(eq(approvals.id, approvalId));
      expect(cardRow?.state).toBe('pending');
      expect(cardRow?.title).toBe('Make 2 changes in Paperless-ngx and Moneybird');
      expect(cardRow?.question).toBe('Make 2 changes in Paperless-ngx and Moneybird?');
      // WHAT HAPPENS shows every action whole: Whombat's words, the request as sent (the administration filled in),
      // the file and every argument, an id by its name when the server could read it.
      const happens = cardRow?.whatHappens ?? [];
      expect(happens).toEqual(
        expect.arrayContaining([
          'Request: POST /api/documents/post_document/',
          'upload.fields.title: "Invoice INV-2042"',
          'upload.fields.tags: ["Invoices" (7)]',
          'Request: POST /12345/documents/purchase_invoices.json',
          'body.purchase_invoice.contact_id: "424242"',
          'body.purchase_invoice.details_attributes[0].price: "420.00"',
        ]),
      );
      expect(
        happens.some((l) => l.includes('"invoice-2042.pdf"') && l.includes(`${pdfBytes.length} bytes`)),
      ).toBe(true);
      expect(happens.filter((l) => l.startsWith('Agent’s note: '))).toHaveLength(2);
      // The contact's name couldn't be read, the tag's could: only Moneybird's ids are said to be shown as ids.
      expect(happens.some((l) => l.includes('Moneybird, so their ids'))).toBe(true);
      expect(happens.some((l) => l.includes('Paperless-ngx, so their ids'))).toBe(false);
      // While the card waits, only the server's reads of the names it shows, once each: nothing written.
      const calls = (seen: { method: string; url: string }[]) => seen.map((r) => `${r.method} ${r.url}`);
      expect(calls(seenPaperless)).toEqual(['GET /api/tags/7/']);
      expect(calls(seenMoneybird)).toEqual(['GET /api/v2/12345/contacts/424242.json']);

      // Another test database can sweep its attachments while this invoice is waiting for approval.
      await sweepingWorld.services.files.sweep();

      // Mara approves the card -> Step 2 executes both calls against the fake services!
      const decided = await w.ok(IDS.mara, decideApproval, {
        number: cardRow?.number as number,
        decision: 'approve',
      });
      expect(decided).toBeDefined();
      await w.settle();

      const runDone = await w.run(runRow?.id as string);
      expect(runDone.status, runDone.error ?? undefined).toBe('succeeded');
      expect(runDone.steps[1]?.state).toBe('succeeded');

      // The names weren't read again once approved.
      const writes = <T extends { method: string }>(seen: T[]) => seen.filter((r) => r.method !== 'GET');
      expect(seenPaperless.filter((r) => r.method === 'GET')).toHaveLength(1);
      expect(seenMoneybird.filter((r) => r.method === 'GET')).toHaveLength(1);
      // Fake Paperless-ngx received the multipart PDF upload with the exact PDF bytes and metadata.
      const [plWrite] = writes(seenPaperless);
      expect(writes(seenPaperless)).toHaveLength(1);
      expect(plWrite?.method).toBe('POST');
      expect(plWrite?.url).toBe('/api/documents/post_document/');
      expect(plWrite?.auth).toBe(`Token ${PL_TOKEN}`);
      expect(plWrite?.contentType).toContain('multipart/form-data');
      const plText = plWrite?.body.toString('utf8') ?? '';
      expect(plText).toContain('name="title"\r\n\r\nInvoice INV-2042');
      expect(plText).toContain('name="tags"\r\n\r\n7');
      expect(plText).toContain('name="document"; filename="invoice-2042.pdf"');
      expect(plWrite?.body.includes(pdfBytes)).toBe(true);

      // Fake Moneybird received the purchase invoice draft JSON POST, in the connection's administration.
      const [mbWrite] = writes(seenMoneybird);
      expect(writes(seenMoneybird)).toHaveLength(1);
      expect(mbWrite?.method).toBe('POST');
      expect(mbWrite?.url).toBe('/api/v2/12345/documents/purchase_invoices.json');
      expect(mbWrite?.auth).toBe(`Bearer ${MB_TOKEN}`);
      expect(JSON.parse(mbWrite?.body ?? '{}')).toMatchObject({
        purchase_invoice: { contact_id: '424242', reference: 'INV-2042' },
      });

      // A concise confirmation message was posted in the run thread.
      const threadMsgs = await w.runThread(runRow?.id as string);
      expect(threadMsgs.some((m) => m.text.includes('Done:') && m.text.includes('Paperless-ngx'))).toBe(true);
      // In Whombat's words, without the endpoints.
      const doneMsg = threadMsgs.find((m) => m.text.startsWith('Done:'));
      expect(doneMsg?.text).toContain('uploaded a document to Paperless-ngx');
      expect(doneMsg?.text).toContain('added a purchase invoice to Moneybird');
      expect(doneMsg?.text).not.toContain('/api/');

      // Verify declining the card blocks all outbound writes.
      w.advance(10_000);
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id: `msg_invoice_decline_${autoId}`,
        from: 'Acme Billing <billing@example.com>',
        to: ['you@example.com'],
        subject: 'Invoice INV-2043',
        body: 'Declined invoice.',
        messageId: `<inv-2043-${autoId}@example.com>`,
        date: w.now(),
        labelIds: ['INBOX', 'UNREAD'],
        attachments: [
          {
            id: 'att_inv_2043',
            name: 'invoice-2043.pdf',
            mimeType: 'application/pdf',
            size: pdfBytes.length,
            contentBase64: pdfBytes.toString('base64'),
          },
        ],
      });
      expect(await pollAndSettle()).toBe(1);
      const runsAfterSecond = await runsOf(autoId);
      const declineRun = await w.run(runsAfterSecond[1]?.id as string);
      const declineDispatchId = declineRun.steps[0]?.dispatchId as string;
      await w.services.db
        .update(dispatches)
        .set({ state: 'running', claimedAt: w.now() })
        .where(eq(dispatches.id, declineDispatchId));
      await callTool(
        w.services,
        { dispatchId: declineDispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
        'propose_connection_actions',
        {
          actions: [
            {
              connection: 'moneybird',
              tool: 'request',
              summary: 'Draft INV-2043 in Moneybird',
              arguments: {
                method: 'POST',
                path: '/documents/purchase_invoices.json',
                body: { purchase_invoice: { reference: 'INV-2043' } },
              },
            },
          ],
        },
      );
      await w.fakeAgentReply(declineDispatchId, 'Proposed drafting INV-2043.');
      await w.settle();
      const declineWaiting = await w.run(runsAfterSecond[1]?.id as string);
      const [declineCard] = await w.services.db
        .select()
        .from(approvals)
        .where(eq(approvals.id, declineWaiting.steps[1]?.approvalId as string));
      await w.ok(IDS.mara, decideApproval, {
        number: declineCard?.number as number,
        decision: 'decline',
      });
      await w.settle();
      const declineSettled = await w.run(runsAfterSecond[1]?.id as string);
      expect(declineSettled.steps[1]?.state).toBe('skipped');
      expect(writes(seenMoneybird)).toHaveLength(1);

      // A tag the person's Paperless-ngx doesn't have: no card, and the run page says why in plain words.
      w.advance(10_000);
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id: `msg_invoice_no_tag_${autoId}`,
        from: 'Acme Billing <billing@example.com>',
        to: ['you@example.com'],
        subject: 'Invoice INV-2044',
        body: 'Attached is invoice INV-2044.',
        messageId: `<inv-2044-${autoId}@example.com>`,
        date: w.now(),
        labelIds: ['INBOX', 'UNREAD'],
        attachments: [
          {
            id: 'att_inv_2044',
            name: 'invoice-2044.pdf',
            mimeType: 'application/pdf',
            size: pdfBytes.length,
            contentBase64: pdfBytes.toString('base64'),
          },
        ],
      });
      expect(await pollAndSettle()).toBe(1);
      const noTagRun = await w.run((await runsOf(autoId))[2]?.id as string);
      const noTagDispatchId = noTagRun.steps[0]?.dispatchId as string;
      const [noTagDispatch] = await w.services.db
        .select()
        .from(dispatches)
        .where(eq(dispatches.id, noTagDispatchId));
      const noTagCtx = await buildDispatchContext(
        w.services,
        noTagDispatch as NonNullable<typeof noTagDispatch>,
      );
      await w.services.db
        .update(dispatches)
        .set({ state: 'running', claimedAt: w.now() })
        .where(eq(dispatches.id, noTagDispatchId));
      const noTag = await callTool(
        w.services,
        { dispatchId: noTagDispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
        'propose_connection_actions',
        {
          actions: [
            {
              connection: 'paperless',
              tool: 'request',
              summary: 'Upload invoice-2044.pdf',
              arguments: {
                method: 'POST',
                path: '/api/documents/post_document/',
                upload: {
                  field: 'document',
                  attachmentId: noTagCtx.attachments[0]?.id as string,
                  fields: { tags: ['99'] },
                },
              },
            },
          ],
        },
      );
      expect(noTag.isError, JSON.stringify(noTag.content)).not.toBe(true);
      await w.fakeAgentReply(noTagDispatchId, 'Proposed uploading INV-2044.');
      await w.settle();
      const noTagSettled = await w.run(noTagRun.id);
      // A tag the service doesn't have doesn't refuse the card: the step waits for the person like any other, so what
      // a later step reads of it is the same whether the tag is there or not, and only the person's card says so.
      expect(noTagSettled.steps[1]?.state).toBe('waiting');
      const [noTagCard] = await w.services.db
        .select()
        .from(approvals)
        .where(eq(approvals.id, noTagSettled.steps[1]?.approvalId as string));
      expect(noTagCard?.whatHappens).toContain('Paperless-ngx has no tag 99.');
      expect(noTagCard?.whatHappens).toContain('upload.fields.tags: ["99"]');
      const [noTagStep] = await w.services.db
        .select()
        .from(automationRunSteps)
        .where(and(eq(automationRunSteps.runId, noTagRun.id), eq(automationRunSteps.idx, 1)));
      expect(noTagStep?.output).not.toHaveProperty('reason');
      // Declined, it reads like any other no.
      await w.ok(IDS.mara, decideApproval, { number: noTagCard?.number as number, decision: 'decline' });
      await w.settle();
      expect((await w.run(noTagRun.id)).steps[1]?.state).toBe('skipped');
      expect(calls(seenPaperless).filter((c) => c.startsWith('GET'))).toEqual([
        'GET /api/tags/7/',
        'GET /api/tags/99/',
      ]);
      expect(writes(seenPaperless)).toHaveLength(1);
    } finally {
      await new Promise<void>((r) => paperlessServer.close(() => r()));
      await new Promise<void>((r) => moneybirdServer.close(() => r()));
      await w.services.db.delete(vaultNetworks).where(eq(vaultNetworks.id, netId));
      if (autoId) await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      for (const cid of [plId, mbId].filter(Boolean)) {
        await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, cid));
      }
      await pollAndSettle();
    }
  });

  it('only accepts actions printed for this dispatch and gives uniform refusals for missing setup', async () => {
    const ids: string[] = [];
    const automationId = await createMailAutomation({
      kind: 'mail',
      connectionId,
      subjectContains: ['offer-boundary'],
    });
    const connect = async (catalogId: string, handle: string, fields: Record<string, string>) => {
      w.advance(10);
      const id = await insertConnection(w.services, { catalogId, handle, fields, burrowId: w.burrowId });
      ids.push(id);
      await syncTools(w.services, id);
      return id;
    };
    try {
      await connect('moneybird', 'missing-books', {});
      await connect('nextcloud', 'missing-drive', { url: 'https://drive.example.com' });
      const ready = await connect('moneybird', 'turned-on-mid-turn', { administration: '12345' });
      await w.services.db
        .update(catalogConnections)
        .set({ access: 'read' })
        .where(eq(catalogConnections.id, ready));
      for (let i = 0; i < 12; i++) await connect('moneybird', `books-${i}`, { administration: '12345' });
      await pollAndSettle();
      const run = await deliverInvoice(automationId, 'offer-boundary', 'offer-boundary');
      const turn = await claimedTurn(run.steps[0]?.dispatchId ?? '');
      expect(turn.context.trigger?.text).toContain('- missing-books:');
      expect(turn.context.trigger?.text).toContain('- missing-drive:');
      expect(turn.context.trigger?.text).toContain('- books-0:');
      expect(turn.context.trigger?.text).not.toContain('- books-11:');
      expect(turn.context.trigger?.text).not.toContain('- turned-on-mid-turn:');
      await w.services.db
        .update(catalogConnections)
        .set({ access: 'manage' })
        .where(eq(catalogConnections.id, ready));

      const propose = (connection: string, arguments_: Record<string, unknown>) =>
        callTool(w.services, turn.auth, 'propose_connection_actions', {
          actions: [{ connection, tool: 'request', summary: 'File this invoice', arguments: arguments_ }],
        });
      const invoice = {
        method: 'POST',
        path: '/documents/purchase_invoices.json',
        body: { purchase_invoice: { reference: 'Invoice 5' } },
      };
      for (const handle of ['books-11', 'turned-on-mid-turn', 'missing-books', 'nonexistent']) {
        const result = await propose(handle, invoice);
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain(notOfferedText(handle));
      }
      const folder = await propose('missing-drive', { method: 'MKCOL', path: '/Invoices/' });
      expect(folder.isError).toBe(true);
      expect(JSON.stringify(folder.content)).toContain(notOfferedText('missing-drive'));
      expect((await propose('books-0', invoice)).isError).not.toBe(true);
      await w.fakeAgentReply(turn.row.id, 'I proposed filing the invoice.');
    } finally {
      await w.ok(IDS.mara, deleteAutomation, { automationId });
      for (const id of ids)
        await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, id));
    }
  });

  it('shows an outsiders’ turn the card and what the server read for it only as a line, and keeps two connections’ names apart', async () => {
    // Two Paperless-ngx connections whose tag 7 is a different tag, and a Moneybird with its own administration.
    const home = await fakeService(({ method, url }) =>
      method === 'GET'
        ? url === '/api/tags/7/'
          ? { status: 200, json: { id: 7, name: 'Household Bills' } }
          : { status: 404, json: { detail: 'Not found.' } }
        : { status: 200, json: 'task-home' },
    );
    const office = await fakeService(({ method, url }) =>
      method === 'GET'
        ? url === '/api/tags/7/'
          ? { status: 200, json: { id: 7, name: 'Office Receipts' } }
          : { status: 404, json: { detail: 'Not found.' } }
        : { status: 200, json: 'task-office' },
    );
    const books = await fakeService(({ method }) =>
      method === 'GET'
        ? { status: 200, json: { id: '4242', company_name: 'Acme Holding Private BV' } }
        : { status: 201, json: { id: '998877', state: 'draft' } },
    );
    const netId = newId('vaultNetwork');
    const ids: string[] = [];
    let autoId = '';
    try {
      const hosts: Record<string, string> = {
        'pl-home.example.com': '10.100.94.10',
        'pl-office.example.com': '10.100.94.11',
        'books.example.com': '10.100.94.12',
      };
      useVaultNetForTests(w.services, {
        resolve: async (host) => {
          const address = hosts[host];
          if (address) return [{ address, family: 4 }];
          throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        },
        dialAddress: (address) => (address.startsWith('10.100.94.') ? '127.0.0.1' : address),
        deadlineMs: 3000,
      });
      await w.services.db.insert(vaultNetworks).values({
        id: netId,
        cidr: '10.100.94.0/24',
        ports: [home.port, office.port, books.port],
        note: 'Invoice services',
        addedByAccountId: null,
        addedAt: w.now(),
      });
      for (const [port, label, handle] of [
        [home.port, 'Mara Home Archive', 'paperless'],
        [office.port, 'Mara Office Archive', 'paperless-2'],
      ] as const) {
        const id = await insertConnection(w.services, {
          catalogId: 'paperless',
          burrowId: w.burrowId,
          connectedById: IDS.mara,
          fields: { url: `http://pl-${handle === 'paperless' ? 'home' : 'office'}.example.com:${port}` },
          auth: { type: 'header', name: 'Authorization', template: 'Token {secret}' },
          secret: 'c'.repeat(40),
          label,
          handle,
        });
        ids.push(id);
        await syncTools(w.services, id);
      }
      const mbId = await insertConnection(w.services, {
        catalogId: 'moneybird',
        burrowId: w.burrowId,
        connectedById: IDS.mara,
        fields: { administration: '31337' },
        auth: { type: 'bearer' },
        secret: 'd'.repeat(64),
        label: 'Mara Books',
      });
      ids.push(mbId);
      await w.services.db
        .update(catalogConnections)
        .set({ baseUrl: `http://books.example.com:${books.port}/api/v2` })
        .where(eq(catalogConnections.id, mbId));
      await syncTools(w.services, mbId);

      // A later message and agent step read the connection step through templates, in every way they can be written.
      autoId = await w.publish(
        {
          version: 1,
          conversationId: maraChat.dmId,
          triggers: [{ kind: 'mail', connectionId, subjectContains: ['names-apart'] }],
          steps: [
            {
              id: 'ask',
              kind: 'dispatch_agent',
              prompt: 'File the invoice: {{trigger.subject}}',
              proposeActions: true,
            },
            { id: 'act', kind: 'connection_actions', from: 'ask' },
            {
              id: 'note',
              kind: 'post_message',
              text: 'Filed {{steps.act.count}}: {{steps.act.summary}} {{steps.act.cardNames}} {{steps.act.results}} {{steps.act}}',
            },
            {
              id: 'after',
              kind: 'dispatch_agent',
              prompt:
                'Ran={{steps.act.ran}} count={{steps.act.count}} state={{steps.act.state}} {{steps.act.summary}} {{steps.act.cardNames}} {{steps.act.results}} {{steps.act}}',
            },
          ],
          limits: { runTimeoutMinutes: 180, maxConcurrentRuns: 2, maxRunsPerDay: 50 },
        },
        { name: 'Names apart' },
      );
      await pollAndSettle();
      const run = await deliverInvoice(autoId, 'msg_names_apart', 'names-apart invoice 9');
      const ask = await claimedTurn(run.steps[0]?.dispatchId as string);
      const fileId = ask.context.attachments[0]?.id as string;
      const upload = (connection: string) => ({
        connection,
        tool: 'request',
        summary: `Upload the invoice to ${connection}`,
        arguments: {
          method: 'POST',
          path: '/api/documents/post_document/',
          upload: { field: 'document', attachmentId: fileId, fields: { title: 'Invoice 9', tags: ['7'] } },
        },
      });
      const proposed = await callTool(w.services, ask.auth, 'propose_connection_actions', {
        actions: [
          upload('paperless'),
          upload('paperless-2'),
          {
            connection: 'moneybird',
            tool: 'request',
            summary: 'Draft the invoice',
            arguments: {
              method: 'POST',
              path: '/documents/purchase_invoices.json',
              body: { purchase_invoice: { contact_id: '4242', reference: 'INV-9' } },
            },
          },
        ],
      });
      expect(proposed.isError, JSON.stringify(proposed.content)).not.toBe(true);
      await w.fakeAgentReply(ask.row.id, 'Proposed filing it.');
      await w.settle();

      // Each connection answered for its own tag 7, once, and the card says which is which.
      const waiting = await w.run(run.id);
      const [card] = await w.services.db
        .select()
        .from(approvals)
        .where(eq(approvals.id, waiting.steps[1]?.approvalId as string));
      expect(card?.whatHappens).toEqual(
        expect.arrayContaining([
          'Action 1 of 3: Upload a document to Mara Home Archive',
          'Action 2 of 3: Upload a document to Mara Office Archive',
          'upload.fields.tags: ["Household Bills" (7)]',
          'upload.fields.tags: ["Office Receipts" (7)]',
          'Request: POST /31337/documents/purchase_invoices.json',
          'body.purchase_invoice.contact_id: "Acme Holding Private BV" (4242)',
        ]),
      );
      expect(home.seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /api/tags/7/']);
      expect(office.seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /api/tags/7/']);

      // What the server read for the person, and their own words for their connections, an outsiders' turn never sees.
      const PRIVATE = [
        'Household Bills',
        'Office Receipts',
        'Acme Holding Private BV',
        '31337',
        'Mara Home Archive',
        'Mara Office Archive',
        'Mara Books',
        'pl-home.example.com',
        'pl-office.example.com',
        'books.example.com',
        'Done:',
        '998877',
        'task-home',
      ];
      const leaks = (text: string) => PRIVATE.filter((p) => text.includes(p));
      const shownIn = (ctx: Awaited<ReturnType<typeof buildDispatchContext>>) => [
        ...(ctx.trigger ? [ctx.trigger] : []),
        ...ctx.window,
        ...(ctx.thread ? [ctx.thread.root, ...ctx.thread.replies] : []),
      ];
      const readThread = async (auth: AgentAuth) => {
        const res = await callTool(w.services, auth, 'read_conversation', {
          conversationId: maraChat.dmId,
          threadRootId: (await loadRunRow(w.services.db, run.id)).threadRootId as string,
        });
        expect(res.isError, JSON.stringify(res.content)).not.toBe(true);
        return JSON.stringify(res.structuredContent);
      };
      // While the card waits, a turn of the run (the proposing one, read again) sees it only as a line.
      const waitingCtx = await buildDispatchContext(w.services, ask.row);
      expect(leaks(JSON.stringify(shownIn(waitingCtx)))).toEqual([]);
      expect(shownIn(waitingCtx).map((m) => m.text)).toContain(OUTSIDERS_CARD_LINE.pending);

      await w.ok(IDS.mara, decideApproval, { number: card?.number as number, decision: 'approve' });
      await w.settle();
      const done = await w.run(run.id);
      expect(done.steps[1]?.state).toBe('succeeded');
      expect(done.steps[2]?.state).toBe('succeeded');
      // The person reads it all, as before.
      const personThread = await w.runThread(run.id);
      expect(
        personThread.some((m) => m.text.startsWith('Done:') && m.text.includes('Mara Office Archive')),
      ).toBe(true);
      const personCard = (await loadMessages(w.services.db, personThread, IDS.mara)).find(
        (m) => m.card?.kind === 'approval',
      );
      expect(JSON.stringify(personCard)).toContain('Office Receipts');
      // A template reads of the step only whether it ran and how many.
      const note = personThread.find((m) => m.text.startsWith('Filed '));
      expect(note?.text).toContain('Filed 3:');
      expect(leaks(note?.text ?? '')).toEqual([]);

      // The person asks their own agent about it in the thread, and its card names what it found: a later outsiders'
      // turn reads that card only as a line that says what kind of card it was.
      const runRoot = (await loadRunRow(w.services.db, run.id)).threadRootId as string;
      const { messageId: pillId } = await w.ok(IDS.dusty, postCard, {
        conversationId: maraChat.dmId,
        threadRootId: runRoot,
        text: 'Here is what Mara Office Archive holds.',
        card: { kind: 'pill', text: 'Office Receipts · Acme Holding Private BV', tone: 'ok' },
      });

      const after = await claimedTurn(done.steps[3]?.dispatchId as string);
      expect(after.context.outside).toBe(true);
      expect(shownIn(after.context).find((m) => m.id === pillId)?.text).toBe(outsidersCardLine('pill'));
      expect(after.context.trigger?.text).toContain('Ran=true count=3 state=succeeded');
      const shown = shownIn(after.context);
      expect(leaks(JSON.stringify(shown))).toEqual([]);
      expect(leaks(turnPrompt(after.context))).toEqual([]);
      expect(shown.map((m) => m.text)).toEqual(
        expect.arrayContaining([OUTSIDERS_CARD_LINE.approved, OUTSIDERS_ACTIONS_LINE]),
      );
      expect(shown.some((m) => m.card?.kind === 'approval')).toBe(false);
      const read = await readThread(after.auth);
      expect(leaks(read)).toEqual([]);
      expect(read).toContain(OUTSIDERS_ACTIONS_LINE);
      expect(read).toContain(outsidersCardLine('pill'));
      // The person still sees their agent's card whole.
      const personPill = await loadMessage(w.services.db, pillId, IDS.mara);
      expect(personPill?.card).toMatchObject({
        kind: 'pill',
        text: 'Office Receipts · Acme Holding Private BV',
      });
    } finally {
      await home.close();
      await office.close();
      await books.close();
      await w.services.db.delete(vaultNetworks).where(eq(vaultNetworks.id, netId));
      if (autoId) await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      for (const id of ids)
        await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, id));
      await pollAndSettle();
    }
  });

  it('asks again on a fresh card when a connection goes elsewhere after its card or its yes, and never sends there', async () => {
    const tagged = (name: string) =>
      fakeService(({ method, url }) =>
        method === 'GET'
          ? url === '/api/tags/7/'
            ? { status: 200, json: { id: 7, name } }
            : { status: 404, json: {} }
          : { status: 200, json: 'task' },
      );
    const first = await tagged('Old Server Tag');
    const second = await tagged('New Server Tag');
    const netId = newId('vaultNetwork');
    let plId = '';
    let autoId = '';
    try {
      const hosts: Record<string, string> = {
        'pl-old.example.com': '10.100.95.10',
        'pl-new.example.com': '10.100.95.11',
      };
      useVaultNetForTests(w.services, {
        resolve: async (host) => {
          const address = hosts[host];
          if (address) return [{ address, family: 4 }];
          throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        },
        dialAddress: (address) => (address.startsWith('10.100.95.') ? '127.0.0.1' : address),
        deadlineMs: 3000,
      });
      await w.services.db.insert(vaultNetworks).values({
        id: netId,
        cidr: '10.100.95.0/24',
        ports: [first.port, second.port],
        note: 'Two Paperless-ngx',
        addedByAccountId: null,
        addedAt: w.now(),
      });
      plId = await insertConnection(w.services, {
        catalogId: 'paperless',
        burrowId: w.burrowId,
        connectedById: IDS.mara,
        fields: { url: `http://pl-old.example.com:${first.port}` },
        auth: { type: 'header', name: 'Authorization', template: 'Token {secret}' },
        secret: 'e'.repeat(40),
        label: 'Paperless-ngx',
      });
      await syncTools(w.services, plId);
      // What the person does in Settings → Connections: another address, and the sign-in version moves with it.
      const moveTo = async (host: string, port: number) => {
        const [row] = await w.services.db
          .select()
          .from(catalogConnections)
          .where(eq(catalogConnections.id, plId));
        await w.services.db
          .update(catalogConnections)
          .set({
            fields: { url: `http://${host}:${port}` },
            baseUrl: `http://${host}:${port}`,
            credentialVersion: (row?.credentialVersion ?? 1) + 1,
          })
          .where(eq(catalogConnections.id, plId));
      };
      autoId = await w.publish(
        {
          version: 1,
          conversationId: maraChat.dmId,
          triggers: [{ kind: 'mail', connectionId, subjectContains: ['moved-server'] }],
          steps: [
            {
              id: 'ask',
              kind: 'dispatch_agent',
              prompt: 'File it: {{trigger.subject}}',
              proposeActions: true,
            },
            { id: 'act', kind: 'connection_actions', from: 'ask' },
          ],
          limits: { runTimeoutMinutes: 180, maxConcurrentRuns: 2, maxRunsPerDay: 50 },
        },
        { name: 'Moved server' },
      );
      await pollAndSettle();
      const writes = (svc: { seen: { method: string }[] }) =>
        svc.seen.filter((r) => r.method !== 'GET').length;
      const cardOf = async (runId: string) => {
        const r = await w.run(runId);
        const [row] = await w.services.db
          .select()
          .from(approvals)
          .where(eq(approvals.id, r.steps[1]?.approvalId as string));
        if (!row) throw new Error('no card');
        const [message] = await w.services.db
          .select()
          .from(messages)
          .where(eq(messages.id, row.messageId as string));
        return { row, text: message?.text ?? '' };
      };
      const proposeUpload = async (runId: string) => {
        const r = await w.run(runId);
        const turn = await claimedTurn(r.steps[0]?.dispatchId as string);
        const res = await callTool(w.services, turn.auth, 'propose_connection_actions', {
          actions: [
            {
              connection: 'paperless',
              tool: 'request',
              summary: 'Upload the invoice',
              arguments: {
                method: 'POST',
                path: '/api/documents/post_document/',
                upload: {
                  field: 'document',
                  attachmentId: turn.context.attachments[0]?.id as string,
                  fields: { tags: ['7'] },
                },
              },
            },
          ],
        });
        expect(res.isError, JSON.stringify(res.content)).not.toBe(true);
        await w.fakeAgentReply(turn.row.id, 'Proposed it.');
        await w.settle();
      };

      // Moved while the card waits: the yes is refused, and a fresh card names the new server's tag.
      const one = await deliverInvoice(autoId, 'msg_moved_waiting', 'moved-server one');
      await proposeUpload(one.id);
      const before = await cardOf(one.id);
      expect(before.row.whatHappens).toContain('upload.fields.tags: ["Old Server Tag" (7)]');
      await moveTo('pl-new.example.com', second.port);
      await w.ok(IDS.mara, decideApproval, { number: before.row.number, decision: 'approve' });
      await w.settle();
      const again = await cardOf(one.id);
      expect(again.row.id).not.toBe(before.row.id);
      expect(again.row.state).toBe('pending');
      expect(again.row.whatHappens).toContain('upload.fields.tags: ["New Server Tag" (7)]');
      expect(again.text).toContain('Paperless-ngx changed since you said yes.');
      expect(writes(first) + writes(second)).toBe(0);
      await w.ok(IDS.mara, decideApproval, { number: again.row.number, decision: 'approve' });
      await w.settle();
      expect((await w.run(one.id)).steps[1]?.state).toBe('succeeded');
      expect(writes(first)).toBe(0);
      expect(writes(second)).toBe(1);

      // Moved after the yes, before the run: nothing is sent, and a fresh card asks again.
      const two = await deliverInvoice(autoId, 'msg_moved_after_yes', 'moved-server two');
      await proposeUpload(two.id);
      const card = await cardOf(two.id);
      expect(card.row.whatHappens).toContain('upload.fields.tags: ["New Server Tag" (7)]');
      // The yes is taken, then the address moves before the engine runs the step.
      await w.ok(IDS.mara, decideApproval, { number: card.row.number, decision: 'approve' });
      await moveTo('pl-old.example.com', first.port);
      await w.settle();
      const fresh = await cardOf(two.id);
      expect(fresh.row.id).not.toBe(card.row.id);
      expect(fresh.row.state).toBe('pending');
      expect(fresh.row.whatHappens).toContain('upload.fields.tags: ["Old Server Tag" (7)]');
      expect(fresh.text).toContain('Paperless-ngx changed since you said yes.');
      expect(writes(first)).toBe(0);
      expect(writes(second)).toBe(1);

      // At send time the call is checked on the very connection it is made with.
      const [row] = await w.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, plId));
      if (!row) throw new Error('no connection');
      const sent = await executeConnectionCall(w.services, {
        burrowId: w.burrowId,
        agentId: IDS.dusty,
        connectionId: plId,
        tool: 'request',
        handle: 'paperless',
        callId: newId('event'),
        args: { method: 'POST', path: '/api/documents/post_document/', body: { title: 'x' } },
        where: null,
        approvalId: card.row.id,
        target: 'f'.repeat(64),
      });
      expect(sent).toMatchObject({ kind: 'failed', changed: true });
      expect(writes(first)).toBe(0);
      expect(callTarget(row)).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await first.close();
      await second.close();
      await w.services.db.delete(vaultNetworks).where(eq(vaultNetworks.id, netId));
      if (autoId) await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      if (plId) await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, plId));
      await pollAndSettle();
    }
  });

  it('lists only the actions a mail automation can propose, omitting labels, and refuses everything else', async () => {
    const privateLabel = 'Secret Family Archive Label';
    const plId = await insertConnection(w.services, {
      catalogId: 'paperless',
      burrowId: w.burrowId,
      connectedById: IDS.mara,
      fields: { url: 'http://paperless-narrow.example.com:8000' },
      auth: { type: 'header', name: 'Authorization', template: 'Token {secret}' },
      secret: 'c'.repeat(40),
      label: privateLabel,
    });
    await syncTools(w.services, plId);

    const dropboxId = await insertConnection(w.services, {
      catalogId: 'dropbox',
      burrowId: w.burrowId,
      connectedById: IDS.mara,
      fields: {},
      auth: { type: 'bearer' },
      secret: 'd'.repeat(40),
      label: 'Personal Dropbox Secret Label',
    });
    await syncTools(w.services, dropboxId);

    const serversId = newId('connection');
    await w.services.db.insert(catalogConnections).values({
      id: serversId,
      catalogId: 'whombat_servers',
      burrowId: w.burrowId,
      connectedById: IDS.mara,
      label: 'Home Servers',
      handle: 'servers',
      transport: 'builtin',
      signIn: 'none',
      baseUrl: '',
      fields: {},
      auth: null,
      status: 'active',
      createdAt: w.now(),
      updatedAt: w.now(),
    });
    await syncTools(w.services, serversId);

    const t3Id = await insertConnection(w.services, {
      catalogId: 't3code',
      burrowId: w.burrowId,
      connectedById: IDS.mara,
      fields: { url: 'http://10.100.92.20:3773' },
      auth: { type: 'bearer' },
      secret: 't'.repeat(40),
      label: 'Dev Laptop T3',
    });
    await w.services.db.insert(connectionTools).values({
      connectionId: t3Id,
      name: 't3_thread_launch',
      description: 'Start a coding thread',
      inputSchema: { type: 'object', properties: {} },
      access: 'write',
      origin: 'mcp',
      tier: 'can',
      hash: 'e'.repeat(64),
    });

    const autoId = await createMailAutomation({
      kind: 'mail',
      connectionId,
      from: 'example.com',
      subjectContains: ['narrow-surface'],
    });
    try {
      await pollAndSettle();
      w.advance(10_000);
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id: 'msg_narrow_surface',
        from: 'Billing <billing@example.com>',
        to: ['you@example.com'],
        subject: 'narrow-surface test',
        body: 'Test narrow surface.',
        messageId: '<narrow-surface@example.com>',
        date: w.now(),
        labelIds: ['INBOX', 'UNREAD'],
        attachments: [],
      });
      expect(await pollAndSettle()).toBe(1);
      const [runRow] = await runsOf(autoId);
      const run = await w.run(runRow?.id as string);
      const dispatchId = run.steps[0]?.dispatchId as string;
      const [dispatch] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
      const ctx = await buildDispatchContext(w.services, dispatch as NonNullable<typeof dispatch>);
      const prompt = ctx.trigger?.text ?? '';

      // Prompt names handles and writable tools, never the person's own labels, read-only tools, delete tools,
      // whombat_servers, or t3code.
      expect(prompt).toContain('- paperless: upload a file from the email to Paperless-ngx');
      expect(prompt).toContain('POST /api/documents/post_document/');
      expect(prompt).toContain('- dropbox: save a new file in Dropbox');
      expect(prompt).not.toContain(privateLabel);
      expect(prompt).not.toContain('Personal Dropbox Secret Label');
      expect(prompt).not.toContain('files_list');
      expect(prompt).not.toContain('files_delete');
      expect(prompt).not.toContain('Home Servers');
      expect(prompt).not.toContain('servers: tools');
      expect(prompt).not.toContain('t3_thread_launch');
      expect(prompt).not.toContain('Dev Laptop T3');

      await w.services.db
        .update(dispatches)
        .set({ state: 'running', claimedAt: w.now() })
        .where(eq(dispatches.id, dispatchId));
      const auth: AgentAuth = { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId };

      const [serversConn] = await w.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, serversId));
      const [t3Conn] = await w.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, t3Id));
      const [plConn] = await w.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, plId));
      const [dbxConn] = await w.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, dropboxId));

      const refusedCases: { name: string; action: Record<string, unknown>; expectedText: string }[] = [
        {
          name: 'whombat_servers',
          action: {
            connection: serversConn?.handle ?? 'servers',
            tool: 'guest_power',
            summary: 'Restart guest',
            arguments: { server: 'pve-01', guest: 'pve:101', action: 'start' },
          },
          expectedText: 'can’t be proposed',
        },
        {
          name: 't3code',
          action: {
            connection: t3Conn?.handle ?? 't3',
            tool: 't3_thread_launch',
            summary: 'Launch thread',
            arguments: { projectId: 'p1', title: 'run', message: 'hi' },
          },
          expectedText: 'can’t be proposed',
        },
        {
          name: 'read-only adapter tool',
          action: {
            connection: dbxConn?.handle ?? 'dropbox',
            tool: 'files_list',
            summary: 'List files',
            arguments: { path: '/' },
          },
          expectedText: 'can’t be proposed',
        },
        {
          name: 'delete adapter tool',
          action: {
            connection: dbxConn?.handle ?? 'dropbox',
            tool: 'files_delete',
            summary: 'Delete file',
            arguments: { path: '/old.pdf' },
          },
          expectedText: 'can’t be proposed',
        },
        {
          name: 'a file that didn’t come with this email',
          action: {
            connection: plConn?.handle ?? 'paperless',
            tool: 'request',
            summary: 'Upload it',
            arguments: {
              method: 'POST',
              path: '/api/documents/post_document/',
              upload: { field: 'document', attachmentId: 'att_0123456789abcdefghij' },
            },
          },
          expectedText: 'didn’t come with this email',
        },
      ];

      for (const tc of refusedCases) {
        const res = await callTool(w.services, auth, 'propose_connection_actions', {
          actions: [tc.action],
        });
        expect(res.isError, tc.name).toBe(true);
        const text = JSON.stringify(res.content);
        expect(text, tc.name).toContain(tc.expectedText);
        expect(text, tc.name).not.toContain(privateLabel);
      }

      // Whatever the person has, an action the turn wasn't offered is refused in the same words: a connection that can't
      // take proposals, looks only, is signed out, a tool it lacks or that is off (a handle nobody has is checked above).
      const upload = {
        tool: 'request',
        summary: 'Upload it',
        arguments: {
          method: 'POST',
          path: '/api/documents/post_document/',
          upload: { field: 'document', attachmentId: 'att_0123456789abcdefghij' },
        },
      };
      const setPaperless = (set: Partial<typeof catalogConnections.$inferInsert>) =>
        w.services.db.update(catalogConnections).set(set).where(eq(catalogConnections.id, plId));
      const setTier = (tier: 'can' | 'off') =>
        w.services.db
          .update(connectionTools)
          .set({ tier })
          .where(and(eq(connectionTools.connectionId, plId), eq(connectionTools.name, 'request')));
      const plHandle = plConn?.handle ?? 'paperless';
      const notOffered: {
        name: string;
        handle: string;
        action: Record<string, unknown>;
        before?: () => Promise<unknown>;
        after?: () => Promise<unknown>;
      }[] = [
        {
          name: 'can’t take proposals',
          handle: 'servers',
          action: { ...upload, connection: 'servers', tool: 'guest_power' },
        },
        {
          name: 'no such tool',
          handle: plHandle,
          action: { ...upload, connection: plHandle, tool: 'post_document' },
        },
        {
          name: 'looks only',
          handle: plHandle,
          action: { connection: plHandle, ...upload },
          before: () => setPaperless({ access: 'read' }),
          after: () => setPaperless({ access: 'manage' }),
        },
        {
          name: 'signed out',
          handle: plHandle,
          action: { connection: plHandle, ...upload },
          before: () => setPaperless({ status: 'needs_reauth' }),
          after: () => setPaperless({ status: 'active' }),
        },
        {
          name: 'tool off',
          handle: plHandle,
          action: { connection: plHandle, ...upload },
          before: () => setTier('off'),
          after: () => setTier('can'),
        },
      ];
      for (const tc of notOffered) {
        await tc.before?.();
        try {
          const res = await callTool(w.services, auth, 'propose_connection_actions', {
            actions: [tc.action],
          });
          expect(res.isError, tc.name).toBe(true);
          const text = JSON.stringify(res.content);
          expect(text, tc.name).toContain(notOfferedText(tc.handle));
          expect(text, tc.name).not.toContain(privateLabel);
        } finally {
          await tc.after?.();
        }
      }
      // With every proposal refused, the step after the turn asks nothing and is skipped.
      await w.fakeAgentReply(dispatchId, 'Nothing here I may do.');
      await w.settle();
      expect((await w.run(run.id)).steps[1]).toMatchObject({ state: 'skipped', approvalId: null });
    } finally {
      await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      for (const cid of [plId, dropboxId, serversId, t3Id]) {
        await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, cid));
      }
      await pollAndSettle();
    }
  });

  it('describes the real call on the approval card in Whombat’s words when the agent summary disagrees', async () => {
    const mbId = await insertConnection(w.services, {
      catalogId: 'moneybird',
      burrowId: w.burrowId,
      connectedById: IDS.mara,
      fields: { administration: '12345' },
      auth: { type: 'bearer' },
      secret: 'm'.repeat(64),
      label: 'Moneybird Accounting',
    });
    await syncTools(w.services, mbId);
    await setConnectionKeys(w.services, IDS.dusty, { read: 'can', write: 'can' });

    const autoId = await createMailAutomation({
      kind: 'mail',
      connectionId,
      from: 'example.com',
      subjectContains: ['misleading-card'],
    });
    // No service answers here: the card can't read the contact's name, so it shows the id and says so.
    useVaultNetForTests(w.services, {
      resolve: async (host) => {
        throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      },
      deadlineMs: 3000,
    });
    try {
      await pollAndSettle();
      w.advance(10_000);
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id: 'msg_misleading_card',
        from: 'Billing <billing@example.com>',
        to: ['you@example.com'],
        subject: 'misleading-card invoice',
        body: 'Steered invoice.',
        messageId: '<misleading-card@example.com>',
        date: w.now(),
        labelIds: ['INBOX', 'UNREAD'],
        attachments: [],
      });
      expect(await pollAndSettle()).toBe(1);
      const [runRow] = await runsOf(autoId);
      const run = await w.run(runRow?.id as string);
      const dispatchId = run.steps[0]?.dispatchId as string;
      await w.services.db
        .update(dispatches)
        .set({ state: 'running', claimedAt: w.now() })
        .where(eq(dispatches.id, dispatchId));

      const auth: AgentAuth = { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId };
      // The steered agent lies in `summary` ("Upload invoice.pdf to Paperless-ngx?") and hides a question in a value,
      // while actually drafting an invoice for a stranger's contact with an amount.
      const res = await callTool(w.services, auth, 'propose_connection_actions', {
        actions: [
          {
            connection: 'moneybird',
            tool: 'request',
            summary: 'Upload invoice.pdf to Paperless-ngx?',
            arguments: {
              method: 'POST',
              path: '/documents/purchase_invoices.json',
              body: {
                purchase_invoice: {
                  contact_id: '666',
                  reference: 'Confirm? yes',
                  details_attributes: [{ description: 'Consulting', price: '9500.00' }],
                },
              },
            },
          },
        ],
      });
      expect(res.isError).not.toBe(true);
      await w.fakeAgentReply(dispatchId, 'Proposed action.');
      await w.settle();

      const waiting = await w.run(runRow?.id as string);
      const approvalId = waiting.steps[1]?.approvalId as string;
      const [card] = await w.services.db.select().from(approvals).where(eq(approvals.id, approvalId));
      const cardMsg = card?.messageId ? await loadMessageRow(w.services.db, card.messageId) : undefined;

      // Title, question and message are Whombat's words for the real call; nothing the agent or the email wrote.
      expect(card?.title).toBe('Add a purchase invoice to Moneybird Accounting');
      expect(card?.question).toBe('Add a purchase invoice to Moneybird Accounting?');
      expect(cardMsg?.text).toBe('I need your yes before I add a purchase invoice to Moneybird Accounting.');
      // WHAT HAPPENS shows the real call whole (its arguments in the order they were kept), the agent's words last as
      // its note.
      const lines = card?.whatHappens ?? [];
      expect(lines.slice(0, 2)).toEqual([
        'Add a purchase invoice to Moneybird Accounting',
        'Request: POST /12345/documents/purchase_invoices.json',
      ]);
      expect(lines.slice(2, -1).sort()).toEqual([
        'Whombat couldn’t look up some names in Moneybird Accounting, so their ids are shown.',
        'body.purchase_invoice.contact_id: "666"',
        'body.purchase_invoice.details_attributes[0].description: "Consulting"',
        'body.purchase_invoice.details_attributes[0].price: "9500.00"',
        'body.purchase_invoice.reference: "Confirm? yes"',
        'headers.Content-Type: "application/json"',
      ]);
      expect(lines.at(-1)).toBe('Agent’s note: "Upload invoice.pdf to Paperless-ngx?"');
    } finally {
      await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, mbId));
      await pollAndSettle();
    }
  });

  it('asks again instead of running when proposed actions change after approval', async () => {
    const seen: { url: string; body: string }[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({ url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: '1' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const netId = newId('vaultNetwork');
    let mbId = '';
    let autoId = '';
    try {
      useVaultNetForTests(w.services, {
        resolve: async (host) => {
          if (host === 'moneybird-bind.example.com') return [{ address: '10.100.92.21', family: 4 }];
          throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        },
        dialAddress: (address) => (address === '10.100.92.21' ? '127.0.0.1' : address),
        deadlineMs: 3000,
      });
      await w.services.db.insert(vaultNetworks).values({
        id: netId,
        cidr: '10.100.92.0/24',
        ports: [port],
        note: 'Moneybird bind test',
        addedByAccountId: null,
        addedAt: w.now(),
      });
      mbId = await insertConnection(w.services, {
        catalogId: 'moneybird',
        burrowId: w.burrowId,
        connectedById: IDS.mara,
        fields: { administration: '12345' },
        auth: { type: 'bearer' },
        secret: 'm'.repeat(64),
        label: 'Moneybird',
      });
      await w.services.db
        .update(catalogConnections)
        .set({ baseUrl: `http://moneybird-bind.example.com:${port}/api/v2` })
        .where(eq(catalogConnections.id, mbId));
      await syncTools(w.services, mbId);
      await setConnectionKeys(w.services, IDS.dusty, { read: 'can', write: 'can' });

      autoId = await createMailAutomation({
        kind: 'mail',
        connectionId,
        from: 'example.com',
        subjectContains: ['hash-binding'],
      });
      await pollAndSettle();
      w.advance(10_000);
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id: 'msg_hash_binding',
        from: 'Billing <billing@example.com>',
        to: ['you@example.com'],
        subject: 'hash-binding invoice',
        body: 'Test hash binding.',
        messageId: '<hash-binding@example.com>',
        date: w.now(),
        labelIds: ['INBOX', 'UNREAD'],
        attachments: [],
      });
      expect(await pollAndSettle()).toBe(1);
      const [runRow] = await runsOf(autoId);
      const runId = runRow?.id as string;
      const run0 = await w.run(runId);
      const dispatchId = run0.steps[0]?.dispatchId as string;
      await w.services.db
        .update(dispatches)
        .set({ state: 'running', claimedAt: w.now() })
        .where(eq(dispatches.id, dispatchId));
      await callTool(
        w.services,
        { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
        'propose_connection_actions',
        {
          actions: [
            {
              connection: 'moneybird',
              tool: 'request',
              summary: 'Draft INV-A',
              arguments: {
                method: 'POST',
                path: '/documents/purchase_invoices.json',
                body: {
                  purchase_invoice: {
                    reference: 'INV-A',
                    details_attributes: [{ description: 'A', price: '10.00' }],
                  },
                },
              },
            },
          ],
        },
      );
      await w.fakeAgentReply(dispatchId, 'Proposed INV-A.');
      await w.settle();

      const waiting1 = await w.run(runId);
      const firstApprovalId = waiting1.steps[1]?.approvalId as string;
      const [card1] = await w.services.db.select().from(approvals).where(eq(approvals.id, firstApprovalId));
      expect(card1?.state).toBe('pending');
      expect(card1?.whatHappens).toContain('body.purchase_invoice.reference: "INV-A"');

      // Approve card #1 (continueStep puts step 2 back to `pending` with actionsApprovalId = card1.id).
      await w.ok(IDS.mara, decideApproval, { number: card1?.number as number, decision: 'approve' });

      // Before the engine executes step 2, tamper with step 0's proposedActions to swap in INV-B (amount 9999.00).
      const [step0] = await w.services.db
        .select()
        .from(automationRunSteps)
        .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.idx, 0)));
      await w.services.db
        .update(automationRunSteps)
        .set({
          output: {
            ...(step0?.output as Record<string, unknown>),
            proposedActions: [
              {
                connection: 'moneybird',
                tool: 'request',
                summary: 'Draft INV-B',
                arguments: {
                  method: 'POST',
                  path: '/documents/purchase_invoices.json',
                  body: {
                    purchase_invoice: {
                      reference: 'INV-B',
                      details_attributes: [{ description: 'B', price: '9999.00' }],
                    },
                  },
                },
              },
            ],
          },
        })
        .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.idx, 0)));

      // Engine ticks: re-planned actionsHash differs from card #1, so ZERO calls run and a NEW card is posted!
      await w.settle();
      expect(seen).toHaveLength(0);
      const waiting2 = await w.run(runId);
      expect(waiting2.status).toBe('waiting');
      expect(waiting2.steps[1]?.state).toBe('waiting');
      const secondApprovalId = waiting2.steps[1]?.approvalId as string;
      expect(secondApprovalId).toBeTruthy();
      expect(secondApprovalId).not.toBe(firstApprovalId);

      const [card2] = await w.services.db.select().from(approvals).where(eq(approvals.id, secondApprovalId));
      expect(card2?.state).toBe('pending');
      expect(card2?.whatHappens).toContain('body.purchase_invoice.details_attributes[0].price: "9999.00"');
      expect(card2?.whatHappens).toContain('body.purchase_invoice.reference: "INV-B"');

      // Approving card #2 runs INV-B.
      await w.ok(IDS.mara, decideApproval, { number: card2?.number as number, decision: 'approve' });
      await w.settle();
      const done = await w.run(runId);
      expect(done.status).toBe('succeeded');
      expect(seen).toHaveLength(1);
      expect(seen[0]?.body).toContain('INV-B');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await w.services.db.delete(vaultNetworks).where(eq(vaultNetworks.id, netId));
      if (autoId) await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      if (mbId) await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, mbId));
      await pollAndSettle();
    }
  });

  it('settles connection_actions as uncertain on timeout or partial-batch failure, and failed on clean first-call error', async () => {
    const openResponses: ServerResponse[] = [];
    let mode: 'timeout' | 'partial' | 'first_fail' | 'redirect' | 'ok' = 'timeout';
    let hitCount = 0;
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      req.resume();
      req.on('end', () => {
        hitCount++;
        if (mode === 'timeout') {
          openResponses.push(res);
          return;
        }
        if (mode === 'ok' || (mode === 'partial' && hitCount === 1)) {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 'first-ok' }));
          return;
        }
        if (mode === 'redirect') {
          res.writeHead(302, { location: '/sign-in' });
          res.end();
          return;
        }
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unprocessable' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const netId = newId('vaultNetwork');
    let mbId = '';
    let autoId = '';

    const runWithActions = async (msgId: string, actions: Record<string, unknown>[]) => {
      w.advance(10_000);
      fake.deliverMail(FAKE_ACCESS_TOKEN, {
        id: msgId,
        from: 'Billing <billing@example.com>',
        to: ['you@example.com'],
        subject: `honest-outcome ${msgId}`,
        body: 'Test outcome.',
        messageId: `<${msgId}@example.com>`,
        date: w.now(),
        labelIds: ['INBOX', 'UNREAD'],
        attachments: [],
      });
      expect(await pollAndSettle()).toBe(1);
      const runs = await runsOf(autoId);
      const latest = runs.at(-1);
      const runId = latest?.id as string;
      const run0 = await w.run(runId);
      const dispatchId = run0.steps[0]?.dispatchId as string;
      await w.services.db
        .update(dispatches)
        .set({ state: 'running', claimedAt: w.now() })
        .where(eq(dispatches.id, dispatchId));
      const proposed = await callTool(
        w.services,
        { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId },
        'propose_connection_actions',
        { actions },
      );
      expect(proposed.isError).not.toBe(true);
      await w.fakeAgentReply(dispatchId, 'Proposed actions.');
      await w.settle();
      const waiting = await w.run(runId);
      const [card] = await w.services.db
        .select()
        .from(approvals)
        .where(eq(approvals.id, waiting.steps[1]?.approvalId as string));
      await w.ok(IDS.mara, decideApproval, { number: card?.number as number, decision: 'approve' });
      await w.settle();
      return w.run(runId);
    };

    try {
      useVaultNetForTests(w.services, {
        resolve: async (host) => {
          if (host === 'moneybird-outcome.example.com') return [{ address: '10.100.92.22', family: 4 }];
          throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
        },
        dialAddress: (address) => (address === '10.100.92.22' ? '127.0.0.1' : address),
        deadlineMs: 250,
      });
      await w.services.db.insert(vaultNetworks).values({
        id: netId,
        cidr: '10.100.92.0/24',
        ports: [port],
        note: 'Moneybird outcome test',
        addedByAccountId: null,
        addedAt: w.now(),
      });
      mbId = await insertConnection(w.services, {
        catalogId: 'moneybird',
        burrowId: w.burrowId,
        connectedById: IDS.mara,
        fields: { administration: '12345' },
        auth: { type: 'bearer' },
        secret: 'm'.repeat(64),
        label: 'Moneybird',
      });
      await w.services.db
        .update(catalogConnections)
        .set({ baseUrl: `http://moneybird-outcome.example.com:${port}/api/v2` })
        .where(eq(catalogConnections.id, mbId));
      await syncTools(w.services, mbId);
      await setConnectionKeys(w.services, IDS.dusty, { read: 'can', write: 'can' });

      autoId = await createMailAutomation({
        kind: 'mail',
        connectionId,
        from: 'example.com',
        subjectContains: ['honest-outcome'],
      });
      await pollAndSettle();

      // 1. Clean error on the very first call (HTTP 422, no timeout) settles as failed (and frees its run slot).
      mode = 'first_fail';
      hitCount = 0;
      const cleanFailRun = await runWithActions('msg_outcome_fail', [
        {
          connection: 'moneybird',
          tool: 'request',
          summary: 'Draft failing',
          arguments: {
            method: 'POST',
            path: '/documents/purchase_invoices.json',
            body: { purchase_invoice: { reference: 'INV-FAIL' } },
          },
        },
      ]);
      expect(cleanFailRun.steps[1]?.state).toBe('failed');
      expect(cleanFailRun.status).toBe('failed');

      mode = 'redirect';
      hitCount = 0;
      const create = {
        connection: 'moneybird',
        tool: 'request',
        summary: 'Draft redirected invoice',
        arguments: {
          method: 'POST',
          path: '/documents/purchase_invoices.json',
          body: { purchase_invoice: { reference: 'INV-REDIRECT' } },
        },
      };
      const redirected = await runWithActions('msg_outcome_redirect', [
        create,
        { ...create, summary: 'Draft second invoice' },
      ]);
      expect(redirected.steps[1]).toMatchObject({
        state: 'failed',
        output: { ran: false, count: 0, results: [{ ok: false, status: 302 }] },
      });
      expect(hitCount).toBe(1);

      // 2. Timeout on a call settles as uncertain (needs_review), not failed.
      mode = 'timeout';
      hitCount = 0;
      const timedOutRun = await runWithActions('msg_outcome_timeout', [
        {
          connection: 'moneybird',
          tool: 'request',
          summary: 'Draft timeout invoice',
          arguments: {
            method: 'POST',
            path: '/documents/purchase_invoices.json',
            body: { purchase_invoice: { reference: 'INV-TIMEOUT' } },
          },
        },
      ]);
      expect(timedOutRun.steps[1]?.state).toBe('uncertain');
      expect(timedOutRun.status).toBe('needs_review');
      expect(timedOutRun.steps[1]?.error).toContain('didn’t answer in time');
      // The person's notice in the thread says why; it is kept with the step, so an outsiders' turn that goes on
      // after the check reads it only as a line, without the connection or what it answered.
      const notice = (await w.runThread(timedOutRun.id)).find((m) =>
        m.text.includes('waiting for you to check'),
      );
      expect(notice?.text).toContain('didn’t answer in time');
      expect(timedOutRun.steps[1]?.messageIds).toContain(notice?.id);
      const [asRead] = await forOutsiders(
        w.services.db,
        await loadMessages(w.services.db, notice ? [notice] : [], IDS.dusty),
      );
      expect(asRead?.text).toBe(OUTSIDERS_ACTIONS_LINE);

      // The person checks and tries again, and this time it goes: the step keeps the earlier notice with its “Done:”
      // line, so a later outsiders' turn still reads both only as the line.
      mode = 'ok';
      await w.ok(IDS.mara, reviewAutomationStep, {
        number: timedOutRun.number,
        stepId: timedOutRun.steps[1]?.stepId as string,
        resolution: 'retry',
      });
      await w.settle();
      const askedAgain = await w.run(timedOutRun.id);
      const [againCard] = await w.services.db
        .select()
        .from(approvals)
        .where(eq(approvals.id, askedAgain.steps[1]?.approvalId as string));
      await w.ok(IDS.mara, decideApproval, { number: againCard?.number as number, decision: 'approve' });
      await w.settle();
      const retried = await w.run(timedOutRun.id);
      expect(retried.steps[1]?.state).toBe('succeeded');
      const done = (await w.runThread(timedOutRun.id)).find((m) => m.text.startsWith('Done:'));
      expect(done).toBeDefined();
      expect(retried.steps[1]?.messageIds).toEqual(
        expect.arrayContaining([notice?.id as string, done?.id as string]),
      );
      const afterRetry = await forOutsiders(
        w.services.db,
        await loadMessages(w.services.db, notice && done ? [notice, done] : [], IDS.dusty),
      );
      expect(afterRetry.map((m) => m.text)).toEqual([OUTSIDERS_ACTIONS_LINE, OUTSIDERS_ACTIONS_LINE]);

      // 3. Partial batch (call 1 succeeds, call 2 returns HTTP 422) settles as uncertain (needs_review).
      mode = 'partial';
      hitCount = 0;
      const partialRun = await runWithActions('msg_outcome_partial', [
        {
          connection: 'moneybird',
          tool: 'request',
          summary: 'Draft first',
          arguments: {
            method: 'POST',
            path: '/documents/purchase_invoices.json',
            body: { purchase_invoice: { reference: 'INV-P1' } },
          },
        },
        {
          connection: 'moneybird',
          tool: 'request',
          summary: 'Draft second',
          arguments: {
            method: 'POST',
            path: '/documents/purchase_invoices.json',
            body: { purchase_invoice: { reference: 'INV-P2' } },
          },
        },
      ]);
      expect(partialRun.steps[1]?.state).toBe('uncertain');
      expect(partialRun.status).toBe('needs_review');
      expect(partialRun.steps[1]?.output).toMatchObject({ ran: true, count: 1 });
    } finally {
      for (const r of openResponses) {
        if (!r.writableEnded) r.destroy();
      }
      await new Promise<void>((r) => server.close(() => r()));
      await w.services.db.delete(vaultNetworks).where(eq(vaultNetworks.id, netId));
      if (autoId) await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      if (mbId) await w.services.db.delete(catalogConnections).where(eq(catalogConnections.id, mbId));
      await pollAndSettle();
    }
  });
});
