/**
 * The open Whombat's update channel, read once its session opens and remembered for the app's own channel
 * (`appChannel.ts`). The same read as the AI and report screens (the `updates.channel` query), so switching the
 * channel in Settings, which writes that query, moves the phone at once. Android only: the iPhone app comes from
 * TestFlight. A box that can't say (older, a member's session) changes nothing.
 */

import { useQuery } from '@tanstack/react-query';
import { readUpdatesChannel } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { useEffect, useRef } from 'react';
import { IS_HOME } from '../product';
import { noteBoxChannel } from './appChannel';
import { PHONE_PLATFORM } from './env';

export function useBoxChannel({
  session,
  whombat,
  open,
  scope,
  known,
}: {
  session: ApplianceSession;
  /** The Whombat's own id (its device id). */
  whombat: string;
  open: boolean;
  /** Which registry the Whombat is in (the account's or the community Whombats'). */
  scope: string;
  /** The Whombats that registry lists now. */
  known: () => readonly string[];
}): void {
  const knownNow = useRef(known);
  knownNow.current = known;
  const channel = useQuery({
    queryKey: ['whombat', 'updates.channel'],
    queryFn: () => readUpdatesChannel(session),
    enabled: !IS_HOME && open && PHONE_PLATFORM === 'android',
    staleTime: 5 * 60_000,
    retry: false,
  }).data?.channel;
  useEffect(() => {
    if (channel) noteBoxChannel(scope, whombat, channel, knownNow.current());
  }, [channel, scope, whombat]);
}
