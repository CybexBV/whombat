/**
 * Who the viewer is on the open Whombat (Whombat members-channels.md MC-01, MC-32): its owner, or a member the owner
 * invited, with what they may do with the assistant. The managed root sets it from `me.get` before the app draws; the
 * demo world and a Whombat from before members are their owner's. A member's app shows only Chat with the channels and
 * their own Settings, and asks for nothing of the owner's.
 */
import type { MemberAccess } from '@whombat/core';
import { createContext, useContext } from 'react';

export interface RoleView {
  role: 'owner' | 'member';
  /** A member's: what they may do with the assistant; null for the owner. */
  access: MemberAccess | null;
}

const OWNER: RoleView = { role: 'owner', access: null };

export const RoleContext = createContext<RoleView>(OWNER);

export function useRole(): RoleView {
  return useContext(RoleContext);
}

/** Whether the viewer owns the Whombat: what only the owner asks for and sees waits on it. */
export function useIsOwner(): boolean {
  return useContext(RoleContext).role === 'owner';
}

/** The owner's short name, for a member's “Waiting for {owner}” (null for the owner and while unknown). */
export const OwnerNameContext = createContext<string | null>(null);

export function useOwnerName(): string | null {
  return useContext(OwnerNameContext);
}
