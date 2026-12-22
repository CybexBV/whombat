/** A single passkey-approved integration. Never put a Whombat in the phone's Home registry. */
import { createClient } from '@whombat/client';
import { checkHomeAgent, homeAgentConnectOutcome } from '@whombat/client/home-box-app';
import type { HomeAgentLinkProps } from '@whombat/client/home-box-app/react';
import { deliverBackupKey, holdBackupKey, signInWithPersonalPasskey } from '@whombat/client/managed';
import { COMMUNITY_ORG } from '../managed/community';
import { openPhoneSession } from '../managed/enrollSession';
import { loadEndpointKey, type ManagedEnvironment, PHONE_PLATFORM } from '../managed/env';
import { ownAddressOf } from '../managed/yourPasskey';
import { withHomePasskeyRp } from '../managed/yourPasskeyHome';
import { listedName } from './assistantNames';
import type { HomeDevice } from './device';

const DEADLINE = 15_000;

export function phoneAssistantConnect(
  env: ManagedEnvironment,
  device: HomeDevice,
  locale: string,
): NonNullable<HomeAgentLinkProps['connectForPick']> {
  return async (scope, candidate, signal) => {
    const peer = candidate.appliance;
    const passkeys = device.passkeys;
    const homes = () => device.own.list().map((b) => b.box);
    if (
      !passkeys ||
      !peer ||
      scope.app !== 'home' ||
      scope.only?.length !== 1 ||
      scope.only[0] !== peer ||
      scope.integration?.length !== 1 ||
      scope.integration[0] !== peer ||
      homes().includes(peer)
    )
      return { kind: 'unexpected' };

    // This installation's separate Whombat endpoint. The Home key never signs in to a Whombat.
    const key = await loadEndpointKey();
    const open = (channel: 'enroll' | 'app', host: string | null) =>
      openPhoneSession(
        env,
        {
          orgId: COMMUNITY_ORG,
          device: peer,
          peerId: peer,
          directOnly: true,
          own: () => ownAddressOf(host),
          key,
          channel,
        },
        DEADLINE,
        signal,
      );
    const { result } = await withHomePasskeyRp(async (rpId) => {
      if (signal.aborted) throw new Error('cancelled');
      return signInWithPersonalPasskey(
        {
          control: env.control,
          platform: passkeys.platform,
          endpoint: { peerId: key.peerId, label: device.phoneName(locale), platform: PHONE_PLATFORM },
          scope,
          openEnroll: async ({ appliance, host }) => {
            if (signal.aborted || appliance !== peer || homes().includes(peer))
              throw new Error('home_agent_scope');
            return open('enroll', host);
          },
        },
        { rpId, signal },
      );
    });
    const connected = homeAgentConnectOutcome(result, peer, homes());
    if (connected.kind !== 'connected') return connected;
    if (signal.aborted) return { kind: 'changed' };
    passkeys.list.put(result.list);
    // A rename during the passkey prompt should show the updated list before the person chooses.
    if (
      !candidate.device &&
      listedName(candidate) &&
      result.list.names &&
      result.list.names.find((n) => n.appliance === peer)?.name !== candidate.name
    )
      return { kind: 'changed' };
    const session = await open('app', connected.host).catch(() => null);
    if (!session) return { kind: 'offline' };
    const close = () => session.close();
    signal.addEventListener('abort', close);
    const timer = setTimeout(close, DEADLINE);
    try {
      const state = session.state();
      if (
        signal.aborted ||
        state.status !== 'open' ||
        state.info.channel !== 'app' ||
        state.info.appliance.id !== peer
      )
        return { kind: 'unexpected' };
      const me = await createClient({ session, validateResponses: true }).me.get({});
      if (
        me.account.id !== state.info.account?.id ||
        me.memberships.length !== 1 ||
        me.memberships[0]?.role !== 'owner'
      )
        return { kind: 'not_owner' };
      const name = listedName(candidate) ?? me.memberships[0].burrowName.trim();
      if (!name) return { kind: 'unsupported' };
      const checked = await checkHomeAgent({
        device: candidate.device ?? peer,
        name,
        owner: true,
        session,
      });
      if (checked.kind !== 'ready')
        return { kind: checked.kind === 'unreachable' ? 'offline' : checked.kind };
      if (checked.pin.appliance !== peer || checked.pin.account !== me.account.id || signal.aborted)
        return { kind: 'unexpected' };
      const outcome = result.outcomes.find((o) => o.appliance === peer);
      if (outcome?.kind === 'open' && outcome.backupKey) {
        holdBackupKey(peer, outcome.backupKey);
        await deliverBackupKey(session, peer);
      }
      return { kind: 'ready', pin: checked.pin };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', close);
      close();
    }
  };
}
