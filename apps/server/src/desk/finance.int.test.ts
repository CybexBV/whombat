/**
 * The desk screen never shows or says what Finance gave back (`finance-line.ts`, `ownersOwnTurn` in
 * `finance/module.ts`): a question asked at the desk gets no Finance, and a Finance answer in a desk conversation (one
 * the owner's phone turn left in the desk thread) is shown, said and listed as one fixed line, with nothing of what the
 * turn with Finance in view is doing. Needs Postgres: the question, its turn, the Finance mark and the activity rows
 * are rows, and posting goes through the commit pipeline.
 */
import { newId } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { deleteMessage } from '../commands/message-edits';
import { sendMessage } from '../commands/messages';
import { activities, dispatches, messages } from '../db/schema/index';
import { financeSetEnabled } from '../finance/commands/settings';
import { financeServedIn } from '../finance/module';
import { callTool } from '../mcp/server';
import { withToolActivity } from '../runtime/activity-mcp';
import { IDS } from '../seed/test-world';
import { deletedAfterRead } from '../test/deleted-after-read';
import { useTestServer } from '../test/harness';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { agentTokenFor } from '../test/tokens';
import { deskAnswer } from './finance-line';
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
