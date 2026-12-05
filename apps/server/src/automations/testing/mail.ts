/**
 * What the mail automation tests share (mail.int.test.ts, mail-actions.int.test.ts): Mara's personal agent with the
 * fake mailbox, and the steps that deliver mail, poll it and start runs.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type AutomationRecipeInput, agentDefaultGrants } from '@whombat/core';
import { and, asc, eq, gt } from 'drizzle-orm';
import { beforeAll, expect } from 'vitest';
import type { AgentAuth } from '../../auth/agent-tokens';
import type { FakeGoogleWorkspace } from '../../connectors/workspace-fake';
import { automationRuns, dispatches, events } from '../../db/schema/index';
import { buildDispatchContext } from '../../runtime/context';
import { type AutomationWorld, IDS } from '../../test/automations';
import { addPersonalAgent, FAKE_ACCESS_TOKEN, type PersonalSetup } from '../../test/personal';
import { createAutomation } from '../commands';

/** Set before the file's first test; a test that restarts the services takes the new `fake` itself. */
export interface MailWorld {
  maraChat: PersonalSetup;
  fake: FakeGoogleWorkspace;
  /** Mara's fake mailbox. */
  connectionId: string;
}

export function mailKit(w: AutomationWorld) {
  const mail = {} as MailWorld;

  beforeAll(async () => {
    mail.maraChat = await addPersonalAgent(w.services, w.burrowId, IDS.mara, {
      grants: agentDefaultGrants(IDS.dusty),
    });
    if (!mail.maraChat.connectionId) throw new Error('missing fake mail connection');
    mail.connectionId = mail.maraChat.connectionId;
    mail.fake = w.services.google.workspace as FakeGoogleWorkspace;
  });

  async function headSeq(): Promise<number> {
    const rows = await w.services.db
      .select({ seq: events.seq })
      .from(events)
      .where(eq(events.burrowId, w.burrowId));
    return Math.max(0, ...rows.map((r) => r.seq));
  }

  async function eventsSince(seq: number) {
    return w.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, w.burrowId), gt(events.seq, seq)))
      .orderBy(asc(events.seq));
  }

  async function pollAndSettle(): Promise<number> {
    const n = await w.services.mailTriggers.pollOnce();
    await w.settle();
    return n;
  }

  async function createMailAutomation(
    when: Extract<AutomationRecipeInput['when'], { kind: 'mail' }>,
    instructions = 'Put the PDF in Paperless-ngx and make a draft in Moneybird.',
  ): Promise<string> {
    const { automationId } = await w.ok(IDS.mara, createAutomation, {
      source: {
        kind: 'recipe',
        recipe: {
          when,
          job: 'custom',
          instructions,
          conversationId: mail.maraChat.dmId,
        },
      },
      publish: true,
    });
    return automationId;
  }

  async function runsOf(automationId: string) {
    return w.services.db
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, automationId))
      .orderBy(asc(automationRuns.createdAt), asc(automationRuns.number));
  }

  /** A fake service on a made-up host of the home network: it answers each request with `answer`'s. */
  async function fakeService(
    answer: (req: { method: string; url: string }) => { status: number; json: unknown },
  ): Promise<{ port: number; seen: { method: string; url: string }[]; close(): Promise<void> }> {
    const seen: { method: string; url: string }[] = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      req.resume();
      req.on('end', () => {
        const asked = { method: req.method ?? '', url: req.url ?? '' };
        seen.push(asked);
        const { status, json } = answer(asked);
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return {
      port: (server.address() as AddressInfo).port,
      seen,
      close: () => new Promise<void>((r) => server.close(() => r())),
    };
  }

  /** An email with one PDF, delivered and polled; the run it started. */
  async function deliverInvoice(automationId: string, id: string, subject: string) {
    w.advance(10_000);
    const pdf = Buffer.from(`%PDF-1.4\n${subject}\n%%EOF`);
    // The current services' mailbox: a restart makes a new one.
    (w.services.google.workspace as FakeGoogleWorkspace).deliverMail(FAKE_ACCESS_TOKEN, {
      id,
      from: 'Acme Billing <billing@example.com>',
      to: ['you@example.com'],
      subject,
      body: 'Invoice attached.',
      messageId: `<${id}@example.com>`,
      date: w.now(),
      labelIds: ['INBOX', 'UNREAD'],
      attachments: [
        {
          id: `att_${id}`,
          name: 'invoice.pdf',
          mimeType: 'application/pdf',
          size: pdf.length,
          contentBase64: pdf.toString('base64'),
        },
      ],
    });
    expect(await pollAndSettle()).toBe(1);
    const run = (await runsOf(automationId)).at(-1);
    if (!run) throw new Error('no run');
    return w.run(run.id);
  }

  /** A step's turn, claimed as the runner would, with its context and its agent's auth. */
  async function claimedTurn(dispatchId: string) {
    await w.services.db
      .update(dispatches)
      .set({ state: 'running', claimedAt: w.now() })
      .where(eq(dispatches.id, dispatchId));
    const [row] = await w.services.db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
    if (!row) throw new Error('no dispatch');
    const auth: AgentAuth = { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId };
    return { row, auth, context: await buildDispatchContext(w.services, row) };
  }

  return {
    mail,
    headSeq,
    eventsSince,
    pollAndSettle,
    createMailAutomation,
    runsOf,
    fakeService,
    deliverInvoice,
    claimedTurn,
  };
}
