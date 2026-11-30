/**
 * The members' session ops (Whombat members-channels.md): Settings → People of the owner and of admins, and joining by
 * an invitation.
 */
import type {
  EnrollInviteAcceptInput,
  MembersInviteInput,
  MembersSetAccessInput,
  MembersSetChannelsInput,
  MembersSetRoleInput,
} from '@whombat/protocol/session';
import type { z } from 'zod';
import type { SessionOpContext } from '../managed/dispatcher';
import { membersFor } from './service';

const members = (c: SessionOpContext) => membersFor(c.services, c.trust);
const identityOf = (c: SessionOpContext) => ({
  peerId: c.principal.peerId,
  publicKey: c.principal.publicKey,
});

export const MEMBERS_SESSION_HANDLERS = {
  'members.list': (c: SessionOpContext) => members(c).list(c.principal),
  'members.invite': (c: SessionOpContext, i: z.output<typeof MembersInviteInput>) =>
    members(c).invite(c.principal, i),
  'members.withdrawInvite': (c: SessionOpContext, i: { inviteId: string }) =>
    members(c).withdrawInvite(c.principal, i),
  'members.setAccess': (c: SessionOpContext, i: z.output<typeof MembersSetAccessInput>) =>
    members(c).setAccess(c.principal, i),
  'members.setRole': (c: SessionOpContext, i: z.output<typeof MembersSetRoleInput>) =>
    members(c).setRole(c.principal, i),
  'members.setChannels': (c: SessionOpContext, i: z.output<typeof MembersSetChannelsInput>) =>
    members(c).setChannels(c.principal, i),
  'members.remove': (c: SessionOpContext, i: { principalId: string }) => members(c).remove(c.principal, i),
  'enroll.invite.check': (c: SessionOpContext, i: { secret: string }) => members(c).check(identityOf(c), i),
  'enroll.invite.accept': (c: SessionOpContext, i: z.output<typeof EnrollInviteAcceptInput>) =>
    members(c).accept(identityOf(c), i),
} as const;
