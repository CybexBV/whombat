/**
 * A member's Whombat on the phone (Whombat members-channels.md MC-30, MC-32): their session can't ask for the bootstrap,
 * so it is made from `me.get` and the channels' people (`memberBootstrap`) and kept where the bootstrap is cached, so the
 * shared screens and the live updates read and change it as for the owner. Its query never asks the box: the bootstrap
 * isn't among a member's ops.
 */
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@whombat/client/query';
import { useChannelPeople, useWhombat } from '@whombat/client/react';
import { api, type Membership, type MeResponse } from '@whombat/core';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { deviceTimeZone } from '../lib/time';
import { BurrowProvider, type BurrowProviderProps } from './BurrowProvider';
import { memberBootstrap, ownerNameOf } from './memberApp';
import { OwnerNameContext } from './role';

export function MemberBurrow({
  me,
  membership,
  clock,
  renderState,
  children,
}: {
  me: MeResponse;
  membership: Membership;
  clock: () => Date;
  renderState: BurrowProviderProps['renderState'];
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const { queries } = useWhombat();
  const slug = membership.burrowSlug;
  const people = useChannelPeople(slug);
  const bootstrap = useMemo(
    () =>
      people.data
        ? memberBootstrap({
            me,
            membership,
            people: people.data.people,
            timeZone: deviceTimeZone(),
            now: clock().toISOString(),
          })
        : undefined,
    [people.data, me, membership, clock],
  );
  // Every read of the bootstrap keeps to the cached one: none of them asks the box.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    qc.setQueryDefaults(queryKeys.scope('conversations.bootstrap'), { enabled: false, staleTime: Infinity });
    if (!bootstrap) return;
    qc.setQueryData(
      queries.endpoint(api.conversations.bootstrap, { params: { burrow: slug } }).queryKey,
      bootstrap,
    );
    setReady(true);
  }, [qc, queries, slug, bootstrap]);
  return (
    <BurrowProvider
      slug={slug}
      mode="managed"
      clock={clock}
      renderState={renderState}
      member={{
        bootstrap: ready ? bootstrap : undefined,
        error: people.error,
        retry: () => void people.refetch(),
      }}
    >
      <OwnerNameContext.Provider value={ownerNameOf(people.data?.people)}>
        {children}
      </OwnerNameContext.Provider>
    </BurrowProvider>
  );
}
