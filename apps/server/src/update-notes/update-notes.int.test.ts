/**
 * The note about an update (docs/decisions/update-notes.md), end to end: a new last update queues the assistant's quiet
 * turn once, the turn is told what changed and may only write the note, the note lands in the Inbox; without an AI, or
 * when the turn takes too long, the Inbox tells it in Whombat's own words; an unread note and the next update become
 * one. Postgres because every step is a signed commit, a queued turn and a read of the person's Inbox.
 */
import type { UpdateFacts } from '@whombat/control-contracts/local';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueDispatchToken } from '../auth/agent-tokens';
import { dispatches, runtimeReleases, updateNotes } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { ignoreNeedsYou } from '../home/snoozes';
import { buildDispatchContext } from '../runtime/context';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { addPersonalAgent } from '../test/personal';
import { UPDATE_NOTE_KEPT_MS, UPDATE_NOTE_WRITING_MAX_MS } from './commands';
import { plainNote } from './facts';
import { updateNoteNeedsYou } from './inbox';
import { UpdateNoteWatcher, updateNotePass } from './watch';

const R0 = 'whombat-20261127.2';
const R1 = 'whombat-20261129.1';
const R2 = 'whombat-20261130.1';
const R3 = 'whombat-20261201.1';

const t = useTestServer({ seed: true, listen: true, env: { WHOMBAT_RELEASE_ID: R1 } });
let now = new Date('2026-11-29T04:00:00Z');
let realClock: () => Date;
let update: UpdateFacts | null = null;
let personId = '';
const runsNow = {
  whombat: '0.321.0',
  assistant: '0.23.5',
  system: '26.05',
  systemBuild: '26.05.20261128.bbb',
};

const lastUpdate = (release: string, from: string, at: string) =>
  ({ state: 'idle', current: release, lastUpdate: { release, from, at } }) as unknown as UpdateFacts;

async function noteRow(release: string) {
  const [row] = await t.services.db
    .select()
    .from(updateNotes)
    .where(and(eq(updateNotes.burrowId, TEST_BURROW_ID), eq(updateNotes.releaseId, release)));
  return row;
}

async function inbox() {
  return updateNoteNeedsYou({ db: t.services.db, burrowId: TEST_BURROW_ID, personId, now, locale: 'en-GB' });
}

async function noteTurns() {
  return t.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.burrowId, TEST_BURROW_ID), eq(dispatches.trigger, 'update_note')));
}

beforeAll(async () => {
  realClock = t.services.clock;
  t.services.clock = () => now;
  await addPersonalAgent(t.services, TEST_BURROW_ID, IDS.mara);
  personId = (await thePerson(t.services.db, TEST_BURROW_ID))?.id ?? '';
  await t.services.db.insert(runtimeReleases).values([
    {
      releaseId: R0,
      version: '0.320.0',
      firstStartedAt: new Date('2026-11-27T03:00:00Z'),
      runs: { whombat: '0.320.0', assistant: '0.23.4', system: '26.05', systemBuild: '26.05.20260924.aaa' },
    },
    { releaseId: R1, version: '0.321.0', firstStartedAt: new Date('2026-11-29T03:00:00Z') },
  ]);
});

afterAll(() => {
  t.services.clock = realClock;
});

describe('a note about an update', () => {
  it('queues the assistant’s quiet turn once, keeping what this release runs', async () => {
    update = lastUpdate(R1, R0, '2026-11-29T03:00:00Z');
    const watcher = new UpdateNoteWatcher(t.services, {
      update: () => update,
      ready: async () => true,
      runs: () => runsNow,
    });
    await watcher.pass();
    await watcher.pass();
    const turns = await noteTurns();
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ state: 'queued', onBehalfOfAccountId: expect.any(String) });
    expect(await noteRow(R1)).toMatchObject({ state: 'writing', fromRelease: R0, dispatchId: turns[0]?.id });
    const [kept] = await t.services.db
      .select()
      .from(runtimeReleases)
      .where(eq(runtimeReleases.releaseId, R1));
    expect(kept?.runs).toMatchObject({ assistant: '0.23.5', systemBuild: '26.05.20261128.bbb' });
    // Nothing shows while the note is being written.
    expect(await inbox()).toEqual([]);
  });

  it('tells the turn what changed, serves it update_note alone and lands the note in the Inbox', async () => {
    const [turn] = await noteTurns();
    if (!turn) throw new Error('no turn');
    const context = await buildDispatchContext(t.services, turn);
    expect(context.updateNote?.changes.map((c) => c.part)).toEqual(['whombat', 'assistant', 'system']);
    expect(context.updateNote?.changelog.length).toBeGreaterThan(0);
    const token = await issueDispatchToken(t.services, turn.id);
    const mcp = await mcpClient(t.baseUrl, token.token);
    try {
      const names = (await mcp.client.listTools()).tools.map((x) => x.name);
      expect(names).toEqual(['update_note']);
      expect(
        (await mcp.call('post_message', { conversationId: turn.conversationId, text: 'hi' })).isError,
      ).toBe(true);
      expect((await mcp.call('update_note', { note: `You now run ${R1}.` })).isError).toBe(true);
      const note =
        'Whombat updated itself overnight: your assistant runs on a newer engine and the system got its security fixes.';
      expect(await mcp.call('update_note', { note })).toMatchObject({ isError: false, body: { kept: true } });
      expect((await mcp.call('update_note', { note })).isError).toBe(true);
      const [item] = await inbox();
      expect(item).toMatchObject({ ref: { kind: 'update_note', id: R1 }, nature: 'fyi', body: note });
    } finally {
      await mcp.close();
    }
  });

  it('tells it plainly without an AI, covering an unread earlier note in one', async () => {
    now = new Date('2026-11-30T04:00:00Z');
    update = lastUpdate(R2, R1, '2026-11-30T03:00:00Z');
    const state = await updateNotePass(t.services, TEST_BURROW_ID, {
      update: () => update,
      ready: async () => false,
      runsNow: { ...runsNow, whombat: '0.322.0' },
      releaseId: R2,
      since: now,
    });
    expect(state).toBe('plain');
    const row = await noteRow(R2);
    expect(row).toMatchObject({ state: 'plain', fromRelease: R0, dispatchId: null });
    expect(row?.facts.several).toBe(true);
    const items = await inbox();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ ref: { id: R2 }, body: plainNote(row?.facts as never, 'en-GB') });
    expect(await noteTurns()).toHaveLength(1);
  });

  it('tells it plainly when the turn takes too long, and starts afresh after a settled note', async () => {
    await t.services.pipeline.commit(
      ignoreNeedsYou,
      { ref: { kind: 'update_note', id: R2 }, ignored: true },
      { burrowId: TEST_BURROW_ID, actorId: personId },
    );
    now = new Date('2026-12-01T04:00:00Z');
    update = lastUpdate(R3, R2, '2026-12-01T03:00:00Z');
    const options = { update: () => update, ready: async () => true, runsNow, releaseId: R3, since: now };
    expect(await updateNotePass(t.services, TEST_BURROW_ID, options)).toBe('writing');
    expect(await noteRow(R3)).toMatchObject({ fromRelease: R2 });
    expect((await noteRow(R3))?.facts.several).toBeUndefined();
    now = new Date(now.getTime() + UPDATE_NOTE_WRITING_MAX_MS);
    await updateNotePass(t.services, TEST_BURROW_ID, options);
    const row = await noteRow(R3);
    expect(row?.state).toBe('plain');
    const [turn] = await t.services.db
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, row?.dispatchId ?? ''));
    expect(turn?.state).toBe('cancelled');
    expect((await inbox())[0]?.ref.id).toBe(R3);
  });

  it('lets a note go a month after its update when none is being written', async () => {
    expect(await noteRow(R1)).toMatchObject({ state: 'written' });
    now = new Date(new Date('2026-11-29T03:00:00Z').getTime() + UPDATE_NOTE_KEPT_MS + 3600_000);
    const options = { update: () => update, ready: async () => true, runsNow, releaseId: R3, since: now };
    await updateNotePass(t.services, TEST_BURROW_ID, options);
    expect(await noteRow(R1)).toBeUndefined();
    expect(await noteRow(R2)).toBeDefined();
    expect(await noteRow(R3)).toBeDefined();
  });

  it('never starts a note again for an update that was let go a month later', async () => {
    const turns = (await noteTurns()).length;
    now = new Date(Date.parse(update?.lastUpdate?.at ?? '') + UPDATE_NOTE_KEPT_MS + 3600_000);
    const options = { update: () => update, ready: async () => true, runsNow, releaseId: R3, since: now };
    await updateNotePass(t.services, TEST_BURROW_ID, options);
    expect(await noteRow(R3)).toBeUndefined();
    expect(await updateNotePass(t.services, TEST_BURROW_ID, options)).toBeNull();
    expect(await noteRow(R3)).toBeUndefined();
    expect((await noteTurns()).length).toBe(turns);
  });
});
