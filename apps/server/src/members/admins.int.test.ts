/**
 * Admins and who sees which channel, over the session (docs/decisions/members-channels.md): the owner makes an admin;
 * an admin's session resolves the admin's ops besides a member's, sees every channel, makes channels, invites members
 * at `talk` or `ask` only and withdraws only their own invitations, and sets which channels a member sees; only the
 * owner makes admins and removes people. An invitation carries the role and the channels. Needs Postgres: sessions,
 * people, invitations and channel rows are read on every request.
 */
import { newId, topics } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHANNEL_ACCESS_SCHEMA, NewerAutomationsGate } from '../automations/release-gate';
import { PICKED_CHANNELS_LATER_TEXT } from '../channels/commands';
import { conversations, memberInvites, principals } from '../db/schema/index';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';

const m = useManagedRuntime({ seed: true });
let owner: TestSessionClient;
let board: string;
let archived: string;

type Ok = { t: 'result'; output: Record<string, unknown> };
type Person = { c: TestSessionClient; principalId: string };

async function channel(
  slug: string,
  options: { picked?: boolean; archived?: boolean } = {},
): Promise<string> {
  const id = newId('conversation');
  await m.t.services.db.insert(conversations).values({
    id,
    burrowId: TEST_BURROW_ID,
    kind: 'channel',
    slug,
    title: slug,
    ...(options.picked ? { channelVisibility: 'picked' as const } : {}),
    ...(options.archived ? { chatArchivedAt: new Date() } : {}),
  });
  return id;
}

/** Someone invited by `by` and joined on a new device: their session and person. */
async function joined(
  by: TestSessionClient,
  name: string,
  input: Record<string, unknown> = {},
): Promise<Person> {
  const made = (await by.request('members.invite', { name, access: 'ask', ...input })) as unknown as Ok;
  expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
  const c = await m.client(testIdentity());
  const answer = (await c.request('enroll.invite.accept', {
    secret: (made.output as { secret: string }).secret,
    name,
    endpoint: { label: `${name}’s phone`, platform: 'web' },
  })) as unknown as Ok;
  const [p] = await m.t.services.db
    .select()
    .from(principals)
    .where(eq(principals.accountId, answer.output.accountId as string));
  return { c, principalId: p?.id as string };
}

const channelIds = async (who: TestSessionClient, archivedToo = false) => {
  const out = (await who.request('channels.list', {
    params: { burrow: 'burrow-hq' },
    query: archivedToo ? { archived: true } : {},
  })) as unknown as Ok;
  return ((out.output?.channels ?? []) as { id: string }[]).map((c) => c.id);
};

const readMessages = (who: TestSessionClient, conversationId: string) =>
  who.request('messages.list', { params: { burrow: 'burrow-hq', conversationId }, query: {} });

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  owner = await m.client(await m.enroll(IDS.mara));
  board = await channel('board', { picked: true });
  archived = await channel('old', { archived: true });
});

describe('an invitation with channels', () => {
  it('lets the person in to the picked channels that still exist, and shows them where they were picked', async () => {
    const gone = await channel('gone', { picked: true });
    const made = (await owner.request('members.invite', {
      name: 'Ida',
      access: 'ask',
      channelIds: [board, gone],
    })) as unknown as Ok;
    expect(made.output).toMatchObject({ invite: { role: 'member', channelIds: [board, gone] } });
    await m.t.services.db.delete(conversations).where(eq(conversations.id, gone));
    const c = await m.client(testIdentity());
    await c.request('enroll.invite.accept', {
      secret: (made.output as { secret: string }).secret,
      name: 'Ida',
      endpoint: { label: 'Ida’s phone', platform: 'web' },
    });
    expect(await channelIds(c)).toContain(board);
    expect(await readMessages(c, board)).toMatchObject({ t: 'result' });
    // A channel that isn't this Whombat's is refused when inviting.
    expect(
      await owner.request('members.invite', { name: 'Jo', access: 'ask', channelIds: ['cnv_nowhere'] }),
    ).toMatchObject({ t: 'error', code: 'not_found' });
  });
});

describe('an admin', () => {
  let ada: Person;
  let noor: Person;

  beforeAll(async () => {
    ada = await joined(owner, 'Ada', { role: 'admin', access: 'talk' });
    noor = await joined(owner, 'Noor');
  });

  it('knows they are one, as everyone else does', async () => {
    expect(await ada.c.request('me.get', {})).toMatchObject({
      output: { memberships: [{ principalId: ada.principalId, role: 'member', admin: true }] },
    });
    const people = (await noor.c.request('channels.people', {
      params: { burrow: 'burrow-hq' },
    })) as unknown as Ok;
    const listed = people.output.people as { id: string; admin?: boolean }[];
    expect(listed.find((p) => p.id === ada.principalId)?.admin).toBe(true);
    expect(listed.find((p) => p.id === noor.principalId)?.admin).toBeUndefined();
    const list = (await owner.request('members.list', {})) as unknown as Ok;
    expect(list.output.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ principalId: ada.principalId, role: 'admin', channelIds: [] }),
        expect.objectContaining({ principalId: noor.principalId, role: 'member' }),
      ]),
    );
  });

  it('sees every channel, archived ones too, and makes one only for the members picked', async () => {
    expect(await channelIds(ada.c, true)).toContain(archived);
    expect(await channelIds(ada.c)).toContain(board);
    expect(await channelIds(noor.c)).not.toContain(board);
    expect(await channelIds(noor.c, true)).toEqual([]);
    const made = (await ada.c.request('channels.create', {
      params: { burrow: 'burrow-hq' },
      body: { name: 'design', visibility: 'picked', memberIds: [noor.principalId] },
    })) as unknown as Ok;
    expect(made.output).toMatchObject({ channel: { visibility: 'picked', memberIds: [noor.principalId] } });
    expect(await channelIds(noor.c)).toContain((made.output.channel as { id: string }).id);
    // A member makes none.
    expect(
      await noor.c.request('channels.create', { params: { burrow: 'burrow-hq' }, body: { name: 'mine' } }),
    ).toMatchObject({ t: 'error', code: 'unknown_op' });
  });

  it('invites members at talk or ask only, and withdraws only their own invitations', async () => {
    const mine = (await ada.c.request('members.invite', { name: 'Kai', access: 'talk' })) as unknown as Ok;
    expect(mine).toMatchObject({ t: 'result', output: { invite: { role: 'member', access: 'talk' } } });
    for (const input of [
      { name: 'Lou', access: 'work' },
      { name: 'Lou', access: 'ask', role: 'admin' },
    ])
      expect(await ada.c.request('members.invite', input), JSON.stringify(input)).toMatchObject({
        t: 'error',
        code: 'not_allowed',
        details: { code: 'owner_only' },
      });
    const owners = (await owner.request('members.invite', { name: 'Max', access: 'ask' })) as unknown as Ok;
    const ownersId = (owners.output.invite as { id: string }).id;
    // Their list holds only the invitations they may withdraw; the owner's lists every one.
    const listedBy = async (who: TestSessionClient) =>
      (((await who.request('members.list', {})) as unknown as Ok).output.invites as { id: string }[]).map(
        (i) => i.id,
      );
    const minesId = (mine.output.invite as { id: string }).id;
    expect(await listedBy(ada.c)).toEqual([minesId]);
    expect(await listedBy(owner)).toEqual(expect.arrayContaining([minesId, ownersId]));
    expect(await ada.c.request('members.withdrawInvite', { inviteId: ownersId })).toMatchObject({
      t: 'error',
      details: { code: 'owner_only' },
    });
    expect(await ada.c.request('members.withdrawInvite', { inviteId: minesId })).toMatchObject({
      t: 'result',
    });
    const [row] = await m.t.services.db.select().from(memberInvites).where(eq(memberInvites.id, minesId));
    expect(row?.createdById).toBe(ada.principalId);
    await owner.request('members.withdrawInvite', { inviteId: ownersId });
  });

  it('never makes admins, removes people or changes what they may do', async () => {
    for (const [op, input] of [
      ['members.setRole', { principalId: noor.principalId, role: 'admin' }],
      ['members.remove', { principalId: noor.principalId }],
      ['members.setAccess', { principalId: noor.principalId, access: 'work' }],
      ['approvals.list', {}],
    ] as const)
      expect(await ada.c.request(op, input), op).toMatchObject({ t: 'error', code: 'unknown_op' });
  });

  it('sets which channels a member sees, which holds at once and tells them', async () => {
    const frames: { topic: string; type: string }[] = [];
    const off = m.t.services.bus.onFrame((f) => frames.push({ topic: f.topic, type: f.event.type }));
    try {
      expect(
        await ada.c.request('members.setChannels', { principalId: noor.principalId, channelIds: [board] }),
      ).toMatchObject({
        t: 'result',
        output: { member: { principalId: noor.principalId, channelIds: [board] } },
      });
      expect(await readMessages(noor.c, board)).toMatchObject({ t: 'result' });
      expect(
        await ada.c.request('members.setChannels', { principalId: noor.principalId, channelIds: [] }),
      ).toMatchObject({ t: 'result' });
      expect(await readMessages(noor.c, board)).toMatchObject({ t: 'error', code: 'not_found' });
    } finally {
      off();
    }
    expect(frames).toContainEqual({ topic: topics.me(noor.principalId), type: 'channels.changed' });
    // An admin sees every channel already: they have no list.
    expect(
      await owner.request('members.setChannels', { principalId: ada.principalId, channelIds: [board] }),
    ).toMatchObject({ t: 'error', code: 'bad_request' });
  });

  it('is made a member again by the owner, which holds from the next request', async () => {
    expect(
      await owner.request('members.setRole', { principalId: ada.principalId, role: 'member' }),
    ).toMatchObject({ t: 'result', output: { member: { role: 'member' } } });
    expect(await ada.c.request('members.list', {})).toMatchObject({ t: 'error', code: 'unknown_op' });
    expect(await channelIds(ada.c)).not.toContain(board);
    expect(
      await owner.request('members.setRole', { principalId: ada.principalId, role: 'admin' }),
    ).toMatchObject({ t: 'result', output: { member: { role: 'admin' } } });
    expect(await ada.c.request('members.list', {})).toMatchObject({ t: 'result' });
  });

  it('made a member again when no channel is open to everyone, still hears that their list changed', async () => {
    const db = m.t.services.db;
    const open = (
      await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.burrowId, TEST_BURROW_ID),
            eq(conversations.kind, 'channel'),
            isNull(conversations.channelVisibility),
          ),
        )
    ).map((c) => c.id);
    const frames: { topic: string; type: string }[] = [];
    const off = m.t.services.bus.onFrame((f) => frames.push({ topic: f.topic, type: f.event.type }));
    try {
      if (open.length)
        await db
          .update(conversations)
          .set({ channelVisibility: 'picked' })
          .where(inArray(conversations.id, open));
      expect(
        await owner.request('members.setRole', { principalId: ada.principalId, role: 'member' }),
      ).toMatchObject({ t: 'result' });
      expect(await channelIds(ada.c)).toEqual([]);
    } finally {
      off();
      if (open.length)
        await db
          .update(conversations)
          .set({ channelVisibility: null })
          .where(inArray(conversations.id, open));
      await owner.request('members.setRole', { principalId: ada.principalId, role: 'admin' });
    }
    expect(frames).toContainEqual({ topic: topics.me(ada.principalId), type: 'channels.changed' });
  });
});

describe('while the release the box would go back to doesn’t know who sees which channel', () => {
  /** A gate as on a box updated from a release with `schema`: production, with a release to go back to. */
  const gateFor = (schema: string) => {
    const gate = new NewerAutomationsGate(
      { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: 'rel-now' },
      async () => true,
      async () => schema,
    );
    gate.follow(() => ({
      state: 'Healthy',
      current: 'rel-now',
      candidate: null,
      lastCheckedAt: null,
      deferredReason: null,
      failure: null,
      lastUpdate: { release: 'rel-now', from: 'rel-before', at: new Date().toISOString() },
    }));
    return gate;
  };
  const params = { burrow: 'burrow-hq' };
  const later = { t: 'error', code: 'conflict', details: { code: 'members_later' } };
  let pia: Person;

  beforeAll(async () => {
    pia = await joined(owner, 'Pia');
  });

  it('nobody makes a channel for only some people, so going back never opens one to everyone', async () => {
    const opened = m.t.services.newerAutomations;
    // A box updated from the release before who sees which channel (0052 runs in Production).
    m.t.services.newerAutomations = gateFor('0052_t3_watch_repo');
    try {
      const picked = await owner.request('channels.create', {
        params,
        body: { name: 'pay', visibility: 'picked', memberIds: [pia.principalId] },
      });
      expect(picked).toMatchObject(later);
      expect((picked as unknown as { message: string }).message).toBe(PICKED_CHANNELS_LATER_TEXT);
      // A channel for everyone is made as ever, and renamed; narrowing it waits.
      const made = (await owner.request('channels.create', {
        params,
        body: { name: 'lobby' },
      })) as unknown as Ok;
      const lobby = (made.output.channel as { id: string }).id;
      const at = { ...params, conversationId: lobby };
      expect(await owner.request('channels.update', { params: at, body: { name: 'hall' } })).toMatchObject({
        t: 'result',
      });
      expect(
        await owner.request('channels.update', {
          params: at,
          body: { visibility: 'picked', memberIds: [pia.principalId] },
        }),
      ).toMatchObject(later);
      expect(
        await owner.request('channels.update', {
          params: { ...params, conversationId: board },
          body: { memberIds: [pia.principalId] },
        }),
      ).toMatchObject(later);
      expect(
        await owner.request('members.setChannels', { principalId: pia.principalId, channelIds: [board] }),
      ).toMatchObject(later);
      expect(
        await owner.request('members.invite', { name: 'Quin', access: 'ask', channelIds: [board] }),
      ).toMatchObject(later);
      // An invitation without such a channel goes out as ever.
      const plain = (await owner.request('members.invite', { name: 'Quin', access: 'ask' })) as unknown as Ok;
      expect(plain).toMatchObject({ t: 'result' });
      await owner.request('members.withdrawInvite', { inviteId: (plain.output.invite as { id: string }).id });
      expect(await channelIds(pia.c)).not.toContain(board);

      // The next release, whose way back knows who sees which channel, lets the owner pick.
      m.t.services.newerAutomations = gateFor(CHANNEL_ACCESS_SCHEMA);
      expect(
        await owner.request('channels.update', {
          params: at,
          body: { visibility: 'picked', memberIds: [pia.principalId] },
        }),
      ).toMatchObject({ t: 'result', output: { channel: { visibility: 'picked' } } });
    } finally {
      m.t.services.newerAutomations = opened;
    }
  });
});
