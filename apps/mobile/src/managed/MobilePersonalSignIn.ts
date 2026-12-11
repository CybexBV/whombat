/**
 * Unified one-touch personal passkey sign-in on mobile for signed-in accounts (`AccountWhombats` and
 * `useMobilePasskeyMigration`): runs a pure discoverable `app.whombat.com` assertion (no `allowCredentials` filter so
 * password managers like 1Password, iCloud Keychain, and Google Password Manager intercept cleanly), falls back once to
 * `whombat.app` only if no `app.whombat.com` passkey exists on this phone, persists opened Whombats into the account's
 * registry (reconciling Link device IDs and holding backup keys from PRF), and keeps Home boxes in the phone's own Home
 * list.
 */
import {
  type ApplianceRegistry,
  holdBackupKey,
  type KnownAppliance,
  type LinkedBox,
  PasskeyCancelled,
  PasskeyError,
  type PersonalSignIn,
  PinConflictError,
  personalPasskeyNoneHere,
  signInWithPersonalPasskey,
} from '@whombat/client/managed';
import { HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID } from '@whombat/protocol/session';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { phoneHomeSignIn } from '../homeBoxApp/personalSignIn';
import { openEnrollSession } from './enrollSession';
import { type EndpointKey, type ManagedEnvironment, PHONE_PLATFORM, phoneLabel } from './env';
import { PASSKEYS, PERSONAL_LIST } from './passkeyEnv';
import { enrollWaysFor, ownAddressOf } from './yourPasskey';

const PERSONAL_OPEN_DEADLINE_MS = 15_000;

function hostOfUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return (
      url
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .toLowerCase() || null
    );
  }
}

function openMobilePersonalEnroll(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  registry: ApplianceRegistry,
  orgId: string,
  target: { appliance: string; host: string | null },
) {
  const existing =
    registry.list().find((a) => a.peerId === target.appliance) ?? registry.get(target.appliance);
  if (existing?.enrolled && existing.peerId === target.appliance) return Promise.resolve(null);
  const ways = enrollWaysFor(target.host, existing);
  if (!ways) return Promise.reject(new PasskeyError('unreachable'));
  return openEnrollSession(
    env,
    keyPair,
    {
      orgId: existing?.orgId || orgId,
      device: existing?.device ?? target.appliance,
      peerId: target.appliance,
      own: () => ways.own,
      direct: () => ways.direct,
      directOnly: true,
    },
    PERSONAL_OPEN_DEADLINE_MS,
  );
}

/**
 * Persists every opened Whombat from a personal-passkey sign-in into `registry`, reconciles Control's device ID when
 * `linkBoxes` are known, saves the signed list in `PERSONAL_LIST`, and holds each Whombat's backup key from PRF. Home
 * boxes it opened (`homes`, their PeerIds) are kept in the phone's own Home list, never in the Whombats' registry.
 */
export function keepMobilePersonalSignedIn(
  registry: ApplianceRegistry,
  orgId: string,
  result: PersonalSignIn,
  linkBoxes?: readonly LinkedBox[],
): {
  opened: string[];
  homes: string[];
  open: string | null;
  needsResult: boolean;
  outcomes: PersonalSignIn['outcomes'];
  pinConflicts: { device: string; appliance: string; host: string | null }[];
} {
  PERSONAL_LIST.put(result.list);
  const opened: string[] = [];
  const homes: string[] = [];
  const pinConflicts: { device: string; appliance: string; host: string | null }[] = [];
  const outcomes = [...result.outcomes];
  for (let i = 0; i < result.outcomes.length; i++) {
    const outcome = result.outcomes[i];
    if (outcome?.kind !== 'open') continue;
    if (outcome.homeBox) {
      homes.push(outcome.appliance);
      continue;
    }
    const existing =
      registry.list().find((a) => a.peerId === outcome.appliance) ?? registry.get(outcome.appliance);
    const own = ownAddressOf(outcome.host) ?? existing?.ownAddress ?? null;
    const host = outcome.host?.toLowerCase() ?? hostOfUrl(own);
    const linked = host ? linkBoxes?.find((b) => b.host?.toLowerCase() === host) : undefined;
    const device = existing?.device ?? linked?.device ?? outcome.appliance;
    const accountId = outcome.enrolled?.accountId ?? existing?.accountId;
    const record: KnownAppliance = {
      device,
      orgId: existing?.orgId || orgId,
      name: existing?.name ?? linked?.name ?? null,
      peerId: outcome.appliance,
      pinSource: existing?.pinSource ?? 'passkey',
      enrolled: true,
      kitPending: false,
      ...(accountId && { accountId }),
      ...(existing?.purpose && { purpose: existing.purpose }),
      ...(existing?.accent && { accent: existing.accent }),
      ...(existing?.direct !== undefined && { direct: existing.direct }),
      ...(own && { ownAddress: own }),
    };
    try {
      registry.put(record);
      opened.push(device);
      if (outcome.backupKey) holdBackupKey(device, outcome.backupKey);
    } catch (error) {
      if (!(error instanceof PinConflictError)) throw error;
      pinConflicts.push({ device, appliance: outcome.appliance, host: outcome.host });
      outcomes[i] = { appliance: outcome.appliance, host: outcome.host, kind: 'refused', reason: 'failed' };
    }
  }
  const last = registry.lastUsed();
  const open = last && opened.includes(last) ? last : (opened[0] ?? null);
  if (open) registry.setLastUsed(open);
  const needsResult = outcomes.length === 0 || outcomes.some((o) => o.kind !== 'open');
  return { opened, homes, open, needsResult, outcomes, pinConflicts };
}

/**
 * Runs discoverable `signInWithPersonalPasskey` under `app.whombat.com` (falling back once to `whombat.app` only when
 * this phone has no `app.whombat.com` passkey yet) and reconciles opened boxes into the signed-in account registry.
 */
export async function openAllWithMobilePasskey(input: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  orgId: string;
  linkBoxes?: readonly LinkedBox[];
  locale?: string | null;
  onStep?: (step: 'signing_in' | 'opening') => void;
}): Promise<{ result: PersonalSignIn; kept: ReturnType<typeof keepMobilePersonalSignedIn> }> {
  if (!PASSKEYS) throw new PasskeyError('unsupported');
  const home = await phoneHomeSignIn(nativeHomeDevice(), input.keyPair.identity, input.locale ?? 'en').catch(
    () => undefined,
  );
  const deps = {
    control: input.env.control,
    platform: PASSKEYS,
    endpoint: {
      peerId: input.keyPair.peerId,
      label: phoneLabel(input.locale),
      platform: PHONE_PLATFORM,
    },
    openEnroll: (target: { appliance: string; host: string | null }) =>
      openMobilePersonalEnroll(input.env, input.keyPair, input.registry, input.orgId, target),
    ...(home && { home }),
    ...(input.onStep && { onStep: input.onStep }),
  };
  let result: PersonalSignIn;
  try {
    result = await signInWithPersonalPasskey(deps, { rpId: HOSTED_APP_RP_ID });
  } catch (error) {
    if (!personalPasskeyNoneHere(error)) throw error;
    try {
      result = await signInWithPersonalPasskey(deps, { rpId: PERSONAL_PASSKEY_RP_ID });
    } catch (fallbackErr) {
      // On Android a cancelled `app.whombat.com` prompt may probe `whombat.app` and get `none`; keep the cancel silent.
      if (
        error instanceof PasskeyCancelled &&
        fallbackErr instanceof PasskeyError &&
        fallbackErr.code === 'none'
      ) {
        throw error;
      }
      throw fallbackErr;
    }
  }
  const kept = keepMobilePersonalSignedIn(input.registry, input.orgId, result, input.linkBoxes);
  return { result: { ...result, outcomes: kept.outcomes }, kept };
}

/**
 * Signed-in passkey unlock from `SetupScreen`: unlocks via pure discoverable `app.whombat.com` into the signed-in
 * account's registry (falling back to `fallback` only when no personal passkey exists here).
 */
export async function unlockInSignedInAccount(input: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  orgId: string;
  locale: string;
  onOpenedWhombat: (known: KnownAppliance) => void;
  onOpenedHome: (box: string) => void;
  onIdentityChanged?: (device: string) => void;
  onDone: () => void;
  fallback?: () => Promise<void>;
}): Promise<void> {
  try {
    const linkBoxes = (await input.env.control.linkAccount?.().catch(() => null))?.boxes ?? [];
    const { kept } = await openAllWithMobilePasskey({
      env: input.env,
      keyPair: input.keyPair,
      registry: input.registry,
      orgId: input.orgId,
      linkBoxes,
      locale: input.locale,
    });
    if (kept.open) {
      const known = input.registry.get(kept.open);
      if (known) {
        input.onOpenedWhombat(known);
        return;
      }
    }
    if (kept.pinConflicts[0] && input.onIdentityChanged) {
      input.onIdentityChanged(kept.pinConflicts[0].device);
      return;
    }
    if (kept.homes[0]) {
      input.onOpenedHome(kept.homes[0]);
      return;
    }
    input.onDone();
  } catch (err) {
    if (personalPasskeyNoneHere(err) && input.fallback) {
      await input.fallback();
      return;
    }
    throw err;
  }
}
