/**
 * Members of a shared Whombat (docs/decisions/members-channels.md): the owner's invitations, joining by one, and what a
 * member's session may do, follow and open; what an owner's app from before channels is never sent.
 */
import { randomBytes } from 'node:crypto';
import { MEMBERS_MAX, newId, topics } from '@whombat/core';
import { parseLocalLink } from '@whombat/protocol/session';
import { and, desc, eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { MEMBERS_SCHEMA, NewerAutomationsGate } from '../automations/release-gate';
import {
  accounts,
  applianceEndpoints,
  applianceEvents,
  approvals,
  attachments,
  conversations,
  dispatches,
  events,
  memberInvites,
  messages,
  principals,
} from '../db/schema/index';
import { mentionTargets } from '../domain/messages';
import { readableAttachment } from '../files/access';
import { TEST_WAYS, TestSessionClient, testIdentity } from '../managed/testing';
import { presenceFor } from '../realtime/presence-tracker';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { MEMBERS_LATER, membersFor } from './service';

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;
let owner: TestSessionClient;
let channelId: string;
let archivedId: string;

type Ok = { t: 'result'; output: Record<string, unknown> };
type Err = { t: 'error'; code: string; details?: { code?: string } };

async function lastEvent(type: string) {
  const [row] = await m.t.services.db
    .select()
    .from(applianceEvents)
    .where(eq(applianceEvents.type, type))
    .orderBy(desc(applianceEvents.seq))
    .limit(1);
  return row;
}

async function channel(slug: string, archived = false): Promise<string> {
  const id = newId('conversation');
  await m.t.services.db.insert(conversations).values({
    id,
    burrowId: TEST_BURROW_ID,
    kind: 'channel',
    slug,
    title: slug,
    ...(archived ? { chatArchivedAt: new Date() } : {}),
  });
  return id;
}

async function post(conversationId: string, authorId: string, text: string): Promise<string> {
  const id = newId('message');
  await m.t.services.db
    .insert(messages)
    .values({ id, burrowId: TEST_BURROW_ID, conversationId, authorId, text, createdAt: new Date() });
  return id;
}

/** An invitation from the owner: its link's secret. */
async function invite(name = 'Noor', access = 'ask'): Promise<string> {
  const out = (await owner.request('members.invite', { name, access })) as unknown as Ok;
  expect(out).toMatchObject({ t: 'result' });
  return (out.output as { secret: string }).secret;
}

/** Someone opening an invitation on a new device: their client after joining, and the answer. */
async function join(secret: string, name = 'Noor') {
  const identity = testIdentity();
  const c = await m.client(identity);
  const answer = await c.request('enroll.invite.accept', {
    secret,
    name,
    endpoint: { label: `${name}’s phone`, platform: 'web' },
  });
  return { identity, c, answer: answer as unknown as Ok | Err };
}

beforeAll(async () => {
  mara = await m.enroll(IDS.mara);
  m.runtime.trust.ways = () => TEST_WAYS;
  owner = await m.client(mara);
  channelId = await channel('team');
  archivedId = await channel('old-team', true);
});

describe('invitations', () => {
  let noorPrincipal: string;

  it('the owner invites; the invited person sees who invites them, joins as a new member, once', async () => {
    owner.send({ t: 'subscribe', sub: 'people', topics: [topics.burrow(TEST_BURROW_ID)] });
    await owner.waitFor((x) => x.t === 'subscribed');
    const made = (await owner.request('members.invite', { name: 'Noor', access: 'ask' })) as unknown as Ok;
    const out = made.output as { secret: string; link: string; invite: { id: string; access: string } };
    expect(parseLocalLink(out.link)).toMatchObject({ kind: 'invite', secret: out.secret });
    expect(new URL(out.link).pathname).toBe('/join');
    expect(Buffer.from(out.secret, 'base64url').length).toBeGreaterThanOrEqual(16);
    // Only the hash is kept, and the signed event names ids and the access, never the secret or the name.
    const [row] = await m.t.services.db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.id, out.invite.id));
    expect(row?.secretHash).not.toContain(out.secret);
    const created = await lastEvent('invite.created');
    expect(created?.payload).toMatchObject({ inviteId: out.invite.id, access: 'ask' });
    expect(JSON.stringify(created?.payload)).not.toMatch(/Noor|secret/);

    const identity = testIdentity();
    const c = await m.client(identity);
    expect(await c.request('enroll.invite.check', { secret: out.secret })).toMatchObject({
      t: 'result',
      output: { ownerName: 'Mara Okafor', name: 'Noor', whombatName: expect.any(String) },
    });
    const joined = (await c.request('enroll.invite.accept', {
      secret: out.secret,
      name: 'Noor B.',
      endpoint: { label: 'Noor’s phone', platform: 'web' },
    })) as unknown as Ok;
    expect(joined).toMatchObject({ t: 'result' });
    const accountId = joined.output.accountId as string;
    expect(accountId).not.toBe(mara.accountId);
    const [account] = await m.t.services.db.select().from(accounts).where(eq(accounts.id, accountId));
    expect(account?.email).toBe(`${accountId}@member.whombat.invalid`);
    const [person] = await m.t.services.db
      .select()
      .from(principals)
      .where(eq(principals.accountId, accountId));
    expect(person).toMatchObject({
      kind: 'person',
      burrowId: TEST_BURROW_ID,
      name: 'Noor B.',
      memberAccess: 'ask',
      invitedById: IDS.mara,
      memberRemovedAt: null,
    });
    expect(person?.publicKey).toMatch(/^[0-9a-f]{64}$/);
    noorPrincipal = person?.id as string;
    const [ep] = await m.t.services.db
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.peerId, identity.peerId));
    expect(ep).toMatchObject({ accountId, enrolledVia: 'invite' });
    expect((await lastEvent('member.joined'))?.payload).toMatchObject({
      principalId: noorPrincipal,
      accountId,
    });
    // The owner's app learns the new person.
    await owner.waitFor(
      (x) =>
        x.t === 'event' &&
        (x as unknown as { event: { type: string; principal?: { id: string } } }).event.principal?.id ===
          noorPrincipal,
    );

    // Used up: someone else is refused; the same device asking again (its answer was lost) is let in as it was.
    expect((await join(out.secret, 'Someone')).answer).toMatchObject({
      t: 'error',
      details: { code: 'invite_used' },
    });
    const back = await m.client(identity);
    expect(
      await back.request('enroll.invite.accept', {
        secret: out.secret,
        name: 'Noor B.',
        endpoint: { label: 'Noor’s phone', platform: 'web' },
      }),
    ).toMatchObject({ t: 'result', output: { accountId, endpoint: { endpointId: ep?.id } } });

    const list = (await owner.request('members.list', {})) as unknown as Ok;
    expect(list.output).toMatchObject({
      max: MEMBERS_MAX,
      members: [{ principalId: noorPrincipal, access: 'ask', devices: 1 }],
      invites: [],
    });
  });

  it('refuses a wrong, withdrawn or expired invitation and a box without an address', async () => {
    const stranger = await m.client();
    expect(
      await stranger.request('enroll.invite.check', { secret: randomBytes(24).toString('base64url') }),
    ).toMatchObject({ t: 'error', details: { code: 'invite_invalid' } });

    const withdrawn = await invite('Pim');
    const [row] = await m.t.services.db
      .select()
      .from(memberInvites)
      .where(and(eq(memberInvites.name, 'Pim')));
    expect(await owner.request('members.withdrawInvite', { inviteId: row?.id })).toMatchObject({
      t: 'result',
    });
    expect((await lastEvent('invite.revoked'))?.payload).toEqual({ inviteId: row?.id });
    expect((await join(withdrawn, 'Pim')).answer).toMatchObject({ details: { code: 'invite_used' } });

    const expired = await invite('Sam');
    await m.t.services.db
      .update(memberInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(memberInvites.name, 'Sam'));
    expect((await join(expired, 'Sam')).answer).toMatchObject({ details: { code: 'invite_expired' } });

    m.runtime.trust.ways = () => [];
    try {
      expect(await owner.request('members.invite', { name: 'Kai', access: 'ask' })).toMatchObject({
        t: 'error',
        details: { code: 'link_unavailable' },
      });
    } finally {
      m.runtime.trust.ways = () => TEST_WAYS;
    }
  });

  it('counts members and open invitations toward the most there may be', async () => {
    const now = new Date();
    const before = (await owner.request('members.list', {})) as unknown as Ok;
    const taken = (before.output.members as unknown[]).length + (before.output.invites as unknown[]).length;
    await m.t.services.db.insert(memberInvites).values(
      Array.from({ length: MEMBERS_MAX - taken }, (_, i) => ({
        id: newId('invite'),
        burrowId: TEST_BURROW_ID,
        name: `Filler ${i}`,
        access: 'talk' as const,
        secretHash: randomBytes(32).toString('hex'),
        createdById: IDS.mara,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 86_400_000),
      })),
    );
    expect(await owner.request('members.invite', { name: 'One too many', access: 'ask' })).toMatchObject({
      t: 'error',
      details: { code: 'members_full' },
    });
    await m.t.services.db.delete(memberInvites).where(eq(memberInvites.access, 'talk'));
  });

  it('a device that keeps trying wrong secrets waits', async () => {
    const c = await m.client();
    let last: unknown;
    for (let i = 0; i < 11; i++)
      last = await c.request('enroll.invite.check', { secret: randomBytes(24).toString('base64url') });
    expect(last).toMatchObject({ t: 'error', code: 'rate_limited' });
  });
});

describe('a member’s session', () => {
  let noor: { c: TestSessionClient; identity: ReturnType<typeof testIdentity>; principalId: string };

  beforeAll(async () => {
    const j = await join(await invite('Ada'), 'Ada');
    const accountId = (j.answer as Ok).output.accountId as string;
    const [p] = await m.t.services.db.select().from(principals).where(eq(principals.accountId, accountId));
    noor = { c: j.c, identity: j.identity, principalId: p?.id as string };
  });

  it('knows who is the owner and who is a member', async () => {
    expect(await noor.c.request('me.get', {})).toMatchObject({
      output: { memberships: [{ principalId: noor.principalId, role: 'member', access: 'ask' }] },
    });
    expect(await owner.request('me.get', {})).toMatchObject({
      output: { memberships: [{ principalId: IDS.mara, role: 'owner' }] },
    });
  });

  it('says what it has on screen, and chooses what it hears about a channel it sees', async () => {
    const presence = presenceFor(m.t.services);
    expect(
      await noor.c.request('viewing.set', { conversationId: channelId, threadRootId: null }),
    ).toMatchObject({
      t: 'result',
      output: { ok: true },
    });
    expect(presence.isViewing(noor.principalId, channelId, null)).toBe(true);
    await noor.c.request('viewing.set', { conversationId: null, threadRootId: null });
    expect(presence.isViewing(noor.principalId, channelId, null)).toBe(false);
    const setNotify = (conversationId: string) =>
      noor.c.request('channels.setNotify', {
        params: { burrow: 'burrow-hq', conversationId },
        body: { notify: 'none' },
      });
    expect(await setNotify(channelId)).toMatchObject({
      t: 'result',
      output: { channel: { id: channelId, notify: 'none' } },
    });
    expect(await setNotify(IDS.general)).toMatchObject({ t: 'error', code: 'not_found' });
    await noor.c.request('channels.setNotify', {
      params: { burrow: 'burrow-hq', conversationId: channelId },
      body: { notify: null },
    });
  });

  it('runs only the member ops, and only on channels', async () => {
    // No owner ops, and of enrolling only asking again to join is left: no codes, pairings or invitation checks.
    for (const op of [
      'members.list',
      'conversations.bootstrap',
      'conversations.setNotify',
      'appliance.status',
      'notifications.list',
      'enroll.invite.check',
      'enroll.pair.request',
      'enroll.screen.request',
      'enroll.link.accept',
    ])
      expect(await noor.c.request(op, {}), op).toMatchObject({ t: 'error', code: 'unknown_op' });
    // The owner's own room isn't there for a member; an archived channel neither.
    const list = (conversationId: string) =>
      noor.c.request('messages.list', { params: { burrow: 'burrow-hq', conversationId }, query: {} });
    expect(await list(IDS.dmDusty)).toMatchObject({ t: 'error', code: 'not_found' });
    expect(await list(IDS.general)).toMatchObject({ t: 'error', code: 'not_found' });
    expect(await list(archivedId)).toMatchObject({ t: 'error', code: 'not_found' });
    expect(
      await noor.c.request('messages.get', {
        params: { burrow: 'burrow-hq', messageId: 'msg_dm-mara-1402' },
      }),
    ).toMatchObject({ t: 'error', code: 'not_found' });
    // Someone else's message can't be changed.
    const maras = await post(channelId, IDS.mara, 'Welcome, everyone');
    expect(
      await noor.c.request('messages.edit', {
        params: { burrow: 'burrow-hq', messageId: maras },
        body: { text: 'changed' },
      }),
    ).toMatchObject({ t: 'error', code: 'forbidden' });
    // Uploads only for a channel.
    expect(
      await noor.c.request('uploads.create', {
        params: { burrow: 'burrow-hq' },
        body: { conversationId: IDS.dmDusty, name: 'a.txt', contentType: 'text/plain', size: 3 },
      }),
    ).toMatchObject({ t: 'error', code: 'not_found' });
    // The owner-only ops refuse a member even when called past the allowlist.
    await expect(
      membersFor(m.t.services, m.runtime.trust).list(noor.c.connection.principal as never),
    ).rejects.toMatchObject({
      code: 'not_allowed',
    });
  });

  it('follows only its own topic and live channels, and gets only what is about channels', async () => {
    noor.c.send({
      t: 'subscribe',
      sub: 'all',
      topics: [
        topics.me(noor.principalId),
        topics.conversation(channelId),
        topics.conversation(IDS.dmDusty),
        topics.conversation(archivedId),
        topics.burrow(TEST_BURROW_ID),
        topics.me(IDS.mara),
      ],
    });
    const subscribed = (await noor.c.waitFor((x) => x.t === 'subscribed')) as unknown as {
      denied: { topic: string }[];
    };
    expect(subscribed.denied.map((d) => d.topic).sort()).toEqual(
      [
        topics.conversation(IDS.dmDusty),
        topics.conversation(archivedId),
        topics.burrow(TEST_BURROW_ID),
        topics.me(IDS.mara),
      ].sort(),
    );
    const at = new Date().toISOString();
    const publish = (topic: string, event: unknown) =>
      m.t.services.bus.publish({ topic, event: event as never, eventId: null, at });
    const me = topics.me(noor.principalId);
    publish(me, { type: 'conversation.unread', conversationId: IDS.dmDusty, unread: 1, mentions: 0 });
    publish(me, { type: 'vault.updated', entryId: null });
    publish(me, { type: 'conversation.unread', conversationId: channelId, unread: 2, mentions: 1 });
    publish(topics.conversation(channelId), {
      type: 'message.deleted',
      conversationId: channelId,
      messageId: 'msg_gone-1',
    });
    await m.runtime.events.flushed();
    await noor.c.waitFor(
      (x) =>
        x.t === 'event' && (x as unknown as { event: { type: string } }).event.type === 'message.deleted',
    );
    // Archived since: nothing of it reaches the member any more.
    await m.t.services.db
      .update(conversations)
      .set({ chatArchivedAt: new Date() })
      .where(eq(conversations.id, channelId));
    publish(topics.conversation(channelId), {
      type: 'message.deleted',
      conversationId: channelId,
      messageId: 'msg_gone-2',
    });
    await m.runtime.events.flushed();
    await m.t.services.db
      .update(conversations)
      .set({ chatArchivedAt: null })
      .where(eq(conversations.id, channelId));
    const got = noor.c.received
      .filter((x) => x.t === 'event')
      .map((x) => (x as unknown as { event: Record<string, unknown> }).event);
    expect(got).toEqual([
      { type: 'conversation.unread', conversationId: channelId, unread: 2, mentions: 1 },
      { type: 'message.deleted', conversationId: channelId, messageId: 'msg_gone-1' },
    ]);
    noor.c.send({ t: 'unsubscribe', sub: 'all' });
  });

  it('opens only channels’ files, its own uploads for a channel and faces', async () => {
    const db = m.t.services.db;
    const file = async (values: Partial<typeof attachments.$inferInsert>) => {
      const id = newId('attachment');
      await db.insert(attachments).values({
        id,
        burrowId: TEST_BURROW_ID,
        name: 'f.txt',
        contentType: 'text/plain',
        size: 1,
        state: 'ready',
        url: '',
        uploadedById: IDS.mara,
        ...values,
      });
      return id;
    };
    const inChannel = await file({
      conversationId: channelId,
      messageId: await post(channelId, IDS.mara, 'file'),
    });
    const inDm = await file({ conversationId: IDS.dmDusty, messageId: 'msg_dm-mara-1402' });
    const ownUnsent = await file({ conversationId: channelId, uploadedById: noor.principalId });
    const othersUnsent = await file({ conversationId: channelId });
    const readable = async (id: string) =>
      (await readableAttachment(db, TEST_BURROW_ID, noor.principalId, id)) !== null;
    expect(await readable(inChannel)).toBe(true);
    expect(await readable(ownUnsent)).toBe(true);
    expect(await readable(inDm)).toBe(false);
    expect(await readable(othersUnsent)).toBe(false);
    // The owner reads them as before.
    expect(await readableAttachment(db, TEST_BURROW_ID, IDS.mara, inDm)).not.toBeNull();

    const refused = await noor.c.open({
      kind: 'download',
      resource: { type: 'attachment', burrow: 'burrow-hq', attachmentId: inDm, variant: 'original' },
    });
    expect(refused.answer).toMatchObject({
      t: 'error',
      code: 'stream_refused',
      details: { code: 'not_found' },
    });
    // A read too long for one message comes through an export stream, with the same channel checks.
    const exported = await noor.c.open({
      kind: 'export',
      op: 'messages.list',
      input: { params: { burrow: 'burrow-hq', conversationId: channelId }, query: {} },
    } as never);
    expect(exported.answer).toMatchObject({ t: 'opened', meta: { kind: 'export' } });
    const read = JSON.parse(new TextDecoder().decode((await noor.c.readStream(exported.stream)).bytes));
    expect(read.messages.length).toBeGreaterThan(0);
    const owners = await noor.c.open({
      kind: 'export',
      op: 'messages.list',
      input: { params: { burrow: 'burrow-hq', conversationId: IDS.dmDusty }, query: {} },
    } as never);
    expect(owners.answer).toMatchObject({
      t: 'error',
      code: 'stream_refused',
      details: { code: 'not_found' },
    });
    const ownerOnly = await noor.c.open({
      kind: 'export',
      op: 'audit.export',
      input: { params: { burrow: 'burrow-hq' } },
    } as never);
    expect(ownerOnly.answer).toMatchObject({ t: 'error', code: 'stream_refused' });
  });

  it('an access the owner changes holds from the next request', async () => {
    const frames: { topic: string; type: string }[] = [];
    const off = m.t.services.bus.onFrame((f) => frames.push({ topic: f.topic, type: f.event.type }));
    expect(
      await owner.request('members.setAccess', { principalId: noor.principalId, access: 'work' }),
    ).toMatchObject({ t: 'result', output: { member: { principalId: noor.principalId, access: 'work' } } });
    off();
    // The member's own devices hear it, so their app reads who they are again.
    expect(frames).toContainEqual({ topic: topics.me(noor.principalId), type: 'person.updated' });
    expect((await lastEvent('member.access_set'))?.payload).toEqual({
      principalId: noor.principalId,
      access: 'work',
    });
    expect(await noor.c.request('me.get', {})).toMatchObject({
      output: { memberships: [{ role: 'member', access: 'work' }] },
    });
    expect(noor.c.connection.principal?.member?.access).toBe('work');
  });

  it('an app from before members is told to update', async () => {
    const older = new TestSessionClient(m.runtime, noor.identity);
    expect(await older.hello({}, 23)).toMatchObject({
      t: 'error',
      code: 'unsupported_version',
      details: { code: 'client_below_security_floor' },
    });
  });

  it('removing a member signs every device of theirs out at once; their key stays refused', async () => {
    const second = await m.client(noor.identity);
    expect(await owner.request('members.remove', { principalId: IDS.mara })).toMatchObject({
      t: 'error',
      details: { code: 'owner_only' },
    });
    const removed = await owner.request('members.remove', { principalId: noor.principalId });
    expect(removed).toMatchObject({ t: 'result', output: { removed: true, devices: 1 } });
    expect(await second.closed).toBe('endpoint_revoked');
    const [p] = await m.t.services.db.select().from(principals).where(eq(principals.id, noor.principalId));
    expect(p?.memberRemovedAt).not.toBeNull();
    expect((await lastEvent('member.removed'))?.payload).toMatchObject({
      principalId: noor.principalId,
      devices: 1,
    });
    const list = (await owner.request('members.list', {})) as unknown as Ok;
    expect((list.output.members as { principalId: string }[]).map((x) => x.principalId)).not.toContain(
      noor.principalId,
    );
    // Their name stays for their messages, marked removed so nobody lists or mentions them.
    const people = (await owner.request('channels.people', {
      params: { burrow: 'burrow-hq' },
      query: {},
    })) as unknown as Ok;
    const listed = (people.output.people as { id: string; removed?: boolean }[]).filter(
      (x) => x.id === noor.principalId || x.id === IDS.mara,
    );
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: noor.principalId, removed: true }),
        expect.not.objectContaining({ removed: true }),
      ]),
    );
    const targets = await mentionTargets({ tx: m.t.services.db } as never, TEST_BURROW_ID);
    expect(targets.map((t) => t.id)).toContain(IDS.mara);
    expect(targets.map((t) => t.id)).not.toContain(noor.principalId);
    // The old key is refused at once: it can't come back, not even to open another invitation.
    const again = new TestSessionClient(m.runtime, noor.identity);
    expect(await again.hello()).toMatchObject({ t: 'error', code: 'revoked' });
  });
});

describe('removing a member', () => {
  /** A turn asked by `askedById` and a request of it still waiting for the owner's yes: the request's id. */
  async function waitingRequest(askedById: string | null, number: number): Promise<string> {
    const dispatchId = newId('dispatch');
    await m.t.services.db.insert(dispatches).values({
      id: dispatchId,
      burrowId: TEST_BURROW_ID,
      agentId: IDS.dusty,
      trigger: 'mention',
      conversationId: channelId,
      state: 'running',
      attempts: 1,
      createdAt: new Date(),
      askedById,
      capped: askedById !== null,
    });
    const [seed] = await m.t.services.db.select().from(approvals).where(eq(approvals.id, 'apr_staging-482'));
    if (!seed) throw new Error('seed');
    const id = newId('approval');
    await m.t.services.db.insert(approvals).values({
      ...seed,
      id,
      number,
      state: 'pending',
      decidedById: null,
      decidedAt: null,
      conversationId: channelId,
      createdByDispatchId: dispatchId,
    });
    return id;
  }

  it('withdraws the requests their turns left waiting, and only those', async () => {
    const joined = await join(await invite('Kim'), 'Kim');
    const accountId = (joined.answer as Ok).output.accountId as string;
    const [row] = await m.t.services.db.select().from(principals).where(eq(principals.accountId, accountId));
    const kim = row?.id as string;
    const theirs = await waitingRequest(kim, 9101);
    const owners = await waitingRequest(null, 9102);
    expect(await owner.request('members.remove', { principalId: kim })).toMatchObject({ t: 'result' });
    const state = async (id: string) =>
      (await m.t.services.db.select().from(approvals).where(eq(approvals.id, id)))[0]?.state;
    expect(await state(theirs)).toBe('declined');
    expect(await state(owners)).toBe('pending');
    const [said] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.approvalId, theirs), eq(events.type, 'approval.declined')));
    expect(said?.payload).toMatchObject({ withdrawn: true });
    // A yes now finds nothing to approve.
    const decided = (await owner.request('approvals.decide', {
      params: { burrow: 'burrow-hq', number: 9101 },
      body: { decision: 'approve' },
    })) as unknown as Ok | Err;
    expect(decided).toMatchObject({ t: 'error', code: 'conflict' });
  });
});

describe('the people of the channels', () => {
  it('read again on everyone’s devices when someone joins or is removed', async () => {
    const frames: { topic: string; type: string }[] = [];
    const off = m.t.services.bus.onFrame((f) => frames.push({ topic: f.topic, type: f.event.type }));
    const told = () => frames.filter((f) => f.type === 'channels.changed').map((f) => f.topic);
    try {
      const ivy = await join(await invite('Ivy'), 'Ivy');
      const accountId = (ivy.answer as Ok).output.accountId as string;
      const [row] = await m.t.services.db
        .select()
        .from(principals)
        .where(eq(principals.accountId, accountId));
      const ivyId = row?.id as string;
      expect(told()).toEqual(expect.arrayContaining([topics.me(IDS.mara), topics.me(ivyId)]));
      frames.length = 0;
      expect(await owner.request('members.remove', { principalId: ivyId })).toMatchObject({ t: 'result' });
      expect(told()).toContain(topics.me(IDS.mara));
      expect(told()).not.toContain(topics.me(ivyId));
    } finally {
      off();
    }
  });
});

describe('what a member may and may not ask for besides channels', () => {
  let bo: { c: TestSessionClient; principalId: string };

  beforeAll(async () => {
    const j = await join(await invite('Bo'), 'Bo');
    const accountId = (j.answer as Ok).output.accountId as string;
    const [p] = await m.t.services.db.select().from(principals).where(eq(principals.accountId, accountId));
    bo = { c: j.c, principalId: p?.id as string };
  });

  it('keeps every device to the enrollment budget, enrolled or not', async () => {
    const device = await m.client(await m.enroll(IDS.mara));
    let last: unknown;
    for (let i = 0; i < 21; i++) last = await device.request('enroll.pair.status', {});
    expect(last).toMatchObject({ t: 'error', code: 'rate_limited' });
  });

  it('changes their own name without a Chat or a welcome of their own, and hears it on their own topic', async () => {
    bo.c.send({ t: 'subscribe', sub: 'mine', topics: [topics.me(bo.principalId)] });
    await bo.c.waitFor((x) => x.t === 'subscribed');
    const told: string[] = [];
    const off = m.t.services.bus.onFrame((f) => {
      if (f.event.type === 'channels.changed') told.push(f.topic);
    });
    expect(await bo.c.request('me.updateProfile', { body: { name: 'Bo Visser' } })).toMatchObject({
      t: 'result',
    });
    off();
    // Everyone else reads the people of the channels again, with the new name in them.
    expect(told).toContain(topics.me(IDS.mara));
    await bo.c.waitFor(
      (x) =>
        x.t === 'event' &&
        (x as unknown as { event: { type: string; person?: { id: string; name: string } } }).event.person
          ?.name === 'Bo Visser',
    );
    await m.t.services.background.settle();
    const rooms = await m.t.services.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.dmPersonId, bo.principalId));
    expect(rooms).toEqual([]);
    const said = await m.t.services.db
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(eq(conversations.dmPersonId, bo.principalId));
    expect(said).toEqual([]);
    bo.c.send({ t: 'unsubscribe', sub: 'mine' });
  });

  it('takes neither the owner’s nor the assistant’s name, on joining or later', async () => {
    const secret = await invite('Sam');
    for (const name of [' mara okafor ', 'DUSTY'])
      expect((await join(secret, name)).answer, name).toMatchObject({
        t: 'error',
        details: { code: 'name_taken' },
      });
    expect(await bo.c.request('me.updateProfile', { body: { name: 'Mara Okafor' } })).toMatchObject({
      t: 'error',
      details: { code: 'name_taken' },
    });
    const [account] = await m.t.services.db
      .select({ name: accounts.name })
      .from(accounts)
      .innerJoin(principals, eq(principals.accountId, accounts.id))
      .where(eq(principals.id, bo.principalId));
    expect(account?.name).not.toBe('Mara Okafor');
    expect((await join(secret, 'Sam')).answer).toMatchObject({ t: 'result' });
  });

  it('judges an invitation under the members’ lock: one that ran out while it waited is refused', async () => {
    const secret = await invite('Lou');
    const db = m.t.services.db;
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let locked = () => {};
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/members'))`);
      locked();
      await held;
    });
    await isLocked;
    const joining = join(secret, 'Lou');
    // The join waits for the lock (this database's advisory locks only: the server may hold others').
    await expect
      .poll(
        async () => {
          const rows = await db.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`,
          );
          return rows[0]?.n ?? 0;
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    await db
      .update(memberInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(memberInvites.name, 'Lou'));
    release();
    await holder;
    expect((await joining).answer).toMatchObject({ t: 'error', details: { code: 'invite_expired' } });
  });
});

describe('while the release the box would go back to doesn’t know members', () => {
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

  it('nobody is invited and nobody joins, so going back never lets a member in as the owner', async () => {
    const secret = await invite('Cas');
    const opened = m.t.services.newerAutomations;
    m.t.services.newerAutomations = gateFor('0049_update_notes');
    try {
      const refused = (await owner.request('members.invite', {
        name: 'Dee',
        access: 'ask',
      })) as unknown as Err;
      expect(refused).toMatchObject({ t: 'error', details: { code: 'members_later' } });
      expect((refused as unknown as { message: string }).message).toBe(MEMBERS_LATER);
      const joined = await join(secret, 'Cas');
      expect(joined.answer).toMatchObject({ t: 'error', details: { code: 'members_later' } });
      const [row] = await m.t.services.db.select().from(memberInvites).where(eq(memberInvites.name, 'Cas'));
      expect(row?.usedAt).toBeNull();
      // The next release, whose way back knows members, lets them in.
      m.t.services.newerAutomations = gateFor(MEMBERS_SCHEMA);
      expect((await join(secret, 'Cas')).answer).toMatchObject({ t: 'result' });
    } finally {
      m.t.services.newerAutomations = opened;
    }
  });
});

describe('an owner’s app from before channels', () => {
  let older: TestSessionClient;
  let root: string;

  beforeAll(async () => {
    older = await m.client(await m.enroll(IDS.mara), { minor: 23 });
    root = await post(channelId, IDS.mara, 'For everyone');
  });

  it('reads no channel, no message in one and no thread of one', async () => {
    const params = { burrow: 'burrow-hq', conversationId: channelId };
    expect(await older.request('messages.list', { params, query: {} })).toMatchObject({
      t: 'error',
      code: 'not_found',
    });
    expect(
      await older.request('messages.get', { params: { burrow: 'burrow-hq', messageId: root } }),
    ).toMatchObject({ t: 'error', code: 'not_found' });
    expect(
      await older.request('messages.thread', { params: { burrow: 'burrow-hq', messageId: root }, query: {} }),
    ).toMatchObject({ t: 'error', code: 'not_found' });
    expect(await older.request('conversations.get', { params })).toMatchObject({
      t: 'error',
      code: 'not_found',
    });
    // Today's app reads them, and the older one its own rooms as before.
    expect(
      await owner.request('messages.thread', { params: { burrow: 'burrow-hq', messageId: root }, query: {} }),
    ).toMatchObject({ t: 'result' });
    expect(
      await older.request('messages.list', {
        params: { burrow: 'burrow-hq', conversationId: IDS.dmDusty },
        query: {},
      }),
    ).toMatchObject({ t: 'result' });
  });

  it('is sent nothing about a channel live', async () => {
    older.send({
      t: 'subscribe',
      sub: 'old',
      topics: [topics.me(IDS.mara), topics.conversation(channelId)],
    });
    await older.waitFor((x) => x.t === 'subscribed');
    const at = new Date().toISOString();
    const publish = (topic: string, event: unknown) =>
      m.t.services.bus.publish({ topic, event: event as never, eventId: null, at });
    publish(topics.me(IDS.mara), {
      type: 'conversation.unread',
      conversationId: channelId,
      unread: 1,
      mentions: 0,
    });
    publish(topics.me(IDS.mara), { type: 'channels.changed', conversationId: channelId });
    publish(topics.conversation(channelId), {
      type: 'message.deleted',
      conversationId: channelId,
      messageId: 'msg_gone-3',
    });
    publish(topics.me(IDS.mara), {
      type: 'conversation.unread',
      conversationId: IDS.dmDusty,
      unread: 3,
      mentions: 0,
    });
    await m.runtime.events.flushed();
    await older.waitFor(
      (x) =>
        x.t === 'event' &&
        (x as unknown as { event: { conversationId?: string } }).event.conversationId === IDS.dmDusty,
    );
    const got = older.received
      .filter((x) => x.t === 'event')
      .map((x) => (x as unknown as { event: { conversationId?: string } }).event.conversationId);
    expect(got).not.toContain(channelId);
    older.send({ t: 'unsubscribe', sub: 'old' });
  });

  it('a device that joins by an invitation on an app from before members is told to update and closed', async () => {
    const secret = await invite('Fay');
    const c = await m.client(testIdentity(), { minor: 23 });
    expect(
      await c.request('enroll.invite.accept', {
        secret,
        name: 'Fay',
        endpoint: { label: 'Fay’s phone', platform: 'web' },
      }),
    ).toMatchObject({ t: 'result' });
    c.send({ t: 'request', id: c.newId(), op: 'health.get', input: {}, deadlineMs: 30_000 });
    expect(await c.closed).toBe('protocol_error');
    expect(c.received).toContainEqual(
      expect.objectContaining({
        t: 'error',
        code: 'unsupported_version',
        details: expect.objectContaining({ code: 'client_below_security_floor' }),
      }),
    );
  });

  it('removing a member withdraws their open invitations and rejects invitations from removed creators', async () => {
    const adminInvite = (await owner.request('members.invite', {
      name: 'Remi',
      access: 'ask',
      role: 'admin',
    })) as unknown as Ok;
    expect(adminInvite, JSON.stringify(adminInvite)).toMatchObject({ t: 'result' });
    const adminClient = await m.client(testIdentity());
    const joined = (await adminClient.request('enroll.invite.accept', {
      secret: adminInvite.output.secret as string,
      name: 'Remi',
      endpoint: { label: 'Remi’s laptop', platform: 'web' },
    })) as unknown as Ok;
    expect(joined).toMatchObject({ t: 'result' });
    const [remi] = await m.t.services.db
      .select()
      .from(principals)
      .where(eq(principals.accountId, joined.output.accountId as string));
    expect(remi).toBeDefined();

    // Admin creates an open invitation, then owner removes the admin.
    const madeByAdmin = (await adminClient.request('members.invite', {
      name: 'Sander',
      access: 'talk',
    })) as unknown as Ok;
    expect(madeByAdmin).toMatchObject({ t: 'result' });
    const inviteId = (madeByAdmin.output.invite as { id: string }).id;
    const secret = madeByAdmin.output.secret as string;

    const removed = (await owner.request('members.remove', {
      principalId: remi?.id as string,
    })) as unknown as Ok;
    expect(removed).toMatchObject({ t: 'result', output: { removed: true } });

    const [inviteRow] = await m.t.services.db
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.id, inviteId));
    expect(inviteRow?.withdrawnAt).not.toBeNull();
    const revokedEvent = await lastEvent('invite.revoked');
    expect((revokedEvent?.payload as { inviteId?: string })?.inviteId).toBe(inviteId);

    const guest = await m.client(testIdentity());
    expect(await guest.request('enroll.invite.check', { secret })).toMatchObject({ t: 'error' });

    // Even if an invitation row were still open in the DB, check and accept reject a removed creator.
    await m.t.services.db
      .update(memberInvites)
      .set({ withdrawnAt: null })
      .where(eq(memberInvites.id, inviteId));
    expect(await guest.request('enroll.invite.check', { secret })).toMatchObject({
      t: 'error',
      details: expect.objectContaining({ code: 'invite_invalid' }),
    });
    expect(
      await guest.request('enroll.invite.accept', {
        secret,
        name: 'Sander',
        endpoint: { label: 'Sander’s phone', platform: 'web' },
      }),
    ).toMatchObject({
      t: 'error',
      details: expect.objectContaining({ code: 'invite_invalid' }),
    });
    guest.close();
  });
});
