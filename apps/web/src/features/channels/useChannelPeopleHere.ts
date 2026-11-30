/**
 * The people of a channel's screens (docs/app/decisions/members-channels.md): the bootstrap's principals, with
 * everyone `channels.people` names added, so every message in a channel shows its author's name and face, for the
 * owner (whose bootstrap may not list a member who joined since) and for a member alike.
 */
import { withChannelPeople } from '@whombat/client';
import { useChannelPeople } from '@whombat/client/react';
import type { Principal } from '@whombat/core';
import { useMemo } from 'react';
import { principalLookup } from '../messaging/model';
import { useBurrowContext } from '../messaging/useRoom';

/** `useBurrowContext` with a channel's people added; with `on` false, `useBurrowContext` as it is. */
export function useChannelPeopleHere(burrow: string, on = true) {
  const base = useBurrowContext(burrow);
  const { data } = useChannelPeople(on ? burrow : null);
  const burrowId = base.bootstrap?.burrow.id ?? '';
  const people = data?.people;
  const principals = useMemo<Principal[]>(
    () => (on && people ? withChannelPeople(base.principals, people, burrowId) : base.principals),
    [on, people, base.principals, burrowId],
  );
  const lookup = useMemo(
    () => (principals === base.principals ? base.lookup : principalLookup({ principals })),
    [principals, base.principals, base.lookup],
  );
  return useMemo(
    () => ({ ...base, principals, lookup, people: people ?? [] }),
    [base, principals, lookup, people],
  );
}
