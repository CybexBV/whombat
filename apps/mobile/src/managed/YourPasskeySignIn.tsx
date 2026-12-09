/**
 * “Sign in with your passkey” on the phone (Whombat docs/decisions/one-passkey.md): one touch through control lets this
 * phone in at every Whombat of the person's list, kept with the Whombats it joined, and at every Home box of it, kept in
 * the phone's own Home list (docs/decisions/home.md), and opens one; it says per box what didn't open. It signs in to no
 * account. When the person picked none of theirs, or theirs can't sign in here yet, the account's older passkey is asked
 * next.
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
import { nativeHomeDevice } from '../homeBoxApp/native';
import { phoneHomeSignIn } from '../homeBoxApp/personalSignIn';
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
 * The Home boxes of the sign-in, from the phone's own Home stores (the ones the Home screens read); none when they can't
 * be read, so the Whombats still open.
 */
function phonePersonalHome(
  keyPair: EndpointKey,
  locale?: string | null,
): Promise<PersonalHomeSignIn | undefined> {
  return phoneHomeSignIn(nativeHomeDevice(), keyPair.identity, locale ?? 'en').catch(() => undefined);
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
  return phonePersonalHome(keyPair, locale).then((home) =>
    signInWithPersonalPasskey(
      {
        control: env.control,
        platform,
        endpoint: { peerId: keyPair.peerId, label: phoneLabel(locale), platform: PHONE_PLATFORM },
        openEnroll: (target) => openPhonePersonalEnroll(env, keyPair, registry, target),
        ...(home && { home }),
        onStep: (step) => onStep(step),
      },
      { rpId },
    ),
  );
}

/** What a sign-in opens next: a Whombat it let this phone in at, else a Home box. */
type Opening = { device: string; home?: undefined } | { home: string; device?: undefined };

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
    /** The list's Home boxes, from the phone's own Home stores. */
    personalHome?: PersonalHomeSignIn,
  ) => Promise<PersonalSignIn | undefined>;
  /** Opens a Whombat it let this phone in at. */
  onOpen: (device: string) => void;
  /** Opens a Home box it let this phone in at, when it let it in at no Whombat. */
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
    if (open?.home) latest.current.onOpenHome?.(open.home);
    else if (open?.device) latest.current.onOpen(open.device);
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
            const home = await phonePersonalHome(keyPair, rawLocale);
            const hosted = await fallback(
              (target) => openPhonePersonalEnroll(env, keyPair, registry, target),
              home,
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
      PERSONAL_LIST.put(result.list);
      const kept = keepSignedIn(registry, result);
      // Each Whombat gets its backup key from the touch once it opens; a member's session never sends it.
      for (const o of result.outcomes)
        if (o.kind === 'open' && o.backupKey && kept.opened.includes(o.appliance))
          holdBackupKey(o.appliance, o.backupKey);
      // A Whombat first; a Home box only when no Whombat opened (and the app can open one here).
      const home = latest.current.onOpenHome ? (kept.homes[0] ?? null) : null;
      const open: Opening | null = kept.open ? { device: kept.open } : home ? { home } : null;
      if (personalNeedsResult(result.outcomes)) setDone({ result, open, rpId: usedRpId });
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
    const nameOf = (appliance: string) =>
      latest.current.registry.get(appliance)?.name ??
      nativeHomeDevice()
        .own.list()
        .find((b) => b.box === appliance)?.name;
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
