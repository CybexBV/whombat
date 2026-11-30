/**
 * Settings → People in React (session minor 24; Whombat members-channels.md): the owner's members and invitations
 * (`members.list`, under `MEMBERS_QUERY_KEY`), inviting someone, withdrawing an invitation, changing what a member may
 * do and removing one; and the viewer's own role from `me.get`. Each change reads the list again. Web and phone share
 * them.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MemberAccess, MemberRole } from '@whombat/core';
import { CHANNEL_ACCESS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useMemo } from 'react';
import { type MyRole, myRoleIn } from '../members';
import { QUERY_ROOT } from '../query/keys';
import { sessionOps } from '../session/managed-ops';
import { useSessionProtocol, useWhombat } from './context';
import { useMe } from './queries';

/** Where `members.list` is kept: an endpoint-shaped key, so `queryKeys.scope('members.list')` finds it. */
export const MEMBERS_QUERY_KEY = [QUERY_ROOT, 'members.list', {}, {}] as const;

/** The members, the open invitations and the most there may be (`members.list`); the owner's only. */
export function useMembers(enabled = true) {
  const { client } = useWhombat();
  return useQuery({
    queryKey: MEMBERS_QUERY_KEY,
    queryFn: () => sessionOps.membersList(client.session),
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}

function useMembersChange<I, O>(run: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation<O, Error, I>({
    mutationFn: run,
    onSettled: () => void qc.invalidateQueries({ queryKey: MEMBERS_QUERY_KEY }),
  });
}

/** Invite someone: the answer holds the link to share (show it as a QR code) and is shown once. */
export function useInviteMember() {
  const { client } = useWhombat();
  // `role` and `channelIds` go only to a box at `CHANNEL_ACCESS_MINOR` or later, which knows them.
  return useMembersChange(
    (input: { name: string; access: MemberAccess; role?: MemberRole; channelIds?: string[] }) =>
      sessionOps.membersInvite(client.session, input),
  );
}

/** The channels list and its people read again after a change of who sees what. */
function useAccessChange<I, O>(run: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation<O, Error, I>({
    mutationFn: run,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: MEMBERS_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'channels.list'] });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'channels.people'] });
    },
  });
}

/** Make a member an admin or an admin a member again (the owner only, minor 26). */
export function useSetMemberRole() {
  const { client } = useWhombat();
  return useAccessChange((input: { principalId: string; role: MemberRole }) =>
    sessionOps.membersSetRole(client.session, input),
  );
}

/** The `picked` channels a member sees, the whole list (the owner or an admin, minor 26). */
export function useSetMemberChannels() {
  const { client } = useWhombat();
  return useAccessChange((input: { principalId: string; channelIds: string[] }) =>
    sessionOps.membersSetChannels(client.session, input),
  );
}

/** Withdraw an invitation nobody used yet. */
export function useWithdrawInvite() {
  const { client } = useWhombat();
  return useMembersChange((inviteId: string) => sessionOps.membersWithdrawInvite(client.session, inviteId));
}

/** Change what a member may do with the assistant; it holds from their next turn. */
export function useSetMemberAccess() {
  const { client } = useWhombat();
  return useMembersChange((input: { principalId: string; access: MemberAccess }) =>
    sessionOps.membersSetAccess(client.session, input),
  );
}

/** Remove a member: their devices are signed out at once; their messages stay with their name. */
export function useRemoveMember() {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (principalId: string) => sessionOps.membersRemove(client.session, principalId),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: MEMBERS_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'channels.people'] });
    },
  });
}

/**
 * The viewer's role on this Whombat (`me.get`'s memberships): its owner, or a member with what they may do with the
 * assistant; on a Whombat from before members, its owner. `known` is false while `me.get` loads: a screen that differs
 * for a member waits for it rather than showing the owner's places first.
 */
export function useMyRole(burrow: string | null | undefined): MyRole & { known: boolean } {
  const { data } = useMe(burrow ? {} : null);
  return useMemo(() => ({ ...myRoleIn(data, burrow ?? ''), known: data !== undefined }), [data, burrow]);
}

/**
 * Whether the Whombat knows who sees which channel and admins (session minor 26): only then do the apps offer roles,
 * picking people and channels, and send `role`, `channelIds`, `visibility` or `memberIds`. False while unknown.
 */
export function useChannelAccess(): boolean {
  return protocolAtLeast(useSessionProtocol(), CHANNEL_ACCESS_MINOR);
}
