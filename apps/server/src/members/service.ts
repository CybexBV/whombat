/**
 * Members of a shared Whombat (docs/decisions/members-channels.md): the owner's invitations, joining by one, and the
 * owner's Settings → People. Session-native ops (`members/ops.ts`); every change commits with a signed appliance event
 * that names ids and the access only.
 *
 * - An invitation is a one-time secret (192 bits; only its sha256 is kept) in a link on the box's own page
 *   (`LocalLinkKind` `invite`, as a device link is), good for `INVITE_TTL_DAYS` and used once. Members and open
 *   invitations together are at most `MEMBERS_MAX`.
 * - Joining (`enroll.invite.accept`) makes, in one commit, a new account with a made-up address
 *   (`memberAccountEmail`), the person in the burrow with its own signing keys and the invitation's access, after the
 *   others, and enrolls the joining device (`via: 'invite'`); the owner's app hears `principal.created`.
 * - Removing a member revokes every device of theirs and removes their passkeys in the same commit (their sessions
 *   close as for any revocation) and marks them removed; their messages keep their name. Last-device protection is for the owner and doesn't apply.
 *   A removed member's keys stay refused. Only the owner and admins invite.
 * - Admins (`principals.member_role`): the owner makes one (`setRole`). An admin lists the people, invites members at
 *   `talk` or `ask` (never `work`, never an admin), withdraws the invitations they made and sets which channels a member
 *   sees (`setChannels`); only the owner changes what someone may do with the assistant, makes admins and removes people.
 * - An invitation carries a role and the `picked` channels the person will see; joining adds them to those that still
 *   exist.
 * - Inviting and joining wait while the release the box would go back to after a failed update doesn't know members
 *   (`members/release-gate.ts` `membersReady`): that release takes every enrolled device for the owner's, so a member
 *   must never exist on a database it may run on again. The schema's floors stay where they are, so going back still
 *   works. Setting a member's channels and an invitation naming a channel for only some people wait likewise while that
 *   release doesn't know who sees which channel (`channelAccessReady`): it shows every channel to everyone.
 */
import { randomBytes } from 'node:crypto';
import { conversationLabel, initialsOf, newId, toneFor, topics } from '@whombat/core';
import {
  ADMIN_INVITE_ACCESS,
  CHANNEL_PICKS_MAX,
  INVITE_TTL_DAYS,
  MEMBERS_MAX,
  type Member,
  type MemberAccess,
  type MemberInvite,
  type MemberRole,
  memberAccountEmail,
} from '@whombat/core/domain';
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, max, ne, sql } from 'drizzle-orm';
import { approvalChanged } from '../agent-commands/waiters';
import { publishApproval, syncPlanSteps } from '../approvals/engine';
import { channelAudience } from '../channels/access';
import {
  CHANNEL_UPDATED_EVENT,
  publishChannelsChanged,
  publishPeopleChanged,
  refusePickedChannelsLater,
} from '../channels/commands';
import { applyContext, loadBurrowRow } from '../commit/pipeline';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import {
  accounts,
  applianceEndpoints,
  approvals,
  burrows,
  channelMembers,
  conversations,
  devices,
  dispatches,
  type EndpointPlatform,
  memberInvites,
  principals,
} from '../db/schema/index';
import { insertPerson, refuseTakenName } from '../domain/members';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { sha256 } from '../lib/secrets';
import { iso } from '../lib/time';
import { appendApplianceEvent } from '../managed/audit';
import { SessionOpError } from '../managed/session-error';
import {
  announceRevocation,
  type Identity,
  isMemberSession,
  type Revocation,
  requireEnrolled,
  revokeEndpointIn,
  SCREEN_ENROLLED_VIA,
  type SessionPrincipal,
} from '../managed/trust';
import { trustError } from '../managed/trust-base';
import type { TrustService } from '../managed/trust-service';
import { loadConversationRow } from '../read/conversations';
import { loadPrincipalRow, type PrincipalRow, toActor, toPerson, toPrincipal } from '../read/principals';
import { toApproval } from '../read/work';
import type { Services } from '../services';
import { inviteState } from './invites';
import { membersReady } from './release-gate';

type InviteRow = typeof memberInvites.$inferSelect;

/** Failed invitation tries a device may make in an hour before it waits. */
export const INVITE_FAILURES_PER_HOUR = 10;

/** Serializes counting members and invitations with adding one. */
const MEMBERS_LOCK = sql`select pg_advisory_xact_lock(hashtext('whombat/members'))`;
/** The trust service's lock for revoking devices (`endpointsRevoke` holds it too). */
const ENDPOINTS_LOCK = sql`select pg_advisory_xact_lock(hashtext('whombat/endpoints'))`;

/** What the owner and an invited person are told while members wait for the next update. */
export const MEMBERS_LATER = 'Inviting people comes with the next update of this Whombat.';

const membersLater = () => trustError('conflict', MEMBERS_LATER, 'members_later');

const ownerOnly = () =>
  new ApiError('not_allowed', 'Only the owner of this Whombat does this.', {
    details: { code: 'owner_only' },
  });

function toInvite(row: InviteRow): MemberInvite {
  const role = row.role === 'admin' ? 'admin' : 'member';
  return {
    id: row.id,
    name: row.name,
    access: row.access,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    role,
    channelIds: role === 'admin' ? [] : (row.channelIds ?? []).slice(0, CHANNEL_PICKS_MAX),
  };
}

/**
 * The channels named for an invitation or a member, all of this Whombat's (else `not_found`, as for one that doesn't
 * exist), with their visibility and archive: only `picked` ones need a row, the others are open to everyone anyway.
 */
async function namedChannels(tx: Tx | Services['db'], burrowId: string, ids: readonly string[]) {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return [];
  const rows = await tx
    .select({
      id: conversations.id,
      burrowId: conversations.burrowId,
      kind: conversations.kind,
      chatArchivedAt: conversations.chatArchivedAt,
      channelVisibility: conversations.channelVisibility,
      channelDeletedAt: conversations.channelDeletedAt,
    })
    .from(conversations)
    .where(inArray(conversations.id, wanted));
  const found = new Map(
    rows
      .filter((r) => r.burrowId === burrowId && r.kind === 'channel' && !r.channelDeletedAt)
      .map((r) => [r.id, r]),
  );
  if (wanted.some((id) => !found.has(id))) throw notFound('Channel');
  return wanted.flatMap((id) => {
    const row = found.get(id);
    return row ? [row] : [];
  });
}

/**
 * The requests still waiting for the owner's yes that came from turns a removed member asked: they wait no more, so a
 * yes later can't carry out something for someone who is gone. Each reads as declined by the owner, with a signed
 * `approval.declined` saying why; nobody is woken.
 */
async function withdrawMemberApprovals(ctx: ApplyContext, memberId: string): Promise<void> {
  const rows = await ctx.tx
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.burrowId, ctx.burrow.id),
        eq(approvals.state, 'pending'),
        inArray(
          approvals.createdByDispatchId,
          ctx.tx.select({ id: dispatches.id }).from(dispatches).where(eq(dispatches.askedById, memberId)),
        ),
      ),
    )
    .for('update');
  for (const row of rows) {
    const [fresh] = await ctx.tx
      .update(approvals)
      .set({ state: 'declined', decidedById: ctx.actor.id, decidedAt: ctx.now, updatedAt: ctx.now })
      .where(eq(approvals.id, row.id))
      .returning();
    const conversation = await loadConversationRow(ctx.tx, row.conversationId);
    const event = await ctx.emit({
      type: 'approval.declined',
      kind: 'Asks',
      text: `Withdrew request #${row.number}: the member who asked was removed`,
      where: conversation ? conversationLabel(conversation) : null,
      aboutId: row.requesterId,
      approvalId: row.id,
      ref: { type: 'approval', number: row.number },
      payload: { approvalId: row.id, decision: 'decline', withdrawn: true, note: null },
    });
    if (fresh) {
      const approval = toApproval(fresh);
      publishApproval(ctx, approval, event.id);
      await syncPlanSteps(ctx, approval);
    }
    // A command waiting for this answer hears the no at once.
    if (row.action.type === 'run_command') ctx.after(async () => approvalChanged(ctx.services, row.id));
  }
}

/** The owner's device and person: refused for a member, the assistant or anyone who isn't the burrow's owner. */
async function requireOwner(services: Services, viewer: SessionPrincipal) {
  if (isMemberSession(viewer)) throw ownerOnly();
  const { account, endpoint } = requireEnrolled(viewer);
  const [person] = await services.db
    .select()
    .from(principals)
    .where(and(eq(principals.accountId, account.id), eq(principals.kind, 'person')))
    .orderBy(asc(principals.createdAt))
    .limit(1);
  if (!person || person.memberAccess !== null) throw ownerOnly();
  if ((await thePerson(services.db, person.burrowId))?.id !== person.id) throw ownerOnly();
  return { account, endpoint, person };
}

/**
 * The owner's or an admin's device and person (`admin` true for an admin): refused for a plain member, the assistant or
 * anyone who isn't on the Whombat.
 */
async function requireManager(services: Services, viewer: SessionPrincipal) {
  if (!isMemberSession(viewer)) return { ...(await requireOwner(services, viewer)), admin: false };
  if (!viewer.member.admin) throw ownerOnly();
  const { account, endpoint } = requireEnrolled(viewer);
  const person = await loadPrincipalRow(services.db, viewer.member.principalId);
  // Read again, not taken from the session: the owner may have just made them a member again or removed them.
  if (
    !person ||
    person.accountId !== account.id ||
    !person.memberAccess ||
    person.memberRemovedAt ||
    person.memberRole !== 'admin'
  )
    throw ownerOnly();
  return { account, endpoint, person, admin: true };
}

export class MembersService {
  /** Failed invitation tries per device key (memory only: one server per box). */
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly services: Services,
    private readonly trust: TrustService,
  ) {}

  private now(): Date {
    return this.services.clock();
  }

  /* Settings → People --------------------------------------------------------------------------- */

  async list(viewer: SessionPrincipal) {
    const { person, admin } = await requireManager(this.services, viewer);
    const now = this.now();
    const db = this.services.db;
    const rows = await db
      .select()
      .from(principals)
      .where(
        and(
          eq(principals.burrowId, person.burrowId),
          eq(principals.kind, 'person'),
          isNotNull(principals.memberAccess),
          isNull(principals.memberRemovedAt),
        ),
      )
      .orderBy(asc(principals.position), asc(principals.createdAt));
    const accountIds = rows.flatMap((r) => (r.accountId ? [r.accountId] : []));
    const seen = accountIds.length
      ? await db
          .select({
            accountId: applianceEndpoints.accountId,
            n: count(),
            last: max(applianceEndpoints.lastSeenAt),
          })
          .from(applianceEndpoints)
          .where(
            and(
              inArray(applianceEndpoints.accountId, accountIds),
              isNull(applianceEndpoints.revokedAt),
              ne(applianceEndpoints.enrolledVia, SCREEN_ENROLLED_VIA),
            ),
          )
          .groupBy(applianceEndpoints.accountId)
      : [];
    const byAccount = new Map(seen.map((s) => [s.accountId, s]));
    const picks = await memberChannelIds(
      db,
      rows.map((r) => r.id),
    );
    const members: Member[] = rows.slice(0, MEMBERS_MAX).map((r) => {
      const s = r.accountId ? byAccount.get(r.accountId) : undefined;
      return toMember(r, Number(s?.n ?? 0), s?.last ?? null, picks.get(r.id) ?? []);
    });
    const invites = await db
      .select()
      .from(memberInvites)
      .where(
        and(
          eq(memberInvites.burrowId, person.burrowId),
          isNull(memberInvites.usedAt),
          isNull(memberInvites.withdrawnAt),
          gt(memberInvites.expiresAt, now),
          // An admin withdraws only the invitations they made, so the apps' Withdraw is offered on those alone.
          admin ? eq(memberInvites.createdById, person.id) : undefined,
        ),
      )
      .orderBy(asc(memberInvites.createdAt))
      .limit(MEMBERS_MAX);
    return { members, invites: invites.map(toInvite), max: MEMBERS_MAX };
  }

  /**
   * `members.invite {name, access, role?, channelIds?}`: a new invitation and its link; refused at `MEMBERS_MAX` or
   * without a way in. An admin invites only members, at `talk` or `ask` (`owner_only` otherwise). The channels must be
   * this Whombat's; an admin's invitation carries none (an admin sees every channel).
   */
  async invite(
    viewer: SessionPrincipal,
    input: { name: string; access: MemberAccess; role?: MemberRole; channelIds?: string[] },
  ) {
    const { account, endpoint, person, admin } = await requireManager(this.services, viewer);
    const role: MemberRole = input.role ?? 'member';
    if (admin && (role !== 'member' || !ADMIN_INVITE_ACCESS.includes(input.access))) throw ownerOnly();
    if (!(await membersReady(this.services.releaseCompatibility))) throw membersLater();
    const named =
      role === 'admin' ? [] : await namedChannels(this.services.db, person.burrowId, input.channelIds ?? []);
    // Joining would put them in channels for only some people, which wait for the next update like making one.
    if (named.some((c) => c.channelVisibility === 'picked')) await refusePickedChannelsLater(this.services);
    const channelIds = named.map((c) => c.id);
    const now = this.now();
    const secret = randomBytes(24).toString('base64url');
    const link = this.trust.localLink('invite', secret);
    if (!link)
      throw new SessionOpError(
        'unavailable',
        'This Whombat has no address to put in a link right now. Connect it to your network, or turn on Tailscale.',
        { code: 'link_unavailable' },
      );
    const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * 24 * 3600_000);
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      await tx.execute(MEMBERS_LOCK);
      if ((await this.taken(tx, person.burrowId, now)) >= MEMBERS_MAX)
        throw trustError(
          'conflict',
          `This Whombat has its ${MEMBERS_MAX} people. Remove someone or withdraw an invitation first.`,
          'members_full',
        );
      const [inserted] = await tx
        .insert(memberInvites)
        .values({
          id: newId('invite'),
          burrowId: person.burrowId,
          name: input.name,
          access: input.access,
          secretHash: sha256(secret),
          createdById: person.id,
          createdAt: now,
          expiresAt,
          role: role === 'admin' ? 'admin' : null,
          channelIds: channelIds.length ? channelIds : null,
        })
        .returning();
      if (!inserted) throw new Error('invitation not stored');
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'invite.created',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: {
          inviteId: inserted.id,
          access: input.access,
          role,
          channelIds,
          expiresAt: expiresAt.toISOString(),
        },
        at: now,
      });
      return inserted;
    });
    return { invite: toInvite(row), link, secret };
  }

  /** Members not removed and invitations still open: what counts toward `MEMBERS_MAX`. */
  private async taken(tx: Tx, burrowId: string, now: Date): Promise<number> {
    const [m] = await tx
      .select({ n: count() })
      .from(principals)
      .where(
        and(
          eq(principals.burrowId, burrowId),
          eq(principals.kind, 'person'),
          isNotNull(principals.memberAccess),
          isNull(principals.memberRemovedAt),
        ),
      );
    const [i] = await tx
      .select({ n: count() })
      .from(memberInvites)
      .where(
        and(
          eq(memberInvites.burrowId, burrowId),
          isNull(memberInvites.usedAt),
          isNull(memberInvites.withdrawnAt),
          gt(memberInvites.expiresAt, now),
        ),
      );
    return Number(m?.n ?? 0) + Number(i?.n ?? 0);
  }

  /** `members.withdrawInvite`: the owner withdraws any open invitation, an admin only one they made. */
  async withdrawInvite(viewer: SessionPrincipal, input: { inviteId: string }) {
    const { account, endpoint, person, admin } = await requireManager(this.services, viewer);
    const now = this.now();
    await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select()
        .from(memberInvites)
        .where(eq(memberInvites.id, input.inviteId))
        .for('update');
      if (!row || row.burrowId !== person.burrowId) throw notFound('Invitation');
      if (admin && row.createdById !== person.id) throw ownerOnly();
      if (row.withdrawnAt) return;
      if (row.usedAt) throw trustError('conflict', 'That invitation was used already.', 'invite_used');
      await tx.update(memberInvites).set({ withdrawnAt: now }).where(eq(memberInvites.id, row.id));
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'invite.revoked',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { inviteId: row.id },
        at: now,
      });
    });
    return { ok: true as const };
  }

  /** A member of this Whombat who wasn't removed, for the owner's changes; anyone else is “not found”. */
  private async memberRow(tx: Tx, burrowId: string, principalId: string): Promise<PrincipalRow> {
    const [row] = await tx.select().from(principals).where(eq(principals.id, principalId)).for('update');
    if (
      !row ||
      row.burrowId !== burrowId ||
      row.kind !== 'person' ||
      !row.memberAccess ||
      row.memberRemovedAt
    )
      throw notFound('Member');
    return row;
  }

  async setAccess(viewer: SessionPrincipal, input: { principalId: string; access: MemberAccess }) {
    const { account, endpoint, person } = await requireOwner(this.services, viewer);
    const now = this.now();
    const updated = await this.services.pipeline.transact(person.burrowId, async (session) => {
      const row = await this.memberRow(session.tx, person.burrowId, input.principalId);
      if (row.memberAccess === input.access) return row;
      const [next] = await session.tx
        .update(principals)
        .set({ memberAccess: input.access })
        .where(eq(principals.id, row.id))
        .returning();
      await appendApplianceEvent(session.tx, this.services.custody, {
        type: 'member.access_set',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { principalId: row.id, access: input.access },
        at: now,
      });
      // The member's own devices read who they are again, and with it what they may do now.
      if (next) session.publish(topics.me(next.id), { type: 'person.updated', person: toPerson(next) });
      return next ?? row;
    });
    return { member: await this.memberOf(updated.result) };
  }

  /** A member as Settings → People shows them, read now. */
  private async memberOf(row: PrincipalRow): Promise<Member> {
    const s = row.accountId ? await liveDevices(this.services.db, row.accountId) : { n: 0, last: null };
    const picks = await memberChannelIds(this.services.db, [row.id]);
    return toMember(row, s.n, s.last, picks.get(row.id) ?? []);
  }

  /**
   * `members.setRole` (the owner only): makes a member an admin, or an admin a member again; it holds from their next
   * request. An admin sees every channel, so their picked channels are cleared: made a member again, they see the
   * channels open to everyone until someone picks them for more.
   */
  async setRole(viewer: SessionPrincipal, input: { principalId: string; role: MemberRole }) {
    const { account, endpoint, person } = await requireOwner(this.services, viewer);
    const now = this.now();
    const updated = await this.services.pipeline.transact(person.burrowId, async (session) => {
      const row = await this.memberRow(session.tx, person.burrowId, input.principalId);
      const role = input.role === 'admin' ? 'admin' : null;
      if ((row.memberRole ?? null) === role) return row;
      const [next] = await session.tx
        .update(principals)
        .set({ memberRole: role })
        .where(eq(principals.id, row.id))
        .returning();
      if (role === 'admin')
        await session.tx.delete(channelMembers).where(eq(channelMembers.principalId, row.id));
      // A role is part of what someone may do on the Whombat: logged as an access change, with the role.
      await appendApplianceEvent(session.tx, this.services.custody, {
        type: 'member.access_set',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { principalId: row.id, access: row.memberAccess, role: input.role },
        at: now,
      });
      // Their own devices read who they are again; everyone reads the people (an admin is marked) and the channels list
      // again, theirs with more or fewer channels in it.
      if (next) session.publish(topics.me(next.id), { type: 'person.updated', person: toPerson(next) });
      await publishPeopleChanged(session, person.burrowId);
      // An admin made a member again may see no channel now, and so be told nothing above: their devices still hear
      // about one they saw until now (nothing new to them), so the list they keep loses the others at once.
      if (role === null) {
        const [seen] = await session.tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.burrowId, person.burrowId),
              eq(conversations.kind, 'channel'),
              isNull(conversations.taskKey),
              isNull(conversations.channelDeletedAt),
            ),
          )
          .orderBy(asc(conversations.createdAt), asc(conversations.id))
          .limit(1);
        if (seen) session.publish(topics.me(row.id), { type: 'channels.changed', conversationId: seen.id });
      }
      return next ?? row;
    });
    return { member: await this.memberOf(updated.result) };
  }

  /**
   * `members.setChannels` (the owner or an admin): the `picked` channels a live member who isn't an admin sees, the
   * whole list. Channels open to everyone need no row and are left alone, as are archived ones (they come back with
   * their people); a channel taken off the list disappears for them at once.
   */
  async setChannels(viewer: SessionPrincipal, input: { principalId: string; channelIds: string[] }) {
    const { person } = await requireManager(this.services, viewer);
    await refusePickedChannelsLater(this.services);
    const now = this.now();
    const updated = await this.services.pipeline.transact(person.burrowId, async (session) => {
      const tx = session.tx;
      const row = await this.memberRow(tx, person.burrowId, input.principalId);
      if (row.memberRole === 'admin')
        throw new ApiError('bad_request', 'An admin sees every channel already.', {
          details: { code: 'admin' },
        });
      const named = await namedChannels(tx, person.burrowId, input.channelIds);
      const wanted = new Set(
        named.filter((c) => c.channelVisibility === 'picked' && !c.chatArchivedAt).map((c) => c.id),
      );
      const current = await tx
        .select({ id: conversations.id })
        .from(channelMembers)
        .innerJoin(conversations, eq(conversations.id, channelMembers.conversationId))
        .where(
          and(
            eq(channelMembers.principalId, row.id),
            eq(conversations.channelVisibility, 'picked'),
            isNull(conversations.chatArchivedAt),
          ),
        );
      const had = new Set(current.map((c) => c.id));
      const gone = [...had].filter((id) => !wanted.has(id));
      const added = [...wanted].filter((id) => !had.has(id));
      if (gone.length)
        await tx
          .delete(channelMembers)
          .where(and(eq(channelMembers.principalId, row.id), inArray(channelMembers.conversationId, gone)));
      if (added.length)
        await tx.insert(channelMembers).values(
          added.map((conversationId) => ({
            conversationId,
            principalId: row.id,
            burrowId: person.burrowId,
            addedAt: now,
            addedById: person.id,
          })),
        );
      if (gone.length || added.length) {
        const burrow = await loadBurrowRow(tx, person.burrowId);
        if (!burrow) throw notFound('Whombat');
        const ctx = applyContext(session, {
          burrow,
          actor: toActor(person),
          now,
          at: iso(now),
          decision: null,
          requirement: null,
          approvalId: null,
          onBehalfOf: {},
        });
        // Each channel's people changed, as when its own settings pick them: the same signed event (ids only), and
        // the member and everyone who sees it read the list again.
        const changed = await tx
          .select()
          .from(conversations)
          .where(inArray(conversations.id, [...gone, ...added]));
        for (const c of changed) {
          const event = await ctx.emit({
            type: CHANNEL_UPDATED_EVENT,
            kind: 'Messages',
            text: null,
            where: null,
            payload: {
              conversationId: c.id,
              changed: ['memberIds'],
              principalId: row.id,
              added: wanted.has(c.id),
            },
          });
          publishChannelsChanged(
            session,
            [row.id, ...(await channelAudience(tx, c)).map((p) => p.id)],
            c.id,
            event.id,
          );
        }
      }
      return row;
    });
    return { member: await this.memberOf(updated.result) };
  }

  /**
   * `members.remove`: every device of the member revoked in this commit and the member marked removed. Their sessions
   * close once it committed, as for any revocation.
   */
  async remove(viewer: SessionPrincipal, input: { principalId: string }) {
    const { account, endpoint, person } = await requireOwner(this.services, viewer);
    if (input.principalId === person.id)
      throw new ApiError('not_allowed', 'The owner can’t be removed.', { details: { code: 'owner_only' } });
    const now = this.now();
    const { result } = await this.services.pipeline.transact(person.burrowId, async (session) => {
      const tx = session.tx;
      await tx.execute(ENDPOINTS_LOCK);
      const row = await this.memberRow(tx, person.burrowId, input.principalId);
      const revocations: Revocation[] = [];
      if (row.accountId) {
        // Their passkeys first: a join with one that is still checking waits for this, and its device is then among
        // those revoked below.
        await this.trust.passkeys.removeForAccount(tx, row.accountId, account.id, now);
        const live = await tx
          .select()
          .from(applianceEndpoints)
          .where(and(eq(applianceEndpoints.accountId, row.accountId), isNull(applianceEndpoints.revokedAt)))
          .for('update');
        for (const ep of live)
          revocations.push(
            await revokeEndpointIn(tx, this.services, {
              row: ep,
              by: { accountId: account.id, endpointId: endpoint.id },
              now,
            }),
          );
        // Their phones' and browsers' push registrations go too: nothing is sent to a removed member.
        await tx.delete(devices).where(eq(devices.accountId, row.accountId));
      }
      await tx.update(principals).set({ memberRemovedAt: now }).where(eq(principals.id, row.id));
      const openInvites = await tx
        .select({ id: memberInvites.id })
        .from(memberInvites)
        .where(
          and(
            eq(memberInvites.burrowId, person.burrowId),
            eq(memberInvites.createdById, row.id),
            isNull(memberInvites.usedAt),
            isNull(memberInvites.withdrawnAt),
          ),
        )
        .for('update');
      if (openInvites.length) {
        await tx
          .update(memberInvites)
          .set({ withdrawnAt: now })
          .where(
            inArray(
              memberInvites.id,
              openInvites.map((invite) => invite.id),
            ),
          );
        for (const invite of openInvites) {
          await appendApplianceEvent(tx, this.services.custody, {
            type: 'invite.revoked',
            actorAccountId: account.id,
            endpointId: endpoint.id,
            payload: { inviteId: invite.id },
            at: now,
          });
        }
      }
      const burrow = await loadBurrowRow(tx, person.burrowId);
      if (burrow)
        await withdrawMemberApprovals(
          applyContext(session, {
            burrow,
            actor: toActor(person),
            now,
            at: iso(now),
            decision: null,
            requirement: null,
            approvalId: null,
            onBehalfOf: {},
          }),
          row.id,
        );
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'member.removed',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { principalId: row.id, accountId: row.accountId, devices: revocations.length },
        at: now,
      });
      await publishPeopleChanged(session, person.burrowId);
      return revocations;
    });
    for (const r of result) announceRevocation(this.services, r);
    this.trust.boxPasskeys.declareSoon();
    this.trust.ownAddress?.checkAutoCloseSoon();
    return { removed: true as const, devices: result.length };
  }

  /* Joining by an invitation (enrollment channel) ------------------------------------------------ */

  /** A failed try of this device key: counted, and refused for an hour past `INVITE_FAILURES_PER_HOUR`. */
  private failed(peerId: string): void {
    const at = this.now().getTime();
    const recent = (this.failures.get(peerId) ?? []).filter((t) => t > at - 3600_000);
    recent.push(at);
    if (this.failures.size > 10_000) this.failures.clear();
    this.failures.set(peerId, recent);
  }

  private budget(peerId: string): void {
    const at = this.now().getTime();
    const recent = (this.failures.get(peerId) ?? []).filter((t) => t > at - 3600_000);
    if (recent.length >= INVITE_FAILURES_PER_HOUR)
      throw trustError('rate_limited', 'Too many tries with invitations. Wait an hour and try again.');
  }

  /** The invitation behind a secret, or its refusal (each refusal counts as a failed try). */
  private async findInvite(tx: Tx | Services['db'], peerId: string, secret: string, lock: boolean) {
    const q = tx
      .select()
      .from(memberInvites)
      .where(eq(memberInvites.secretHash, sha256(secret.trim())));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) {
      this.failed(peerId);
      throw trustError('forbidden', 'That invitation doesn’t work. Ask for a new one.', 'invite_invalid');
    }
    return row;
  }

  private refuseClosed(row: InviteRow, peerId: string): void {
    const state = inviteState(row, this.now());
    if (state === 'used' || state === 'withdrawn') {
      this.failed(peerId);
      throw trustError('conflict', 'That invitation was used already, or it was withdrawn.', 'invite_used');
    }
    if (state === 'expired') {
      this.failed(peerId);
      throw trustError(
        'expired',
        'That invitation’s seven days are over. Ask for a new one.',
        'invite_expired',
      );
    }
  }

  /** `enroll.invite.check {secret}`: which Whombat, who invites, the name given and until when. */
  async check(identity: Identity, input: { secret: string }) {
    this.budget(identity.peerId);
    const db = this.services.db;
    const row = await this.findInvite(db, identity.peerId, input.secret, false);
    this.refuseClosed(row, identity.peerId);
    const [burrow] = await db
      .select({ name: burrows.name })
      .from(burrows)
      .where(eq(burrows.id, row.burrowId));
    const owner = await loadPrincipalRow(db, row.createdById);
    if (!burrow || !owner || owner.memberRemovedAt !== null) {
      this.failed(identity.peerId);
      throw trustError('forbidden', 'That invitation doesn’t work. Ask for a new one.', 'invite_invalid');
    }
    return {
      whombatName: burrow.name.slice(0, 120) || 'Whombat',
      ownerName: owner.name.slice(0, 120),
      name: row.name.slice(0, 80),
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  /**
   * `enroll.invite.accept {secret, name, endpoint}`: a new account and member with the invitation's access and this
   * device, the invitation used up, in one commit. A device let in by this very invitation before (its answer was
   * lost) is answered as enrolled again; a key of anyone else, or a revoked one, is refused.
   */
  async accept(
    identity: Identity,
    input: { secret: string; name: string; endpoint: { label: string; platform: EndpointPlatform } },
  ) {
    this.budget(identity.peerId);
    const probe = await this.findInvite(this.services.db, identity.peerId, input.secret, false);
    const { result: endpointId } = await this.services.pipeline.transact(probe.burrowId, async (session) => {
      const tx = session.tx;
      // The members' lock first, then the invitation read and judged under it: what was open before the wait may have
      // been used, withdrawn or run out by the time it is this one's turn.
      await tx.execute(MEMBERS_LOCK);
      const row = await this.findInvite(tx, identity.peerId, input.secret, true);
      if (row.usedAt && row.usedByPrincipalId) {
        const again = await this.enrolledBy(tx, row.usedByPrincipalId, identity.peerId);
        if (again) return again;
      }
      this.refuseClosed(row, identity.peerId);
      const creator = await loadPrincipalRow(tx, row.createdById);
      if (!creator || creator.memberRemovedAt !== null) {
        this.failed(identity.peerId);
        throw trustError('forbidden', 'That invitation doesn’t work. Ask for a new one.', 'invite_invalid');
      }
      // An invitation made before the box went back to an older release waits too (it isn't a failed try).
      if (!(await membersReady(this.services.releaseCompatibility))) throw membersLater();
      await refuseTakenName(tx, row.burrowId, input.name);
      const now = this.now();
      const accountId = newId('account');
      await tx.insert(accounts).values({
        id: accountId,
        email: memberAccountEmail(accountId),
        name: input.name,
        createdAt: now,
      });
      const [people] = await tx
        .select({ n: count() })
        .from(principals)
        .where(and(eq(principals.burrowId, row.burrowId), eq(principals.kind, 'person')));
      const principalId = await insertPerson(session, {
        burrowId: row.burrowId,
        name: input.name,
        email: memberAccountEmail(accountId),
        accountId,
        tone: toneFor(Number(people?.n ?? 0) + 3),
        initials: initialsOf(input.name),
        createdAt: now,
      });
      const [person] = await tx
        .update(principals)
        .set({
          memberAccess: row.access,
          invitedById: row.createdById,
          memberRole: row.role === 'admin' ? 'admin' : null,
        })
        .where(eq(principals.id, principalId))
        .returning();
      if (!person) throw new Error('member not stored');
      // The channels the invitation picked that are still picked channels here: the others are gone or open to
      // everyone. An admin sees every channel and needs none.
      if (row.role !== 'admin' && row.channelIds?.length) {
        const still = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              inArray(conversations.id, row.channelIds),
              eq(conversations.burrowId, row.burrowId),
              eq(conversations.kind, 'channel'),
              eq(conversations.channelVisibility, 'picked'),
              isNull(conversations.channelDeletedAt),
            ),
          );
        if (still.length)
          await tx.insert(channelMembers).values(
            still.map((c) => ({
              conversationId: c.id,
              principalId,
              burrowId: row.burrowId,
              addedAt: now,
              addedById: row.createdById,
            })),
          );
      }
      // Refuses a key that is enrolled already or was revoked: nothing of this commit stays.
      const id = await this.trust.insertEndpoint(tx, {
        identity,
        accountId,
        endpoint: input.endpoint,
        via: 'invite',
        by: null,
        at: now,
      });
      await tx
        .update(memberInvites)
        .set({ usedAt: now, usedByPrincipalId: principalId })
        .where(eq(memberInvites.id, row.id));
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'member.joined',
        actorAccountId: accountId,
        endpointId: id,
        payload: { principalId, accountId, inviteId: row.id, access: row.access, role: row.role ?? 'member' },
        at: now,
      });
      // The owner's app learns the new person as it learns any; the members' through their channels.
      session.publish(topics.burrow(row.burrowId), {
        type: 'principal.created',
        principal: toPrincipal(person),
      });
      await publishPeopleChanged(session, row.burrowId);
      return id;
    });
    this.trust.ownAddress?.checkAutoCloseSoon();
    return this.trust.enrolledOutput(endpointId);
  }

  /** The live endpoint of this key in the account the invitation made, if it is one. */
  private async enrolledBy(tx: Tx, principalId: string, peerId: string): Promise<string | null> {
    const [p] = await tx
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, principalId));
    if (!p?.accountId) return null;
    const [known] = await tx.select().from(applianceEndpoints).where(eq(applianceEndpoints.peerId, peerId));
    return known && !known.revokedAt && known.accountId === p.accountId ? known.id : null;
  }
}

/** An account's devices (screens aside) and when one was last seen. */
async function liveDevices(db: Services['db'], accountId: string): Promise<{ n: number; last: Date | null }> {
  const [row] = await db
    .select({ n: count(), last: max(applianceEndpoints.lastSeenAt) })
    .from(applianceEndpoints)
    .where(
      and(
        eq(applianceEndpoints.accountId, accountId),
        isNull(applianceEndpoints.revokedAt),
        ne(applianceEndpoints.enrolledVia, SCREEN_ENROLLED_VIA),
      ),
    );
  return { n: Number(row?.n ?? 0), last: row?.last ?? null };
}

/**
 * The `picked` channels each member sees that aren't archived, for Settings → People (the channels open to everyone
 * aren't listed).
 */
async function memberChannelIds(
  db: Services['db'],
  principalIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!principalIds.length) return out;
  const rows = await db
    .select({ principalId: channelMembers.principalId, conversationId: channelMembers.conversationId })
    .from(channelMembers)
    .innerJoin(conversations, eq(conversations.id, channelMembers.conversationId))
    .where(
      and(
        inArray(channelMembers.principalId, [...principalIds]),
        eq(conversations.channelVisibility, 'picked'),
        isNull(conversations.chatArchivedAt),
      ),
    )
    .orderBy(asc(conversations.title), asc(conversations.id));
  for (const r of rows) out.set(r.principalId, [...(out.get(r.principalId) ?? []), r.conversationId]);
  return out;
}

function toMember(
  r: PrincipalRow,
  devicesCount: number,
  lastSeen: Date | null,
  channelIds: readonly string[],
): Member {
  const admin = r.memberRole === 'admin';
  return {
    principalId: r.id,
    name: r.name.slice(0, 80),
    initials: (r.initials ?? initialsOf(r.name)).slice(0, 3),
    tone: r.tone ?? toneFor(0),
    avatarUrl: r.avatarAttachmentId && r.avatarUrl ? r.avatarUrl : null,
    access: r.memberAccess as MemberAccess,
    joinedAt: r.createdAt.toISOString(),
    devices: devicesCount,
    lastSeenAt: lastSeen ? lastSeen.toISOString() : null,
    role: admin ? 'admin' : 'member',
    channelIds: admin ? [] : channelIds.slice(0, CHANNEL_PICKS_MAX),
  };
}

const services = new WeakMap<object, MembersService>();

/** The box's members service (one per server's services, like the trust service it builds on). */
export function membersFor(s: Services, trust: TrustService): MembersService {
  let m = services.get(trust);
  if (!m) {
    m = new MembersService(s, trust);
    services.set(trust, m);
  }
  return m;
}
