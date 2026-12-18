/**
 * Your passkey in the Whombat app: the shared flow with Credential Manager, this phone's key and label, and its
 * registry file. It lets this phone in at Whombats only; the passkey's homes are the Home app's
 * (docs/decisions/product-apps.md).
 */
import {
  createRegistry,
  PasskeyError,
  type PasskeySignInOutcome,
  type PersonalHomeSignIn,
  passkeyCopy,
  passkeySignIn,
} from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { WhombatLive } from '../../modules/whombat-live';
import { switchActiveAppliance } from '../live/statusWidget';
import { openEnrollSession } from './enrollSession';
import { type EndpointKey, type ManagedEnvironment, PHONE_PLATFORM, phoneLabel } from './env';
import { PASSKEYS } from './passkeyEnv';
import { WHOMBAT_SIGN_IN_SCOPE } from './yourPasskey';

export type OpenPersonalEnroll = (target: {
  appliance: string;
  host: string | null;
}) => Promise<ApplianceSession | null>;

export function phonePasskeySignIn(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  /** The registry's file (`ManagedApp`'s, read once per app run). */
  store: Parameters<typeof createRegistry>[1],
  onOpening: (name: string | null) => void,
  locale?: string | null,
  openPersonalEnroll?: OpenPersonalEnroll,
  /**
   * The Home boxes this phone knows, which it then leaves closed for sure. Nothing opens a home here: the sign-in is
   * scoped to the Whombat app.
   */
  personalHome?: PersonalHomeSignIn,
  /** The Whombats this phone was let in to without an account, besides the account's records. */
  whombats?: readonly string[],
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
    ...(openPersonalEnroll && { openPersonalEnroll }),
    ...(personalHome && { personalHome }),
    scope: WHOMBAT_SIGN_IN_SCOPE,
    ...(whombats && { whombats }),
    onStep: (step, appliance) => {
      if (step === 'opening') onOpening(appliance?.name ?? null);
    },
  });
}

export function accountPasskeyNext(
  outcome: Exclude<PasskeySignInOutcome, { kind: 'personal' }>,
  locale?: string | null,
): {
  route: { name: 'open' } | { name: 'appliances' } | { name: 'identityChanged'; device: string };
  note: string | null;
  stop: Extract<PasskeySignInOutcome, { kind: 'setup' }> | null;
  oweNudge: boolean;
} {
  switch (outcome.kind) {
    case 'open':
      return { route: { name: 'open' }, note: null, stop: null, oweNudge: false };
    case 'changed':
      return {
        route: { name: 'identityChanged', device: outcome.device },
        note: null,
        stop: null,
        oweNudge: false,
      };
    case 'setup':
      return { route: { name: 'appliances' }, note: null, stop: outcome, oweNudge: false };
    case 'not_in_org':
      return {
        route: { name: 'appliances' },
        note: passkeyCopy(locale).notInOrg,
        stop: null,
        oweNudge: false,
      };
    case 'retired':
      return {
        route: { name: 'appliances' },
        note: passkeyCopy(locale).retired(outcome.name),
        stop: null,
        oweNudge: true,
      };
    default:
      return { route: { name: 'appliances' }, note: null, stop: null, oweNudge: false };
  }
}
