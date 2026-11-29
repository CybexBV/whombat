/**
 * Members of a shared Whombat (Whombat members-channels.md MC-01…MC-04, MC-30, MC-31, MC-33): the owner's invitations,
 * joining by one, and what a member's session may do, follow and open.
 */
import { randomBytes } from 'node:crypto';
import { MEMBERS_MAX, newId, topics } from '@whombat/core';
import { parseLocalLink } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  accounts,
  applianceEndpoints,
  applianceEvents,
  attachments,
  conversations,
  memberInvites,
  messages,
  principals,
} from '../db/schema/index';
import { readableAttachment } from '../files/access';
import { TEST_WAYS, TestSessionClient, testIdentity } from '../managed/testing';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import { membersFor } from './service';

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

  it('runs only the member ops, and only on channels', async () => {
    for (const op of ['members.list', 'conversations.bootstrap', 'appliance.status', 'notifications.list'])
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
      m.t.services.bus.publish({ topic, event: event as never, eventId: null, at, outboxId: null });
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
    const exported = await noor.c.open({
      kind: 'export',
      op: 'messages.list',
      input: { params: { burrow: 'burrow-hq', conversationId: channelId }, query: {} },
    } as never);
    expect(exported.answer).toMatchObject({ t: 'error', details: { code: 'not_allowed' } });
  });

  it('an access the owner changes holds from the next request', async () => {
    expect(
      await owner.request('members.setAccess', { principalId: noor.principalId, access: 'work' }),
    ).toMatchObject({ t: 'result', output: { member: { principalId: noor.principalId, access: 'work' } } });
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
    // The old key is refused at once: it can't come back, not even to open another invitation.
    const again = new TestSessionClient(m.runtime, noor.identity);
    expect(await again.hello()).toMatchObject({ t: 'error', code: 'revoked' });
  });
});
