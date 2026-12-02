/**
 * The desk screen never shows or says what Finance gave back (`finance-line.ts`, `ownersOwnTurn` in
 * `finance/module.ts`): a question asked at the desk gets no Finance, and a Finance answer in a desk conversation (one
 * the owner's phone turn left in the desk thread) is shown, said and listed as one fixed line, with nothing of what the
 * turn with Finance in view is doing. A turn from the desk stays one (`origin.ts`): deleting its question, queuing,
 * live follow-ups and retries never give it Finance, and never mix it with a turn from the phone; More detail asked for on
 * the phone under a desk answer is a phone turn. Needs Postgres: the
 * question, its turn, the Finance mark and the activity rows are rows, and posting, queuing and retrying go through the
 * commit pipeline.
 */
import { newId, VAULT_ASK_DECLINE } from '@whombat/core';
import { and, asc, desc, eq, ilike, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { financeCardDeclined } from '../approvals/finance-card';
import type { AgentAuth } from '../auth/agent-tokens';
import { decideApproval, undoDecision } from '../commands/approvals';
import { deleteMessage } from '../commands/message-edits';
import { requestMore, sendMessage } from '../commands/messages';
import {
  activities,
  approvals,
  dispatches,
  financeAccounts,
  messages,
  searchDocuments,
} from '../db/schema/index';
import { financeCreateAdministration, financeSetEnabled } from '../finance/commands/settings';
import { financeReader, financeServedIn } from '../finance/module';
import { actOnGuide } from '../guides/commands';
import { callTool } from '../mcp/server';
import { withToolActivity } from '../runtime/activity-mcp';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { retryDispatch } from '../runtime/failure';
import { FollowUps } from '../runtime/steering';
import { IDS } from '../seed/test-world';
import { loadShareThread } from '../shares/snapshot';
import { deletedAfterRead } from '../test/deleted-after-read';
import { useTestServer } from '../test/harness';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { agentTokenFor } from '../test/tokens';
import { deskAnswer } from './finance-line';
import { atTheDesk, newTurnFromDesk, storedOrigin } from './origin';
import { createDeskTalk, type DeskTalkHost, type DeskTalks, deskClientId } from './talk';

const t = useTestServer({ seed: true, env: { WHOMBAT_VOICE: 'fake' } });
/** What only the owner's books know. */
const FIGURE = '4.321,00';
let mine: PersonalSetup;
let talks: DeskTalks;

const host: DeskTalkHost = {
  place: () => ({ burrowId: t.burrowId, personId: IDS.mara }),
  unlocked: () => true,
  voiceOn: () => true,
  deskServerByName: () => null,
};
const timings = { settleMs: 20, replyMs: 10_000 };

beforeAll(async () => {
  mine = await addPersonalAgent(t.services, t.burrowId, IDS.mara, { services: null });
  expect((await t.commit(IDS.mara, financeSetEnabled, { enabled: true })).status).toBe('ok');
  talks = createDeskTalk(t.services, host, { timings });
});

afterAll(() => talks.close());

/** No runner here: the turns a case queued end before the next. */
beforeEach(async () => {
  await t.services.db
    .update(dispatches)
    .set({ state: 'cancelled', finishedAt: new Date() })
    .where(inArray(dispatches.state, ['queued', 'claimed', 'running']));
});

async function postedFor(id: string) {
  const clientId = deskClientId(id, false);
  return vi.waitFor(
    async () => {
      const [m] = await t.services.db
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, mine.dmId), eq(messages.clientId, clientId)));
      if (!m) throw new Error('not posted yet');
      return m;
    },
    { interval: 10, timeout: 5000 },
  );
}

async function queuedFor(messageId: string) {
  return vi.waitFor(
    async () => {
      const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.messageId, messageId));
      if (!row) throw new Error('not queued yet');
      return row;
    },
    { interval: 10, timeout: 5000 },
  );
}

async function answered(id: string, on: DeskTalks = talks) {
  return vi.waitFor(
    () => {
      const talk = on.get(id);
      if (talk?.state !== 'answered') throw new Error(`still ${talk?.state}`);
      return talk;
    },
    { interval: 10, timeout: 5000 },
  );
}

/** The owner asks on the phone in the desk thread; the assistant's turn there reads the books. */
async function phoneTurnReadingBooks(root: string): Promise<AgentAuth> {
  const asked = await t.commit(IDS.mara, sendMessage, {
    conversationId: mine.dmId,
    text: 'And what do I owe Acme Supplies?',
    threadRootId: root,
  });
  if (asked.status !== 'ok') throw new Error(asked.status);
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, mine.agentId, mine.dmId, {
    trigger: 'dm',
    messageId: asked.result.id,
    threadRootId: root,
  });
  const auth = { dispatchId, agentId: mine.agentId, burrowId: t.burrowId };
  const read = await withToolActivity(t.services, auth, 'finance_overview', {}, () =>
    callTool(t.services, auth, 'finance_overview', {}),
  );
  expect(read.isError, JSON.stringify(read.structuredContent)).not.toBe(true);
  return auth;
}

describe('the desk and Finance', () => {
  it('gives a question asked at the desk no Finance, and the same words typed in Chat do get it', async () => {
    const { id } = await talks.start({ text: 'What do I owe this month?', continue: false });
    const desk = await queuedFor((await postedFor(id)).id);
    expect(await financeServedIn(t.services.db, t.burrowId, desk)).toBe(false);

    const typed = await t.commit(IDS.mara, sendMessage, {
      conversationId: mine.dmId,
      text: 'What do I owe this month?',
    });
    if (typed.status !== 'ok') throw new Error(typed.status);
    const chat = await queuedFor(typed.result.id);
    expect(await financeServedIn(t.services.db, t.burrowId, chat)).toBe(true);
    // Nobody answers here: the screen stops waiting, as when it is unpaired.
    talks.forget();
  });

  it('shows and says a Finance answer in the desk conversation as the line, and not what its turn is doing', async () => {
    const { id } = await talks.start({ text: 'How is the week looking?', continue: false });
    const root = await postedFor(id);
    const auth = await phoneTurnReadingBooks(root.id);

    // A step of that turn still running, its title naming the books.
    const at = new Date();
    await t.services.db.update(dispatches).set({ claimedAt: at }).where(eq(dispatches.id, auth.dispatchId));
    await t.services.db.insert(activities).values({
      id: newId('activity'),
      burrowId: t.burrowId,
      dispatchId: auth.dispatchId,
      agentId: mine.agentId,
      conversationId: mine.dmId,
      threadRootId: root.id,
      key: '9:call',
      attempt: 1,
      seq: 9,
      kind: 'whombat',
      tool: 'whombat.search',
      status: 'running',
      title: `Looking for ${FIGURE}`,
      important: false,
      startedAt: at,
      updatedAt: at,
    });

    const replied = await callTool(t.services, auth, 'reply_in_thread', {
      messageId: root.id,
      text: `You owe Acme Supplies B.V. €${FIGURE}.`,
    });
    expect(replied.isError, JSON.stringify(replied.structuredContent)).not.toBe(true);
    const answerId = (replied.structuredContent as { messageId: string }).messageId;
    const [row] = await t.services.db.select().from(messages).where(eq(messages.id, answerId));
    expect(row?.finance).toBe(true);

    // What the screen shows and says.
    const talk = await answered(id);
    expect(talk.answer).toContain('Finance');
    expect(talk.answer).not.toContain(FIGURE);
    expect(talks.audio(id)).not.toBeNull();

    // The conversation as the screen lists it, and the turn working there.
    const session = await talks.session();
    const shown = session.messages.find((m) => m.id === answerId);
    expect(shown?.paragraphs.join(' ')).toContain('Finance');
    expect(JSON.stringify(session)).not.toContain(FIGURE);
    expect(session.working?.since).toBe(at.toISOString());
    expect(session.working).not.toHaveProperty('doing');
  });

  it('a reply taken from the bus and deleted before its mark is read is dropped, an ordinary one still said', async () => {
    const { id } = await talks.start({ text: 'Anything due?', continue: false });
    const root = await postedFor(id);
    const auth = await phoneTurnReadingBooks(root.id);
    const replied = await callTool(t.services, auth, 'reply_in_thread', {
      messageId: root.id,
      text: `You owe Acme Supplies B.V. €${FIGURE}.`,
    });
    const answerId = (replied.structuredContent as { messageId: string }).messageId;
    await answered(id);
    // The screen has the words from the bus; the owner deletes the answer before its mark is read.
    const fromBus = { kind: 'answered' as const, text: `You owe €${FIGURE}.`, messageId: answerId };
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: answerId })).status).toBe('ok');
    const said = await deskAnswer(t.services, fromBus, 'Dusty');
    expect(said.kind).toBe('failed');
    expect(JSON.stringify(said)).not.toContain(FIGURE);

    // An ordinary reply that is still there is said as it is.
    const plain = await t.commit(IDS.mara, sendMessage, { conversationId: mine.dmId, text: 'Thanks!' });
    if (plain.status !== 'ok') throw new Error(plain.status);
    const ordinary = { kind: 'answered' as const, text: 'Thanks!', messageId: plain.result.id };
    expect(await deskAnswer(t.services, ordinary, 'Dusty')).toEqual(ordinary);
  });

  it('a Finance answer deleted right after the screen read the conversation still shows as the line', async () => {
    const race = deletedAfterRead(t.services);
    const screen = createDeskTalk(race.services, host, { timings });
    try {
      const { id } = await screen.start({ text: 'And next week?', continue: false });
      const root = await postedFor(id);
      const auth = await phoneTurnReadingBooks(root.id);
      const replied = await callTool(t.services, auth, 'reply_in_thread', {
        messageId: root.id,
        text: `You owe Acme Supplies B.V. €${FIGURE}.`,
      });
      const answerId = (replied.structuredContent as { messageId: string }).messageId;
      await answered(id, screen);
      race.arm(answerId, async () => {
        expect((await t.commit(IDS.mara, deleteMessage, { messageId: answerId })).status).toBe('ok');
      });
      const session = await screen.session();
      expect(race.fired()).toBe(true);
      expect(session.messages.find((m) => m.id === answerId)?.paragraphs.join(' ')).toContain('Finance');
      expect(JSON.stringify(session)).not.toContain(FIGURE);
    } finally {
      screen.close();
    }
  });
});

/** Ends every turn still queued or running, so the next request gets a turn of its own. */
async function settle() {
  await t.services.db
    .update(dispatches)
    .set({ state: 'cancelled', finishedAt: new Date() })
    .where(inArray(dispatches.state, ['queued', 'claimed', 'running']));
}

let talkNo = 0;

/** A follow-up asked at the desk in a thread, posted as the desk posts it (`talk.ts`): its client id marks it. */
async function askAtDesk(root: string, text: string) {
  const clientId = deskClientId(`dtk_origin${++talkNo}`, true);
  const sent = await t.commit(IDS.mara, sendMessage, {
    conversationId: mine.dmId,
    text,
    threadRootId: root,
    clientId,
  });
  if (sent.status !== 'ok') throw new Error(sent.status);
  return sent.result;
}

/** A message the owner types on the phone in a thread. */
async function askOnPhone(root: string, text: string) {
  const sent = await t.commit(IDS.mara, sendMessage, { conversationId: mine.dmId, text, threadRootId: root });
  if (sent.status !== 'ok') throw new Error(sent.status);
  return sent.result;
}

async function turnRow(id: string) {
  const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.id, id));
  if (!row) throw new Error('no turn');
  return row;
}

async function running(id: string) {
  const at = new Date();
  await t.services.db
    .update(dispatches)
    .set({ state: 'running', claimedAt: at })
    .where(eq(dispatches.id, id));
  return turnRow(id);
}

/** A thread asked at the desk, with the Finance answer a turn from the phone gave there. */
async function threadWithFinanceAnswer(question: string) {
  const { id } = await talks.start({ text: question, continue: false });
  const root = await postedFor(id);
  const auth = await phoneTurnReadingBooks(root.id);
  const replied = await callTool(t.services, auth, 'reply_in_thread', {
    messageId: root.id,
    text: `You owe Acme Supplies B.V. €${FIGURE}.`,
  });
  expect(replied.isError, JSON.stringify(replied.structuredContent)).not.toBe(true);
  talks.forget();
  await settle();
  return root;
}

const served = (turn: Parameters<typeof financeServedIn>[2]) =>
  financeServedIn(t.services.db, t.burrowId, turn);

describe('a turn from the desk stays one', () => {
  it('a desk follow-up deleted from Chat while its turn runs still gets no Finance', async () => {
    const root = await threadWithFinanceAnswer('What came in today?');
    const asked = await askAtDesk(root.id, 'And how much do I owe?');
    const turn = await running((await queuedFor(asked.id)).id);
    expect(turn.fromDesk).toBe(true);
    expect(await served(turn)).toBe(false);

    expect((await t.commit(IDS.mara, deleteMessage, { messageId: asked.id })).status).toBe('ok');
    const after = await turnRow(turn.id);
    expect(after.state).toBe('running');
    expect(after.fromDesk).toBe(true);
    expect(await served(after)).toBe(false);
    expect(await financeReader(t.services.db, after)).toBe(false);
    const auth = { dispatchId: turn.id, agentId: mine.agentId, burrowId: t.burrowId };
    const read = await callTool(t.services, auth, 'finance_overview', {});
    expect(read.isError).toBe(true);
    expect(JSON.stringify(read)).not.toContain(FIGURE);
  });

  it('a turn from the phone in the same thread gets Finance, also once its question is deleted', async () => {
    const root = await threadWithFinanceAnswer('Anything new?');
    const asked = await askOnPhone(root.id, 'What do I owe Acme Supplies?');
    const turn = await running((await queuedFor(asked.id)).id);
    expect(turn.fromDesk).toBe(false);
    expect(await served(turn)).toBe(true);
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: asked.id })).status).toBe('ok');
    expect(await served(await turnRow(turn.id))).toBe(true);
  });

  it('a desk follow-up never joins a queued turn from the phone, nor the other way round', async () => {
    const root = await threadWithFinanceAnswer('How is the month going?');
    const phone = await queuedFor((await askOnPhone(root.id, 'What do I owe?')).id);
    const desk = await queuedFor((await askAtDesk(root.id, 'And this week?')).id);
    expect(desk.id).not.toBe(phone.id);
    expect([phone.fromDesk, desk.fromDesk]).toEqual([false, true]);
    expect(await served(phone)).toBe(true);
    expect(await served(desk)).toBe(false);
    // Requests from the same side still share their queued turn.
    const again = await askOnPhone(root.id, 'And Example Trading?');
    const deskAgain = await askAtDesk(root.id, 'And next week?');
    const joined = await t.services.db
      .select({ id: dispatches.id })
      .from(dispatches)
      .where(inArray(dispatches.messageId, [again.id, deskAgain.id]));
    expect(joined).toEqual([]);

    await settle();
    const deskFirst = await queuedFor((await askAtDesk(root.id, 'Anything due?')).id);
    const phoneAfter = await queuedFor((await askOnPhone(root.id, 'Show me what is due.')).id);
    expect(phoneAfter.id).not.toBe(deskFirst.id);
    expect(await served(phoneAfter)).toBe(true);
    expect(await served(deskFirst)).toBe(false);
  });

  it('a running turn takes in follow-ups only from where it came from', async () => {
    const root = await threadWithFinanceAnswer('What is open?');
    const followUps = new FollowUps(t.services);

    const phoneTurn = await running((await queuedFor((await askOnPhone(root.id, 'What do I owe?')).id)).id);
    const deskWaiting = await queuedFor((await askAtDesk(root.id, 'And the rest?')).id);
    const phoneWaiting = await queuedFor((await askOnPhone(root.id, 'And Acme Supplies?')).id);
    const intoPhone = await followUps.beat(phoneTurn, []);
    expect(intoPhone.map((i) => i.dispatchId)).toEqual([phoneWaiting.id]);
    expect(intoPhone.map((i) => i.dispatchId)).not.toContain(deskWaiting.id);
    followUps.forget(phoneTurn.id);

    await settle();
    const deskTurn = await running((await queuedFor((await askAtDesk(root.id, 'Anything due?')).id)).id);
    const phoneNext = await queuedFor((await askOnPhone(root.id, 'What is due exactly?')).id);
    const deskNext = await queuedFor((await askAtDesk(root.id, 'And tomorrow?')).id);
    const intoDesk = await followUps.beat(deskTurn, []);
    expect(intoDesk.map((i) => i.dispatchId)).toEqual([deskNext.id]);
    expect(intoDesk.map((i) => i.dispatchId)).not.toContain(phoneNext.id);
    followUps.forget(deskTurn.id);
  });

  it('a retry of a desk turn stays from the desk once its question is gone; a phone one keeps Finance', async () => {
    const root = await threadWithFinanceAnswer('What changed?');
    const fail = async (id: string) =>
      t.services.db
        .update(dispatches)
        .set({
          state: 'failed',
          finishedAt: new Date(),
          failure: {
            code: 'provider',
            reason: 'It stopped.',
            messageId: null,
            retriedAt: null,
            retryDispatchId: null,
          },
        })
        .where(eq(dispatches.id, id));

    const asked = await askAtDesk(root.id, 'What do I owe?');
    const deskTurn = await queuedFor(asked.id);
    await fail(deskTurn.id);
    const retried = await t.commit(IDS.mara, retryDispatch, { dispatchId: deskTurn.id });
    if (retried.status !== 'ok') throw new Error(retried.status);
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: asked.id })).status).toBe('ok');
    const retry = await turnRow(retried.result.dispatchId);
    expect([retry.trigger, retry.fromDesk]).toEqual(['retry', true]);
    expect(await served(retry)).toBe(false);

    await settle();
    const phoneTurn = await queuedFor((await askOnPhone(root.id, 'What do I owe Acme Supplies?')).id);
    await fail(phoneTurn.id);
    const again = await t.commit(IDS.mara, retryDispatch, { dispatchId: phoneTurn.id });
    if (again.status !== 'ok') throw new Error(again.status);
    const phoneRetry = await turnRow(again.result.dispatchId);
    expect(phoneRetry.fromDesk).toBe(false);
    expect(await served(phoneRetry)).toBe(true);
  });

  it('an older turn is told by its question while that is there, and gets no Finance once it is gone', async () => {
    const root = await threadWithFinanceAnswer('Any news?');
    const asked = await askOnPhone(root.id, 'What do I owe?');
    await settle();
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, mine.agentId, mine.dmId, {
      trigger: 'dm',
      messageId: asked.id,
      threadRootId: root.id,
      fromDesk: null,
    });
    expect(await served(await turnRow(dispatchId))).toBe(true);
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: asked.id })).status).toBe('ok');
    expect(await served(await turnRow(dispatchId))).toBe(false);
  });

  it('what carries on a desk turn, or is done at the desk, comes from the desk', async () => {
    const root = await threadWithFinanceAnswer('What is due?');
    const desk = await queuedFor((await askAtDesk(root.id, 'And next month?')).id);
    const phone = await queuedFor((await askOnPhone(root.id, 'And this month?')).id);
    const db = t.services.db;
    expect(await runInDispatchScope(dispatchScopeOf(desk), () => newTurnFromDesk(db, {}))).toBe(true);
    expect(await runInDispatchScope(dispatchScopeOf(phone), () => newTurnFromDesk(db, {}))).toBe(false);
    expect(await newTurnFromDesk(db, { dispatchIds: [phone.id, desk.id] })).toBe(true);
    expect(await atTheDesk(() => newTurnFromDesk(db, { dispatchIds: [phone.id] }))).toBe(true);
    expect(await newTurnFromDesk(db, { messageId: 'msg_gone' })).toBe(null);
    // What the person does at the desk (a yes there) reaches the queue through the commit pipeline.
    await settle();
    const done = await atTheDesk(() =>
      t.commit(IDS.mara, sendMessage, {
        conversationId: mine.dmId,
        text: 'Go ahead.',
        threadRootId: root.id,
      }),
    );
    if (done.status !== 'ok') throw new Error(done.status);
    const woken = await queuedFor(done.result.id);
    expect(woken.fromDesk).toBe(true);
    expect(await served(woken)).toBe(false);
  });
});

/** The owner's business, as a Finance card's title names it. */
const BUSINESS = 'Voorbeeld Holding';
let books: { adminId: string; expense: string; liability: string } | null = null;

/** The owner's books with one business, made once. */
async function theBooks() {
  if (books) return books;
  const made = await t.commit(IDS.mara, financeCreateAdministration, {
    name: BUSINESS,
    legalName: `${BUSINESS} B.V.`,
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
  if (made.status !== 'ok') throw new Error('no business');
  const accounts = await t.services.db
    .select()
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, made.result.id))
    .orderBy(asc(financeAccounts.code));
  books = {
    adminId: made.result.id,
    expense: accounts.find((a) => a.type === 'expense' && !a.role)?.code ?? '',
    liability: accounts.find((a) => a.type === 'liability' && !a.role)?.code ?? '',
  };
  return books;
}

/** A phone turn in the thread drafts a booking and asks the owner with a card to post it. */
async function bookingCardIn(root: string) {
  const { adminId, expense, liability } = await theBooks();
  const auth = await phoneTurnReadingBooks(root);
  const drafted = await callTool(t.services, auth, 'finance_propose', {
    administrationId: adminId,
    kind: 'memorial',
    entryDate: '2027-01-30',
    description: 'Printer ink',
    lines: [
      { accountCode: expense, debit: 4321, description: 'Printer ink' },
      { accountCode: liability, credit: 4321, description: 'Printer ink' },
    ],
  });
  expect(drafted.isError, JSON.stringify(drafted.structuredContent)).not.toBe(true);
  const proposal = (drafted.structuredContent as { proposal: { id: string; version: number } }).proposal;
  const asked = await callTool(t.services, auth, 'finance_post', {
    proposalId: proposal.id,
    expectedVersion: proposal.version,
  });
  const approvalId = (asked.structuredContent as { approvalId: string }).approvalId;
  const [card] = await t.services.db.select().from(approvals).where(eq(approvals.id, approvalId));
  if (!card) throw new Error(`no card: ${JSON.stringify(asked.structuredContent)}`);
  return card;
}

/** The owner's latest message in a thread. */
async function lastFromOwner(root: string) {
  const [row] = await t.services.db
    .select()
    .from(messages)
    .where(and(eq(messages.threadRootId, root), eq(messages.authorId, IDS.mara)))
    .orderBy(desc(messages.ord))
    .limit(1);
  if (!row) throw new Error('nothing from the owner');
  return row;
}

describe('a no to a Finance card', () => {
  it('names nothing of the books, with a note or without: in a share, in search and at the desk', async () => {
    const { id } = await talks.start({ text: 'Can you book the printer ink?', continue: false });
    const root = await postedFor(id);
    const noted = await bookingCardIn(root.id);
    expect(noted.title).toContain(BUSINESS);
    const note = `Not on ${BUSINESS}’s books, it was for home.`;
    const no = await t.commit(IDS.mara, decideApproval, { number: noted.number, decision: 'decline', note });
    expect(no.status).toBe('ok');
    const withNote = await lastFromOwner(root.id);
    // In the owner's Chat the reply keeps their note; it is a Finance message, so only there it reads in full.
    expect(withNote.text).toContain(financeCardDeclined(null));
    expect(withNote.text).toContain(note);
    expect(withNote.text).not.toContain(noted.title);
    expect(withNote.finance).toBe(true);

    const bare = await bookingCardIn(root.id);
    expect(
      (await t.commit(IDS.mara, decideApproval, { number: bare.number, decision: 'decline' })).status,
    ).toBe('ok');
    const withoutNote = await lastFromOwner(root.id);
    expect(withoutNote.id).not.toBe(withNote.id);
    expect(withoutNote.text).toContain(financeCardDeclined(null));
    expect(withoutNote.text).not.toContain(BUSINESS);

    // The desk screen showing this conversation.
    const session = await talks.session();
    const shown = session.messages.map((m) => m.id);
    expect(shown).toEqual(expect.arrayContaining([withNote.id, withoutNote.id]));
    expect(session.messages.find((m) => m.id === withNote.id)?.paragraphs.join(' ')).toContain('Finance');
    expect(JSON.stringify(session)).not.toContain(BUSINESS);
    talks.forget();

    // A link to the thread.
    const shared = await loadShareThread(t.services.db, t.burrowId, IDS.mara, { rootId: root.id });
    const sharedIds = shared.shown.map((s) => s.row.id);
    expect(sharedIds).toEqual(expect.arrayContaining([withNote.id, withoutNote.id]));
    expect(JSON.stringify(shared.shown.map((s) => s.row.text))).not.toContain(BUSINESS);

    // Search: the bare no is found by its plain words, nothing by the books' names.
    await t.services.background.settle();
    await vi.waitFor(
      async () => {
        const found = await t.services.db
          .select({ id: searchDocuments.id })
          .from(searchDocuments)
          .where(eq(searchDocuments.id, withoutNote.id));
        if (found.length !== 1) throw new Error('not indexed yet');
      },
      { interval: 10, timeout: 5000 },
    );
    const named = await t.services.db
      .select({ id: searchDocuments.id })
      .from(searchDocuments)
      .where(and(eq(searchDocuments.burrowId, t.burrowId), ilike(searchDocuments.text, `%${BUSINESS}%`)));
    expect(named).toEqual([]);
    expect(
      await t.services.db.select().from(searchDocuments).where(eq(searchDocuments.id, withNote.id)),
    ).toEqual([]);
  });
});

/** A card the agent asks in a turn, about something ordinary. */
async function ordinaryCard(turnId: string, conversationId = mine.dmId) {
  const auth = { dispatchId: turnId, agentId: mine.agentId, burrowId: t.burrowId };
  const asked = await callTool(t.services, auth, 'request_approval', {
    conversationId,
    action: { type: 'custom', params: { name: 'Tidy the canvas', keyId: 'canvas.write', data: {} } },
    whatHappens: ['The canvas is tidied'],
    explainer: 'You asked for it.',
    summary: 'Tidy the canvas.',
  });
  expect(asked.isError, JSON.stringify(asked.structuredContent)).not.toBe(true);
  const [card] = await t.services.db
    .select()
    .from(approvals)
    .where(eq(approvals.createdByDispatchId, turnId))
    .orderBy(desc(approvals.number))
    .limit(1);
  if (!card) throw new Error('no card');
  return card;
}

/** The turn a message queued. */
async function turnOf(messageId: string) {
  return vi.waitFor(
    async () => {
      const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.messageId, messageId));
      if (!row) throw new Error('not queued yet');
      return row;
    },
    { interval: 10, timeout: 5000 },
  );
}

describe('what a card wakes keeps where its turn came from', () => {
  it('a no on the phone to a card a finished desk turn asked for wakes a desk turn', async () => {
    const root = await threadWithFinanceAnswer('Tidy things up?');
    const desk = await running((await queuedFor((await askAtDesk(root.id, 'Tidy the canvas?')).id)).id);
    const card = await ordinaryCard(desk.id);
    await settle();
    expect(
      (await t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'decline' })).status,
    ).toBe('ok');
    const [decided] = await t.services.db.select().from(approvals).where(eq(approvals.id, card.id));
    expect(decided?.decidedAtDesk).toBe(false);
    const woken = await turnOf((await lastFromOwner(root.id)).id);
    expect([woken.trigger, woken.fromDesk]).toEqual(['approval_declined', true]);
    expect(await served(woken)).toBe(false);
  });

  it('a Vault card a finished desk turn posted wakes a desk turn when it is answered on the phone', async () => {
    const root = await threadWithFinanceAnswer('Can you sign in there?');
    const desk = await running(
      (await queuedFor((await askAtDesk(root.id, 'Sign in to example.com?')).id)).id,
    );
    const auth = { dispatchId: desk.id, agentId: mine.agentId, burrowId: t.burrowId };
    const asked = await callTool(t.services, auth, 'vault_ask', { kind: 'code', name: 'example.com' });
    expect(asked.isError, JSON.stringify(asked.structuredContent)).not.toBe(true);
    const cardId = (asked.structuredContent as { messageId: string }).messageId;
    await settle();
    const vault = await t.services.guides.answerVaultCard(t.burrowId, IDS.mara, cardId, {
      actionId: VAULT_ASK_DECLINE,
    });
    expect(vault?.wake).toBe(true);
    const acted = await t.commit(IDS.mara, actOnGuide, {
      messageId: cardId,
      actionId: VAULT_ASK_DECLINE,
      ...(vault ? { vault } : {}),
    });
    expect(acted.status).toBe('ok');
    const woken = await turnOf(cardId);
    expect(woken.fromDesk).toBe(true);
    expect(await served(woken)).toBe(false);
  });

  it('More detail asked for on the phone under a desk answer is a phone turn, which may use Finance', async () => {
    const root = await threadWithFinanceAnswer('How are things?');
    const desk = await running(
      (await queuedFor((await askAtDesk(root.id, 'Anything I should know?')).id)).id,
    );
    expect(desk.fromDesk).toBe(true);
    const auth = { dispatchId: desk.id, agentId: mine.agentId, burrowId: t.burrowId };
    const replied = await callTool(t.services, auth, 'reply_in_thread', {
      messageId: root.id,
      text: 'All quiet.',
      more: 'what came in and what went out',
    });
    expect(replied.isError, JSON.stringify(replied.structuredContent)).not.toBe(true);
    const short = (replied.structuredContent as { messageId: string }).messageId;
    const [said] = await t.services.db.select().from(messages).where(eq(messages.id, short));
    expect(said?.dispatchId).toBe(desk.id);
    await settle();
    expect((await t.commit(IDS.mara, requestMore, { messageId: short })).status).toBe('ok');
    const [more] = await t.services.db
      .select()
      .from(dispatches)
      .where(and(eq(dispatches.messageId, short), eq(dispatches.trigger, 'expand')));
    if (!more) throw new Error('no turn for the detail');
    expect(more.fromDesk).toBe(false);
    expect(await served(await running(more.id))).toBe(true);
  });

  it('a yes given at the desk wakes a desk turn when the action runs later, outside the desk', async () => {
    const root = await threadWithFinanceAnswer('Anything to tidy?');
    const phone = await running((await queuedFor((await askOnPhone(root.id, 'Tidy the canvas?')).id)).id);
    const card = await ordinaryCard(phone.id);
    await settle();
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const yes = await atTheDesk(() =>
      t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve', executeAt: later }),
    );
    expect(yes.status).toBe('ok');
    const [decided] = await t.services.db.select().from(approvals).where(eq(approvals.id, card.id));
    expect(decided?.decidedAtDesk).toBe(true);
    // Its time comes: the engine runs it from its own loop, not from the desk.
    await t.services.db
      .update(approvals)
      .set({ executeAt: new Date(Date.now() - 1000) })
      .where(eq(approvals.id, card.id));
    await t.services.approvals.reevaluate(t.burrowId, { approvalIds: [card.id] });
    const woken = await vi.waitFor(
      async () => {
        const [row] = await t.services.db.select().from(dispatches).where(eq(dispatches.approvalId, card.id));
        if (!row) throw new Error('not woken yet');
        return row;
      },
      { interval: 10, timeout: 5000 },
    );
    expect([woken.trigger, woken.fromDesk]).toEqual(['approval_granted', true]);
    expect(await served(woken)).toBe(false);
  });

  it('an undone answer forgets where it was given', async () => {
    const root = await threadWithFinanceAnswer('Tidy later?');
    const phone = await running((await queuedFor((await askOnPhone(root.id, 'Tidy the canvas?')).id)).id);
    const card = await ordinaryCard(phone.id);
    await settle();
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await atTheDesk(() =>
      t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve', executeAt: later }),
    );
    expect((await t.commit(IDS.mara, undoDecision, { number: card.number })).status).toBe('ok');
    const [undone] = await t.services.db.select().from(approvals).where(eq(approvals.id, card.id));
    expect([undone?.state, undone?.decidedAtDesk]).toEqual(['pending', null]);
  });

  it('a turn carrying on one whose origin is lost is stored as the desk’s, never as an older turn’s null', async () => {
    const root = await threadWithFinanceAnswer('What about the canvas?');
    const asked = await askOnPhone(root.id, 'Tidy the canvas?');
    // A turn made before origins were kept, whose question is then deleted: where it came from is lost.
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, mine.agentId, mine.dmId, {
      trigger: 'dm',
      messageId: asked.id,
      threadRootId: root.id,
      fromDesk: null,
    });
    const card = await ordinaryCard(dispatchId);
    expect((await t.commit(IDS.mara, deleteMessage, { messageId: asked.id })).status).toBe('ok');
    await settle();
    expect(
      (await t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'decline' })).status,
    ).toBe('ok');
    // The no's reply survives, but the turn it woke reads as no-Finance for good.
    const woken = await turnOf((await lastFromOwner(root.id)).id);
    expect(woken.fromDesk).toBe(true);
    expect(await served(woken)).toBe(false);
    expect(storedOrigin(null)).toBe(true);
  });
});
