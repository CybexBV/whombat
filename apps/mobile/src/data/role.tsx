/**
 * Who the viewer is on the open Whombat (Whombat members-channels.md): its owner, or a member the owner
 * invited, with what they may do with the assistant and whether they are an admin. The managed root sets it from `me.get` before the app draws; the
 * demo world and a Whombat from before members are their owner's. A member's app shows only Chat with the channels and
 * their own Settings, and asks for nothing of the owner's.
 */
import { useSessionProtocol } from '@whombat/client/react';
import type { MemberAccess } from '@whombat/core';
import { CHANNEL_ACCESS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { createContext, useContext } from 'react';

export interface RoleView {
  role: 'owner' | 'member';
  /** A member's: what they may do with the assistant; null for the owner. */
  access: MemberAccess | null;
  /** A member the owner made an admin: sees every channel, makes channels and invites members. */
  admin: boolean;
}

const OWNER: RoleView = { role: 'owner', access: null, admin: false };

export const RoleContext = createContext<RoleView>(OWNER);

export function useRole(): RoleView {
  return useContext(RoleContext);
}

/** Whether the viewer owns the Whombat: what only the owner asks for and sees waits on it. */
export function useIsOwner(): boolean {
  return useContext(RoleContext).role === 'owner';
}

/** Whether the viewer makes and sets up channels and invites people: the owner and admins. */
export function useManagesChannels(): boolean {
  const { role, admin } = useContext(RoleContext);
  return role === 'owner' || admin;
}

/**
 * Whether the box knows admins and channels only the people picked see: only then are roles, Who can see it and a
 * member's channels offered and sent (an older box refuses fields it doesn't know).
 */
export function useChannelAccess(): boolean {
  return protocolAtLeast(useSessionProtocol(), CHANNEL_ACCESS_MINOR);
}

/** The owner's short name, for a member's “Waiting for {owner}” (null for the owner and while unknown). */
export const OwnerNameContext = createContext<string | null>(null);

export function useOwnerName(): string | null {
  return useContext(OwnerNameContext);
}
