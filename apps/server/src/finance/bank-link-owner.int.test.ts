/**
 * The bank link as the owner and support meet it (docs/architecture/finance.md, “The bank link”): a new link only on a
 * box in the pilot and once per integration, the owner's alone; To do and the Inbox per business and per app version;
 * closing a month the link may still bring lines into; what support counts; open screens that follow; and one transfer
 * a statement file and the link date a day apart, never held twice; a line it brings in that the owner books straight to
 * revenue after KOR ended is held like any bank booking. Needs Postgres: these read and write the link's
 * rows, statements and journal through the commit pipeline, as the routes and the hourly round do.
 */
import { randomBytes } from 'node:crypto';
import { newId, type RealtimeEvent } from '@whombat/core';
import { FINANCE_BANK_LINK_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { decideApproval } from '../commands/approvals';
import { sendMessage } from '../commands/messages';
import {
  approvals,
  financeAdministrations,
  financeBankLines,
  financeBankLinks,
  financeBankStatements,
  financeCounterparties,
  financePeriods,
  financeProposals,
} from '../db/schema/index';
import { rootAnswer } from '../managed/root-socket';
import { callTool } from '../mcp/server';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import type { Services } from '../services';
import { AS_OWNER, bankLinkWorld, camt, entry, line } from '../test/bank-link';
import { debitLine, saleLine } from '../test/finance-sales';
import { useTestServer } from '../test/harness';
import { agentTokenFor, sessionFor } from '../test/tokens';
import { financeBankLinkSave, financeBankLinkStore } from './bank-link/commands';
import { sealCredentials } from './bank-link/provider';
import { financeBankLinkReaderFor } from './bank-link/reader';
import { financeApproveProposal, financeCreateProposal } from './commands/booking';
import { financeImportChunk, financeRunImport } from './commands/imports';
import { normalizeCounterpartyName } from './counterparties';
import { runImport } from './imports/runner';
import { createWaitingReminderRefresher, financeAnswerFor } from './inbox';
import { financeSigner } from './principal';

const t = useTestServer({ seed: true, app: true });
const w = bankLinkWorld(t);

beforeAll(() => w.start());

/** What the bus carried to the owner while `run` ran. */
async function published(run: () => Promise<unknown>): Promise<RealtimeEvent[]> {
  const seen: RealtimeEvent[] = [];
  const stop = t.services.bus.onFrame((frame) => {
    if (frame.topic === `me:${IDS.mara}`) seen.push(frame.event);
  });
  try {
    await run();
    await t.services.background.settle();
  } finally {
    stop();
  }
  return seen;
}

const bankChanged = (events: RealtimeEvent[]) =>
  events.some((e) => e.type === 'finance.changed' && (e as { areas: string[] }).areas.includes('bank'));

describe('the bank link for the owner', () => {
  it('makes a new link only on a box in the pilot, while links made already keep reading', async () => {
    const s = await w.setup('Pilot link');
    await w.pilot(false);
    try {
      expect((await w.call('GET', '/bank-links')).json()).toMatchObject({ pilot: false });
      s.ponto.clients.set('client-8001', 'secret-8001');
      const refused = await w.call('PUT', '/bank-links', {
        provider: 'ponto',
        clientId: 'client-8001',
        clientSecret: 'secret-8001',
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.details.code).toBe('bank_link_pilot_off');
      s.ponto.book(s.account.id, line('tx-1', '2026-11-21', '5.00'));
      s.account.balance = '1005.00';
      expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ lines: 1 });
      const report = await rootAnswer(
        t.services,
        'GET',
        `/finance/bank-links?burrowId=${TEST_BURROW_ID}`,
        {},
      );
      expect(report.body).toMatchObject({ pilot: false });
    } finally {
      await w.pilot(true);
    }
    expect((await w.call('GET', '/bank-links')).json()).toMatchObject({ pilot: true });
  });

  it('links one integration once', async () => {
    const s = await w.setup('Twice link');
    const again = await w.call('PUT', '/bank-links', {
      provider: 'ponto',
      clientId: s.clientId,
      clientSecret: `secret-${s.clientId.slice(-4)}`,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.details.code).toBe('bank_link_twice');
  });

  it('keeps a save that waited for Ponto from slipping past the pilot switched off, or a second save of it', async () => {
    const s = await w.setup('Racing saves');
    const save = (clientId: string) =>
      w.call('PUT', '/bank-links', { provider: 'ponto', clientId, clientSecret: `secret-${clientId}` });
    // A barrier in Ponto's token answer: the saves wait there until the test lets them on.
    let release = () => {};
    let arrived = 0;
    let all = () => {};
    const gate = (n: number) => {
      arrived = 0;
      const allHere = new Promise<void>((resolve) => {
        all = resolve;
      });
      const open = new Promise<void>((resolve) => {
        release = resolve;
      });
      s.ponto.onToken = async () => {
        if (++arrived === n) all();
        await open;
      };
      return allHere;
    };

    // Support switches the pilot off while a new link waits for its token.
    s.ponto.clients.set('client-race-1', 'secret-client-race-1');
    const waiting = gate(1);
    const late = save('client-race-1');
    await waiting;
    await w.pilot(false);
    release();
    try {
      const refused = await late;
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.details.code).toBe('bank_link_pilot_off');
    } finally {
      await w.pilot(true);
    }

    // Two tabs link the same integration at once: one link.
    s.ponto.clients.set('client-race-2', 'secret-client-race-2');
    const both = gate(2);
    const twice = [save('client-race-2'), save('client-race-2')];
    await both;
    release();
    const answers = await Promise.all(twice);
    s.ponto.onToken = null;
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.statusCode === 409)?.json().error.details.code).toBe('bank_link_twice');
    const links = (await w.call('GET', '/bank-links')).json().links as { clientIdEnd: string }[];
    expect(links.filter((l) => l.clientIdEnd === 'ce-2')).toHaveLength(1);
  });

  it('answers only the owner', async () => {
    const s = await w.setup('Owner only link');
    const member = await addTestMember(t, 'Noor', 'work', IDS.mara);
    const cookie = (await sessionFor(t.services, member)).cookie;
    const asMember = [
      await w.call('GET', '/bank-links', undefined, cookie),
      await w.call('PUT', '/bank-links', { provider: 'ponto', clientId: 'x', clientSecret: 'y' }, cookie),
      await w.call('POST', `/bank-links/${s.linkId}/read`, undefined, cookie),
      await w.call('DELETE', `/bank-links/${s.linkId}`, undefined, cookie),
    ];
    for (const res of asMember) {
      expect(res.statusCode).toBe(403);
      expect(res.json().error.details.code).toBe('owner_only');
    }
  });

  it('leaves the link out of To do for an older app, and gives its Inbox item no place to open there', async () => {
    const s = await w.setup('Older app link');
    s.ponto.book(s.account.id, line('tx-a', '2026-11-21', '40.00'));
    s.account.balance = '1040.01';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect(await w.todoLinks(s.adminId, '2026-12-01T12:00:00.000Z', FINANCE_BANK_LINK_MINOR)).toHaveLength(1);
    expect(
      await w.todoLinks(s.adminId, '2026-12-01T12:00:00.000Z', FINANCE_BANK_LINK_MINOR - 1),
    ).toBeUndefined();
    const item = await w.inboxItem(s.adminId, '2026-12-01T12:00:00.000Z');
    expect(item?.href).toBeDefined();
    const older = (await financeAnswerFor(
      t.services,
      'home.overview',
      { needsYou: [item] },
      FINANCE_BANK_LINK_MINOR - 1,
    )) as { needsYou: { href?: string; actions: { kind: string }[] }[] };
    expect(older.needsYou[0]?.href).toBeUndefined();
    expect(older.needsYou[0]?.actions.some((a) => a.kind === 'open')).toBe(false);
  });

  it('tells each business only about its own accounts', async () => {
    const s = await w.setup('First business');
    const other = await w.administration('Second business');
    const otherIban = w.nextIban();
    const otherAccount = await w.bankAccount(other, otherIban);
    s.ponto.account({
      id: 'acc-other',
      iban: otherIban,
      balance: '0.00',
      synchronizedAt: s.account.synchronizedAt,
    });
    // The first business's account doesn't add up; the second's is fine.
    s.ponto.book(s.account.id, line('tx-a', '2026-11-21', '40.00'));
    s.account.balance = '1040.01';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect(await w.accountOf(s, '2026-11-30T09:00:00.000Z', otherAccount)).toMatchObject({
      status: 'current',
    });
    const first = await w.todoLinks(s.adminId, '2026-12-01T12:00:00.000Z');
    expect(first?.[0]?.behind).toMatchObject([{ administrationId: s.adminId }]);
    expect(await w.todoLinks(other, '2026-12-01T12:00:00.000Z')).toEqual([]);
    expect(await w.inboxItem(other, '2026-12-01T12:00:00.000Z')).toBeUndefined();
  });

  it('asks before closing a month the link may still bring lines into', async () => {
    const s = await w.setup('Closing link');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    const close = (body?: unknown) =>
      w.call('POST', `/administrations/${s.adminId}/periods/2026-11/close`, body);
    const refused = await close();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'bank_link_behind_month',
      through: '2026-11-25',
    });
    const closed = await close({ evenIfLinkBehind: true });
    expect(closed.statusCode, closed.body).toBe(200);
    // A month the link is past closes without asking.
    const october = await w.call('POST', `/administrations/${s.adminId}/periods/2026-10/close`);
    expect(october.statusCode, october.body).toBe(200);
  });

  it('asks before closing a month whose last days no statement holds, though a later one is in', async () => {
    const s = await w.setup('Closing gap');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    const close = () => w.call('POST', `/administrations/${s.adminId}/periods/2026-11/close`);
    // A file for 1 December alone leaves 26 to 30 November to nobody.
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Closing gap-DEC',
        ['2026-12-01', '2026-12-01'],
        ['1000.00', '1010.00'],
        entry('10.00', 'CRDT', '2026-12-01', 'CG-1', 'December'),
      ),
    );
    const refused = await close();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'bank_link_behind_month',
      through: '2026-11-25',
    });
    // A normal read on 2 December opens after the December file, but what the link proved doesn't jump the gap.
    s.account.synchronizedAt = '2026-12-02T07:31:00.000Z';
    await w.read(s, '2026-12-02T09:00:00.000Z');
    expect(await w.accountOf(s, '2026-12-02T09:00:00.000Z')).toMatchObject({ through: '2026-11-25' });
    const still = await close();
    expect(still.statusCode).toBe(409);
    expect(still.json().error.details).toMatchObject({ through: '2026-11-25' });
    // A file for those days fills the gap.
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Closing gap-END',
        ['2026-11-26', '2026-11-30'],
        ['1000.00', '1000.00'],
        entry('10.00', 'CRDT', '2026-11-27', 'CG-2', 'In') +
          entry('10.00', 'DBIT', '2026-11-28', 'CG-3', 'Out'),
      ),
    );
    const closed = await close();
    expect(closed.statusCode, closed.body).toBe(200);
  });

  it('counts days between two statements whose balance didn’t move as in when closing a month', async () => {
    // Thursday and Friday in one file, Monday in the next: the bank wrote none for the weekend.
    const weekend = async (name: string, monday: [string, string]) => {
      const s = await w.setup(name);
      await w.read(s, '2026-11-30T09:00:00.000Z');
      await w.importCamt(
        s.adminId,
        camt(
          s.iban,
          `${name}-FRI`,
          ['2026-11-26', '2026-11-27'],
          ['1000.00', '1010.00'],
          entry('10.00', 'CRDT', '2026-11-27', `${name}-F`, 'Vrijdag'),
        ),
      );
      await w.importCamt(
        s.adminId,
        camt(
          s.iban,
          `${name}-MON`,
          ['2026-11-30', '2026-11-30'],
          monday,
          entry('5.00', 'DBIT', '2026-11-30', `${name}-M`, 'Maandag'),
        ),
      );
      return w.call('POST', `/administrations/${s.adminId}/periods/2026-11/close`);
    };
    // Monday opens at Friday's closing: nothing moved over the weekend.
    const quiet = await weekend('Closing weekend', ['1010.00', '1005.00']);
    expect(quiet.statusCode, quiet.body).toBe(200);
    // Monday opens at another balance: the weekend holds a line no file brought.
    const moved = await weekend('Closing weekend moved', ['1020.00', '1015.00']);
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error.details).toMatchObject({
      code: 'bank_link_behind_month',
      through: '2026-11-27',
    });
  });

  it('takes an account Ponto no longer gives off the link, and with it off To do and the Inbox', async () => {
    const s = await w.setup('Forget gone');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    const path = `/bank-links/${s.linkId}/accounts/${s.bankAccountId}`;
    // One Ponto still gives stays: it would come back at the next read.
    expect((await w.call('DELETE', path)).statusCode).toBe(404);
    s.ponto.accounts.length = 0;
    await w.read(s, '2026-11-30T15:00:00.000Z');
    const at = '2026-12-01T16:00:00.000Z';
    expect((await w.todoLinks(s.adminId, at))?.[0]?.behind).toMatchObject([{ behind: 'gone' }]);
    expect(await w.inboxItem(s.adminId, at)).toBeDefined();
    const removed = await w.call('DELETE', path);
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json().accounts).toEqual([]);
    expect(await w.todoLinks(s.adminId, at)).toEqual([]);
    expect(await w.inboxItem(s.adminId, at)).toBeUndefined();
    // What it brought in stays, and the next read leaves it off.
    expect(await w.statementsOf(s.bankAccountId)).toHaveLength(1);
    await w.read(s, '2026-12-01T09:00:00.000Z');
    expect(await w.accountOf(s, at)).toBeUndefined();
  });

  it('counts a statement file toward closing a month only once its whole import is in', async () => {
    const s = await w.setup('Closing half');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // The month's last days from a file, imported a line at a time and stopped after its first.
    const imp = await w.previewCamt(
      s.adminId,
      camt(
        s.iban,
        'Closing half-END',
        ['2026-11-26', '2026-11-30'],
        ['1000.00', '1000.00'],
        entry('10.00', 'CRDT', '2026-11-27', 'CH-1', 'In') +
          entry('10.00', 'DBIT', '2026-11-28', 'CH-2', 'Out'),
      ),
    );
    expect(imp.preview.problems.filter((p) => p.blocking)).toEqual([]);
    await t.services.pipeline.commit(
      financeRunImport,
      { importId: imp.id, chunkRows: 1, start: false },
      AS_OWNER,
    );
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id, { maxChunks: 1 })).toBe('stopped');
    const close = () => w.call('POST', `/administrations/${s.adminId}/periods/2026-11/close`);
    const refused = await close();
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      code: 'bank_link_behind_month',
      through: '2026-11-25',
    });
    expect(await runImport(t.services, TEST_BURROW_ID, imp.id)).toBe('done');
    const closed = await close();
    expect(closed.statusCode, closed.body).toBe(200);
  });

  it('closes a month through the assistant, whose card says the link is behind and takes the yes as the confirmation', async () => {
    const s = await w.setup('Closing by card');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Close November',
    });
    if (posted.status !== 'ok') throw new Error(`not posted: ${posted.status}`);
    const { dispatchId } = await agentTokenFor(t.services, TEST_BURROW_ID, IDS.dusty, IDS.dmDusty, {
      trigger: 'dm',
      messageId: posted.result.id,
    });
    const asked = await callTool(
      t.services,
      { dispatchId, agentId: IDS.dusty, burrowId: TEST_BURROW_ID },
      'finance_settings',
      {
        setting: { change: 'close_month', administrationId: s.adminId, month: '2026-11' },
      },
    );
    const body = asked.structuredContent as { status?: string; approvalId?: string };
    expect(body.status, JSON.stringify(asked)).toBe('pending_approval');
    const [card] = await t.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, body.approvalId ?? ''));
    if (!card) throw new Error('no card');
    expect(card.whatHappens.join(' ')).toContain('2026-11-25');
    expect(
      (await t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve' })).status,
    ).toBe('ok');
    await t.services.background.settle();
    const [done] = await t.services.db.select().from(approvals).where(eq(approvals.id, card.id));
    expect(done?.execution?.state, JSON.stringify(done?.execution)).toBe('succeeded');
    const [month] = await t.services.db
      .select({ status: financePeriods.status })
      .from(financePeriods)
      .where(eq(financePeriods.adminId, s.adminId));
    expect(month?.status).toBe('closed');
  });

  it('shows support its state, the whole read’s totals and the first month’s counts, never an amount or an IBAN', async () => {
    const s = await w.setup('Link counted');
    const second = w.nextIban();
    const secondAccount = await w.bankAccount(s.adminId, second);
    await w.importCamt(
      s.adminId,
      camt(
        second,
        'Link counted-2',
        ['2026-11-20', '2026-11-20'],
        ['0.00', '10.00'],
        entry('10.00', 'CRDT', '2026-11-20', 'LC-1', 'Start'),
      ),
    );
    s.ponto.account({
      id: 'acc-second',
      iban: second,
      balance: '20.00',
      synchronizedAt: s.account.synchronizedAt,
    });
    s.ponto.book('acc-second', line('tx-s', '2026-11-24', '10.00'));
    s.ponto.book(
      s.account.id,
      line('tx-1', '2026-11-22', '-48.40'),
      line('tx-2', '2026-11-23', '-12.10'),
      line('tx-3', '2026-11-24', '-1.00'),
    );
    s.account.balance = '938.50';

    // Invoices: INV-2 posted before the lines came in, INV-1 after, INV-3 only a draft.
    const cpId = newId('financeCounterparty');
    await t.services.db.insert(financeCounterparties).values({
      id: cpId,
      burrowId: TEST_BURROW_ID,
      name: 'Voorbeeld Leverancier',
      nameNorm: normalizeCounterpartyName('Voorbeeld Leverancier'),
      ibans: [],
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
      updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    });
    const ref = (n: string) => `${cpId}:${n}`;
    const pl = (accountCode: string, debit: number, credit: number, itemRef: string | null = null) => ({
      accountCode,
      debit,
      credit,
      description: 'Voorbeeld',
      vatCode: 'none',
      vatRate: null,
      vatBase: null,
      sourceCurrency: null,
      sourceAmount: null,
      fxRate: null,
      fxSource: null,
      counterpartyId: itemRef ? cpId : null,
      itemRef,
      documentId: null,
      bankLineId: null,
    });
    const invoice = async (n: string, at: string, post: boolean) => {
      const as = { ...AS_OWNER, now: new Date(at) };
      const made = await t.services.pipeline.commit(
        financeCreateProposal,
        {
          administrationId: s.adminId,
          kind: 'purchase',
          entryDate: '2026-11-15',
          description: `Factuur ${n}`,
          invoiceNumber: n,
          lines: [pl('4100', 1_000, 0), pl('1600', 0, 1_000, ref(n))],
        },
        as,
      );
      if (made.status !== 'ok') throw new Error(`proposal ${made.status}`);
      if (!post) return;
      const posted = await t.services.pipeline.commit(
        financeApproveProposal,
        {
          proposalId: made.result.id,
          expectedVersion: made.result.version,
          idempotencyKey: `k_${randomBytes(8).toString('hex')}`,
        },
        as,
      );
      if (posted.status !== 'ok') throw new Error(`approval ${posted.status}`);
    };
    await invoice('INV-2', '2026-11-29T09:00:00.000Z', true);
    await w.read(s, '2026-11-30T09:00:00.000Z');
    await invoice('INV-1', '2026-12-01T09:00:00.000Z', true);
    await invoice('INV-3', '2026-12-01T10:00:00.000Z', false);
    for (const [tx, n] of [
      ['tx-1', 'INV-1'],
      ['tx-2', 'INV-2'],
      ['tx-3', 'INV-3'],
    ] as const) {
      const [bankLine] = await t.services.db
        .select({ id: financeBankLines.id })
        .from(financeBankLines)
        .where(eq(financeBankLines.providerTxId, tx));
      if (!bankLine) throw new Error(`${tx} not stored`);
      await t.services.db.insert(financeProposals).values({
        id: newId('financeProposal'),
        burrowId: TEST_BURROW_ID,
        adminId: s.adminId,
        kind: 'bank',
        status: 'draft',
        entryDate: '2026-11-22',
        description: 'Voorbeeld',
        bankLineId: bankLine.id,
        lines: [pl('1600', 1_000, 0, ref(n))] as never,
        madeBy: 'person',
        createdAt: new Date('2026-12-02T09:00:00.000Z'),
        updatedAt: new Date('2026-12-02T09:00:00.000Z'),
      });
    }

    const answer = await rootAnswer(t.services, 'GET', `/finance/bank-links?burrowId=${TEST_BURROW_ID}`, {});
    expect(answer.status).toBe(200);
    const body = answer.body as { links: { id: string; accounts: unknown[] }[]; months: unknown[] };
    // Both accounts' lines, over the whole read.
    expect(body.links.find((l) => l.id === s.linkId)).toMatchObject({
      problem: null,
      lastStored: { statements: 4, lines: 4, balance: 'booked' },
    });
    expect(secondAccount).toBeTruthy();
    expect(body.months).toContainEqual(expect.objectContaining({ month: '2026-11', paidBeforeBooked: 1 }));
    const text = JSON.stringify(body);
    for (const secret of [s.iban, second, '48.40', '4840', `secret-${s.clientId.slice(-4)}`, s.clientId])
      expect(text).not.toContain(secret);
  });

  it('tells open screens when the link was read, and the hourly round when what it needs of the owner changed', async () => {
    const s = await w.setup('Link screens');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // Nothing the owner sees changed, but *Read now* says it read.
    const reader = financeBankLinkReaderFor(t.services);
    expect(bankChanged(await published(() => w.read(s, '2026-11-30T09:05:00.000Z')))).toBe(false);
    expect(
      bankChanged(
        await published(() => reader.readLink(s.linkId, new Date('2026-11-30T09:10:00.000Z'), true)),
      ),
    ).toBe(true);

    // The account goes behind; a day later, with no command, the hourly round tells the Inbox and Finance.
    s.account.balance = '1000.01';
    await w.read(s, '2026-11-30T15:00:00.000Z');
    const round = createWaitingReminderRefresher();
    const at = (iso: string): Services => ({ ...t.services, clock: () => new Date(iso) });
    await round(at('2026-11-30T16:00:00.000Z'));
    const events = await published(() => round(at('2026-12-01T16:00:00.000Z')));
    expect(bankChanged(events)).toBe(true);
    expect(events.some((e) => e.type === 'home.changed')).toBe(true);
  });

  it('tells open screens when a quiet day moves an account on, and forgets an old problem with new credentials', async () => {
    const s = await w.setup('Link quiet');
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // Ponto fetched again with no new line: the account's last day moves on, with nothing stored.
    s.account.synchronizedAt = '2026-12-01T07:31:00.000Z';
    expect(bankChanged(await published(() => w.read(s, '2026-12-01T09:00:00.000Z')))).toBe(true);
    expect(await w.accountOf(s, '2026-12-01T09:00:00.000Z')).toMatchObject({ through: '2026-11-26' });

    // Ponto refuses the secret; a new one starts the link afresh, without the old problem's time.
    s.ponto.clients.delete(s.clientId);
    expect(await w.read(s, '2026-12-01T10:00:00.000Z')).toMatchObject({ problem: 'refused' });
    const credentials = { clientId: s.clientId, clientSecret: 'secret-renewed' };
    const saved = await t.services.pipeline.commit(
      financeBankLinkSave,
      {
        linkId: s.linkId,
        provider: 'ponto',
        ...sealCredentials(t.services, s.linkId, credentials),
        clientIdEnd: s.clientId.slice(-4),
        replace: true,
      },
      AS_OWNER,
    );
    expect(saved.status).toBe('ok');
    const [row] = await t.services.db
      .select()
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, s.linkId));
    expect(row).toMatchObject({ problem: null, problemSince: null });
  });

  it('weighs a file again under the lock when the link stored the day after it while the file was being imported', async () => {
    const s = await w.setup('Meet at run', {}, { statement: false });
    await w.read(s, '2026-11-30T09:00:00.000Z');
    // A file up to the day the link started from, previewed and planned while the link has stored no day yet.
    const imp = await w.previewCamt(
      s.adminId,
      camt(
        s.iban,
        'Meet at run-F',
        ['2026-11-21', '2026-11-25'],
        ['1005.00', '1000.00'],
        entry('5.00', 'DBIT', '2026-11-25', 'MR-1', 'Parkeren'),
      ),
    );
    expect(imp.preview.problems.filter((p) => p.blocking)).toEqual([]);
    // The link stores its first day, with a line of the same amount a day on, just before the file's lines go in.
    s.ponto.book(s.account.id, line('tx-p', '2026-11-26', '-5.00'));
    s.account.balance = '995.00';
    s.account.synchronizedAt = '2026-12-01T07:31:00.000Z';
    let stored: unknown;
    const pipeline = Object.create(t.services.pipeline) as typeof t.services.pipeline;
    pipeline.commit = (async (cmd: { name: string }, ...rest: unknown[]) => {
      if (cmd.name === financeImportChunk.name && stored === undefined)
        stored = await w.read(s, '2026-12-01T09:00:00.000Z');
      return (t.services.pipeline.commit as (...a: unknown[]) => unknown).call(
        t.services.pipeline,
        cmd,
        ...rest,
      );
    }) as typeof pipeline.commit;
    await t.services.pipeline.commit(financeRunImport, { importId: imp.id, start: false }, AS_OWNER);
    expect(await runImport({ ...t.services, pipeline }, TEST_BURROW_ID, imp.id)).toBe('failed');
    expect(stored).toMatchObject({ lines: 1 });
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-p']);
    expect(await w.statementsOf(s.bankAccountId)).toHaveLength(1);
  });

  it('stores no link day after a file under the lock when its first day may repeat the file’s last', async () => {
    // The reader weighs this before the balance; the store weighs it again under the lock, whatever the reader did.
    const s = await w.setup('Store first day');
    const [file] = await t.services.db
      .select({ id: financeBankStatements.id })
      .from(financeBankStatements)
      .where(eq(financeBankStatements.bankAccountId, s.bankAccountId));
    const [link] = await t.services.db
      .select({ updatedAt: financeBankLinks.updatedAt })
      .from(financeBankLinks)
      .where(eq(financeBankLinks.id, s.linkId));
    if (!file || !link) throw new Error('setup');
    // The file's last day holds a €100 credit; the link's first day one of €100 without the bank's reference.
    const res = await t.services.pipeline.commit(
      financeBankLinkStore,
      {
        linkId: s.linkId,
        basedOn: link.updatedAt.toISOString(),
        providerAccountId: s.account.id,
        administrationId: s.adminId,
        bankAccountId: s.bankAccountId,
        document: {
          staged: { token: '00000000-0000-4000-8000-000000000000', size: 1, sha256: '0'.repeat(64) },
          mediaType: 'application/json',
          name: 'ponto.json',
        },
        work: {
          type: 'bank',
          statements: [
            {
              first: true,
              ref: 'ponto:2026-11-21',
              iban: s.iban,
              currency: 'EUR',
              fromDate: '2026-11-21',
              toDate: '2026-11-21',
              openingBalance: 100_000,
              closingBalance: 110_000,
              linesInFile: 1,
              linesTotal: 10_000,
              fingerprint: 'a'.repeat(64),
            },
          ],
          lines: [
            {
              statement: 0,
              bookingDate: '2026-11-21',
              valueDate: '2026-11-21',
              amount: 10_000,
              currency: 'EUR',
              counterpartyName: null,
              counterpartyIban: null,
              description: 'Betaling',
              endToEndId: null,
              bankRef: null,
              lineHash: 'b'.repeat(64),
              occurrence: 0,
              providerTxId: 'tx-twice',
            },
          ],
        },
        after: {
          kind: 'statement',
          toDate: '2026-11-20',
          whole: true,
          toAt: '2026-11-20T23:59:59.000Z',
          closing: 100_000,
          statementId: file.id,
        },
        through: '2026-11-25',
      },
      { burrowId: TEST_BURROW_ID, actorId: await financeSigner(t.services, TEST_BURROW_ID) },
    );
    expect(res.status === 'ok' && res.result).toMatchObject({ status: 'overlap' });
    expect(await w.linkLines(s.bankAccountId)).toEqual([]);
  });

  it('keeps the link’s first day where it started when an older month is imported after it', async () => {
    const s = await w.setup('Older month', {}, { statement: false });
    // A €100 credit on 15 November is part of the €1,000 the link starts from at the end of the 25th.
    s.ponto.book(s.account.id, line('tx-15', '2026-11-15', '100.00'));
    await w.read(s, '2026-11-30T09:00:00.000Z');
    const at = '2026-12-01T09:00:00.000Z';
    expect(await w.accountOf(s, at)).toMatchObject({ from: '2026-11-26' });
    // October comes in from a file before the link stored any day.
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Older month-OCT',
        ['2026-10-01', '2026-10-31'],
        ['800.00', '900.00'],
        entry('100.00', 'CRDT', '2026-10-15', 'OM-1', 'Oktober'),
      ),
    );
    // The link still opens at its start: the 15th stays the file's to bring, and only the 26th comes in.
    s.ponto.book(s.account.id, line('tx-p', '2026-11-26', '-5.00'));
    s.account.balance = '995.00';
    s.account.synchronizedAt = '2026-12-01T07:31:00.000Z';
    await w.read(s, at);
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-p']);
    // The days between October and the link's start still come from a file, and the screens still ask for them.
    expect(await w.accountOf(s, at)).toMatchObject({ from: '2026-11-26', through: '2026-11-26' });
    await w.importCamt(
      s.adminId,
      camt(
        s.iban,
        'Older month-NOV',
        ['2026-11-01', '2026-11-25'],
        ['900.00', '1000.00'],
        entry('100.00', 'CRDT', '2026-11-15', 'OM-2', 'November'),
      ),
    );
    expect(await w.accountOf(s, at)).toMatchObject({ from: null });
  });

  it('never holds the 23:05 UTC transfer twice, whichever source came first', async () => {
    // The link first: Ponto has it on the 25th (Brussels), a statement file on the 24th as the bank wrote it.
    const s = await w.setup('Transfer link first');
    s.ponto.book(s.account.id, line('tx-t', '2026-11-24T23:05:00.000Z', '-50.00'));
    s.account.balance = '950.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ lines: 1 });
    const file = await w.previewCamt(
      s.adminId,
      camt(
        s.iban,
        'Transfer link first-F',
        ['2026-11-21', '2026-11-24'],
        ['1000.00', '950.00'],
        entry('50.00', 'DBIT', '2026-11-24', 'TR-1', 'Overboeking'),
      ),
    );
    expect(file.preview.problems).toContainEqual(
      expect.objectContaining({ code: 'unclear_repeat', blocking: true }),
    );

    // The file first: the link's first day after it holds the same transfer, a day on.
    const f = await w.setup('Transfer file first');
    await w.importCamt(
      f.adminId,
      camt(
        f.iban,
        'Transfer file first-F',
        ['2026-11-21', '2026-11-24'],
        ['1000.00', '950.00'],
        entry('50.00', 'DBIT', '2026-11-24', 'TR-2', 'Overboeking'),
      ),
    );
    f.ponto.book(f.account.id, line('tx-t', '2026-11-24T23:05:00.000Z', '-50.00'));
    f.account.balance = '950.00';
    expect(await w.read(f, '2026-11-30T09:00:00.000Z')).toMatchObject({ lines: 0 });
    expect(await w.linkLines(f.bankAccountId)).toEqual([]);
    expect(await w.accountOf(f, '2026-11-30T09:00:00.000Z')).toMatchObject({
      status: 'behind',
      behind: 'overlap',
    });

    // A file over days the link brought: refused with its own code.
    const o = await w.setup('Transfer overlap');
    o.ponto.book(o.account.id, line('tx-1', '2026-11-24', '5.00'));
    o.account.balance = '1005.00';
    await w.read(o, '2026-11-30T09:00:00.000Z');
    const over = await w.previewCamt(
      o.adminId,
      camt(
        o.iban,
        'Transfer overlap-F',
        ['2026-11-24', '2026-11-24'],
        ['1000.00', '1005.00'],
        entry('5.00', 'CRDT', '2026-11-24', 'OV-1', 'Vijf'),
      ),
    );
    expect(over.preview.problems).toContainEqual(
      expect.objectContaining({ code: 'unclear_repeat', blocking: true }),
    );
    expect(await w.linkLines(o.bankAccountId)).toEqual(['tx-1']);
  });

  it('forgets a link and its credentials, keeping what it brought in', async () => {
    const s = await w.setup('Link removed');
    s.ponto.book(s.account.id, line('tx-1', '2026-11-22', '5.00'));
    s.account.balance = '1005.00';
    await w.read(s, '2026-11-30T09:00:00.000Z');
    expect((await w.call('DELETE', `/bank-links/${s.linkId}`)).statusCode).toBe(200);
    expect((await w.call('GET', '/bank-links')).json().links).toEqual([]);
    expect(await w.linkLines(s.bankAccountId)).toEqual(['tx-1']);
  });

  it('holds a line it brought in that the owner books straight to revenue without VAT after KOR ended', async () => {
    const s = await w.setup('Link after KOR');
    // KOR until the end of October, VAT returns from November.
    const [admin] = await t.services.db
      .select({ version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, s.adminId));
    const schemes = await w.call('PATCH', `/administrations/${s.adminId}`, {
      expectedVersion: admin?.version,
      changes: {
        vatFiling: 'returns',
        vatSchemes: [
          { startsOn: '2026-01-01', endsOn: '2026-10-31', scheme: 'kor' },
          { startsOn: '2026-11-01', endsOn: null, scheme: 'standard' },
        ],
      },
    });
    expect(schemes.statusCode, schemes.body).toBe(200);
    s.ponto.book(s.account.id, line('tx-sale', '2026-11-21', '50.00', { counterpartName: 'Voorbeeldklant' }));
    s.account.balance = '1050.00';
    expect(await w.read(s, '2026-11-30T09:00:00.000Z')).toMatchObject({ problem: null, lines: 1 });
    await t.services.background.settle();
    const [bankLine] = await t.services.db
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(eq(financeBankLines.providerTxId, 'tx-sale'));
    if (!bankLine) throw new Error('tx-sale not stored');

    // The owner books the money that came in as a sale, without VAT.
    const made = await w.call('POST', '/proposals', {
      administrationId: s.adminId,
      kind: 'bank',
      entryDate: '2026-11-21',
      description: 'Verkoop',
      lines: [debitLine('1100', 5_000), saleLine('8000', 5_000, 'none')],
      bankLineId: bankLine.id,
    });
    expect(made.statusCode, made.body).toBe(201);
    const draft = made.json().proposal as { id: string; version: number };
    const look = await w.call('GET', `/proposals/${draft.id}`);
    expect(look.json().proposal.lookReasons).toEqual([{ code: 'kor_ended_no_vat', endedOn: '2026-11-01' }]);
    for (const bookAll of [false, true]) {
      const booked = await w.call('POST', `/proposals/${draft.id}/approve`, {
        expectedVersion: draft.version,
        idempotencyKey: `k_${randomBytes(8).toString('hex')}`,
        ...(bookAll ? { bookAll: { pressId: `press_${randomBytes(6).toString('hex')}` } } : {}),
      });
      expect(booked.statusCode, booked.body).toBe(409);
      expect(booked.json().error.details.code).toBe('needs_look');
    }
  });
});
