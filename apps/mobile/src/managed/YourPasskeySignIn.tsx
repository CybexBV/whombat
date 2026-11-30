/**
 * “Sign in with your passkey” on the phone (Whombat docs/decisions/one-passkey.md): one touch through control lets this
 * phone in at every Whombat of the person's list, kept with the Whombats it joined, and opens one; it says per Whombat
 * what didn't open. It signs in to no account. When the person picked none of theirs, or theirs can't sign in here yet,
 * the account's older passkey is asked next.
 */
import {
  type ApplianceRegistry,
  holdBackupKey,
  PasskeyCancelled,
  PasskeyError,
  type PersonalSignIn,
  personalPasskeyNoneHere,
  signInWithPersonalPasskey,
} from '@whombat/client/managed';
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
} from './yourPasskey';

/** How long one Whombat of the list may take to answer before it reads as not reached. */
const PERSONAL_OPEN_DEADLINE_MS = 15_000;

/**
 * The shared flow with this phone's key and label: each Whombat of the signed list is reached at its own address
 * (control's hint, else the one this phone kept) over an enrollment session pinned to the list's PeerId, straight to
 * the box as for a Whombat joined without an account. One this phone is let in at already isn't asked again.
 */
function phonePersonalSignIn(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  registry: ApplianceRegistry,
  onStep: (step: 'signing_in' | 'opening') => void,
  locale?: string | null,
): Promise<PersonalSignIn> {
  if (!PASSKEYS) return Promise.reject(new PasskeyError('unsupported'));
  return signInWithPersonalPasskey({
    control: env.control,
    platform: PASSKEYS,
    endpoint: { peerId: keyPair.peerId, label: phoneLabel(locale), platform: PHONE_PLATFORM },
    openEnroll: async ({ appliance, host }) => {
      const known = registry.get(appliance);
      if (known?.enrolled && known.peerId === appliance) return null;
      const ways = enrollWaysFor(host, known);
      if (!ways) throw new PasskeyError('unreachable');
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
    },
    onStep: (step) => onStep(step),
  });
}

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
  /** The account's older passkey, asked when the person picked none of theirs or theirs can't sign in here yet. */
  fallback: () => Promise<void>;
  /** Opens a Whombat it let this phone in at. */
  onOpen: (device: string) => void;
}): YourPasskeySignIn {
  const { rawLocale } = useI18n();
  const latest = useRef(input);
  latest.current = input;
  const [step, setStep] = useState<'signing_in' | 'opening' | null>(null);
  const [done, setDone] = useState<{ result: PersonalSignIn; open: string | null } | null>(null);
  const enter = useCallback((device: string | null) => {
    setDone(null);
    if (device) latest.current.onOpen(device);
  }, []);
  // `again`: Try again on the result screen. The person used their passkey already, so a dismissed prompt keeps
  // them there instead of asking for the account's older passkey.
  const attempt = useCallback(
    async (again: boolean) => {
      const { env, keyPair, registry, fallback } = latest.current;
      if (!keyPair || keyPair === 'error') return;
      let result: PersonalSignIn;
      try {
        result = await phonePersonalSignIn(env, keyPair, registry, setStep, rawLocale);
      } catch (error) {
        if (again && error instanceof PasskeyCancelled) return;
        if (!again && personalPasskeyNoneHere(error)) return fallback().then(() => setDone(null));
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
      if (personalNeedsResult(result.outcomes)) setDone({ result, open: kept.open });
      else enter(kept.open);
    },
    [rawLocale, enter],
  );
  const run = useCallback(() => attempt(false), [attempt]);
  const runAgain = useCallback(() => attempt(true), [attempt]);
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
