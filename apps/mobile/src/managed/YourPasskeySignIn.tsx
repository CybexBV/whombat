/**
 * “Sign in with your passkey” in the Whombat app (Whombat docs/decisions/one-passkey.md): one touch through control lets
 * this phone in at every Whombat of the person's list, kept with the Whombats it joined, and opens one; it says per
 * Whombat what didn't open. It signs in to no account. The list's homes are the Home app's
 * (docs/decisions/product-apps.md): this app opens no session with one, and keeps them in the list it saves. When the
 * person picked none of theirs, or theirs can't sign in here yet, the account's older passkey is asked next.
 */
import {
  type ApplianceRegistry,
  holdBackupKey,
  PasskeyCancelled,
  PasskeyError,
  type PersonalHomeSignIn,
  type PersonalSignIn,
  personalPasskeyNoneHere,
  signInWithPersonalPasskey,
} from '@whombat/client/managed';
import { HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID } from '@whombat/protocol/session';
import { type ReactElement, useCallback, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { COMMUNITY_ORG } from './community';
import { openEnrollSession } from './enrollSession';
import { type EndpointKey, type ManagedEnvironment, PHONE_PLATFORM, phoneLabel } from './env';
import { PASSKEYS, PERSONAL_LIST } from './passkeyEnv';
import { YourPasskeyProgressScreen, YourPasskeyResultScreen } from './YourPasskey';
import {
  enrollWaysFor,
  keepSignedIn,
  personalNeedsResult,
  personalOutcomeRows,
  personalSignInSummary,
  WHOMBAT_SIGN_IN_SCOPE,
  whombatOutcomes,
  whombatPeersOf,
} from './yourPasskey';

/** How long one Whombat of the list may take to answer before it reads as not reached. */
const PERSONAL_OPEN_DEADLINE_MS = 15_000;

function openPhonePersonalEnroll(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  registry: ApplianceRegistry,
  { appliance, host }: { appliance: string; host: string | null },
) {
  const known = registry.get(appliance);
  if (known?.enrolled && known.peerId === appliance) return Promise.resolve(null);
  const ways = enrollWaysFor(host, known);
  if (!ways) return Promise.reject(new PasskeyError('unreachable'));
  return openEnrollSession(
    env,
    keyPair,
    {
      orgId: COMMUNITY_ORG,
      device: appliance,
      peerId: appliance,
      own: () => ways.own,
      direct: () => ways.direct,
      directOnly: true,
    },
    PERSONAL_OPEN_DEADLINE_MS,
  );
}

/**
 * The shared flow with this phone's key and label: each Whombat of the signed list is reached at its own address
 * (control's hint, else the one this phone kept) over an enrollment session pinned to the list's PeerId, straight to
 * the box as for a Whombat joined without an account. One this phone is let in at already isn't asked again.
 */
type MobilePersonalRpId = typeof HOSTED_APP_RP_ID | typeof PERSONAL_PASSKEY_RP_ID;

function phonePersonalSignIn(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  registry: ApplianceRegistry,
  onStep: (step: 'signing_in' | 'opening') => void,
  locale?: string | null,
  rpId: MobilePersonalRpId = HOSTED_APP_RP_ID,
): Promise<PersonalSignIn> {
  const platform = PASSKEYS;
  if (!platform) return Promise.reject(new PasskeyError('unsupported'));
  return signInWithPersonalPasskey(
    {
      control: env.control,
      platform,
      endpoint: { peerId: keyPair.peerId, label: phoneLabel(locale), platform: PHONE_PLATFORM },
      openEnroll: (target) => openPhonePersonalEnroll(env, keyPair, registry, target),
      scope: WHOMBAT_SIGN_IN_SCOPE,
      whombats: whombatPeersOf(registry),
      onStep: (step) => onStep(step),
    },
    { rpId },
  );
}

/** What a sign-in opens next: a Whombat it let this phone in at. */
type Opening = { device: string };

export interface YourPasskeySignIn {
  /** One touch; rejects with the failure, which the button says. */
  run(): Promise<void>;
  /** What the app shows instead while it opens the Whombats, or when something didn't open; null otherwise. */
  screen: ReactElement | null;
}

export function useYourPasskeySignIn(input: {
  env: ManagedEnvironment;
  keyPair: EndpointKey | null | 'error';
  /** The Whombats this phone joined without an account: the ones it opens are kept there. */
  registry: ApplianceRegistry;
  /**
   * Unified `app.whombat.com` sign-in (`passkeySignIn` with `openPersonalEnroll`): resolves either a personal passkey
   * (returning `PersonalSignIn`) or an older account passkey (returning `undefined` after signing in).
   */
  fallback: (
    openPersonalEnroll?: (target: {
      appliance: string;
      host: string | null;
    }) => ReturnType<typeof openPhonePersonalEnroll>,
    /** Never given here: the Whombat app opens no home (kept so callers written for it still fit). */
    personalHome?: PersonalHomeSignIn,
  ) => Promise<PersonalSignIn | undefined>;
  /** Opens a Whombat it let this phone in at. */
  onOpen: (device: string) => void;
  /**
   * Never called: the Whombat app opens no home (the Home app's `useHomePasskeySignIn` does). Kept so callers written
   * for the combined app still fit.
   */
  onOpenHome?: (box: string) => void;
}): YourPasskeySignIn {
  const { rawLocale } = useI18n();
  const latest = useRef(input);
  latest.current = input;
  const [step, setStep] = useState<'signing_in' | 'opening' | null>(null);
  const [done, setDone] = useState<{
    result: PersonalSignIn;
    open: Opening | null;
    rpId: MobilePersonalRpId;
  } | null>(null);
  const enter = useCallback((open: Opening | null) => {
    setDone(null);
    if (open) latest.current.onOpen(open.device);
  }, []);
  // `again`: Try again on the result screen. The person used their passkey already, so a dismissed prompt keeps
  // them there instead of falling back to another RP.
  const attempt = useCallback(
    async (again: boolean, retryRpId?: MobilePersonalRpId) => {
      const { env, keyPair, registry, fallback } = latest.current;
      if (!keyPair || keyPair === 'error') return;
      let result: PersonalSignIn | null = null;
      let usedRpId: MobilePersonalRpId = retryRpId ?? HOSTED_APP_RP_ID;
      try {
        if (again) {
          result = await phonePersonalSignIn(env, keyPair, registry, setStep, rawLocale, usedRpId);
        } else {
          // Try `app.whombat.com` first via Control's unified sign-in (opens either a new `app.whombat.com`
          // personal passkey or an older account passkey in one OS prompt), falling back to `whombat.app` for
          // personal passkeys made before the move to `app.whombat.com`.
          try {
            const hosted = await fallback((target) =>
              openPhonePersonalEnroll(env, keyPair, registry, target),
            );
            if (!hosted) {
              setDone(null);
              return;
            }
            result = hosted;
            usedRpId = HOSTED_APP_RP_ID;
          } catch (error) {
            if (!personalPasskeyNoneHere(error)) throw error;
            usedRpId = PERSONAL_PASSKEY_RP_ID;
            result = await phonePersonalSignIn(env, keyPair, registry, setStep, rawLocale, usedRpId);
          }
        }
      } catch (error) {
        if (again && error instanceof PasskeyCancelled) return;
        throw error;
      } finally {
        setStep(null);
      }
      // The whole signed list, homes too: a later link from either app still names every box.
      PERSONAL_LIST.put(result.list);
      const outcomes = whombatOutcomes(result.outcomes);
      const kept = keepSignedIn(registry, { outcomes });
      // Each Whombat gets its backup key from the touch once it opens; a member's session never sends it.
      for (const o of outcomes)
        if (o.kind === 'open' && o.backupKey && kept.opened.includes(o.appliance))
          holdBackupKey(o.appliance, o.backupKey);
      const open: Opening | null = kept.open ? { device: kept.open } : null;
      if (personalNeedsResult(outcomes)) setDone({ result: { ...result, outcomes }, open, rpId: usedRpId });
      else enter(open);
    },
    [rawLocale, enter],
  );
  const run = useCallback(() => attempt(false), [attempt]);
  const runAgain = useCallback(() => attempt(true, done?.rpId), [attempt, done?.rpId]);
  // Try again keeps the result on screen, its button busy, so a failure is said there.
  if (done) {
    const { result, open } = done;
    const summary = personalSignInSummary(result.outcomes, rawLocale);
    const nameOf = (appliance: string) => latest.current.registry.get(appliance)?.name;
    return {
      run,
      screen: (
        <YourPasskeyResultScreen
          title={summary.title}
          text={summary.text}
          rows={personalOutcomeRows(result.outcomes, nameOf, rawLocale)}
          onContinue={open ? () => enter(open) : null}
          onAgain={runAgain}
          onOtherWay={() => setDone(null)}
        />
      ),
    };
  }
  return { run, screen: step ? <YourPasskeyProgressScreen step={step} /> : null };
}
