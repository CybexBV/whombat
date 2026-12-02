/** PK-04 on the phone: the shared flow with Credential Manager, this phone's key and label, and its registry file. */
import {
  createRegistry,
  PasskeyError,
  type PasskeySignInOutcome,
  passkeySignIn,
} from '@whombat/client/managed';
import { WhombatLive } from '../../modules/whombat-live';
import { switchActiveAppliance } from '../live/statusWidget';
import { openEnrollSession } from './enrollSession';
import { type EndpointKey, type ManagedEnvironment, PHONE_PLATFORM, phoneLabel } from './env';
import { PASSKEYS } from './passkeyEnv';

export function phonePasskeySignIn(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  /** The registry's file (`ManagedApp`'s, read once per app run). */
  store: Parameters<typeof createRegistry>[1],
  onOpening: (name: string | null) => void,
  locale?: string | null,
): Promise<PasskeySignInOutcome> {
  if (!PASSKEYS) return Promise.reject(new PasskeyError('unsupported'));
  return passkeySignIn({
    control: env.control,
    platform: PASSKEYS,
    endpoint: { peerId: keyPair.peerId, label: phoneLabel(locale), platform: PHONE_PLATFORM },
    registryFor: (accountId) => {
      const reg = createRegistry(accountId, store);
      return {
        ...reg,
        setLastUsed: (device) => switchActiveAppliance(reg, WhombatLive, device),
      };
    },
    openEnroll: (t) => openEnrollSession(env, keyPair, t),
    onStep: (step, appliance) => {
      if (step === 'opening') onOpening(appliance?.name ?? null);
    },
  });
}
