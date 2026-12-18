/**
 * “Sign in with your passkey” in the Whombat Home app (docs/decisions/product-apps.md): one touch lets this phone in at
 * the homes of the person's list with its own Home key, keeps them in its own Home list and opens one; it says per home
 * what didn't open. It signs in to no account and asks no Whombat (`yourPasskeyHome.ts`). The Whombat app's sign-in is
 * `YourPasskeySignIn.tsx`; neither imports the other.
 */
import { type ControlApi, PasskeyCancelled } from '@whombat/client/managed';
import { type ReactElement, useCallback, useRef, useState } from 'react';
import type { HomeDevice } from '../homeBoxApp/device';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { useI18n } from '../i18n';
import { PHONE_PLATFORM } from './env';
import { YourPasskeyProgressScreen, YourPasskeyResultScreen } from './YourPasskeyScreens';
import {
  type HomePasskeyRpId,
  homeOutcomeRows,
  homeSignInNeedsResult,
  homeSignInSummary,
  homeSignInText,
  homeToOpen,
  signInHomesWithPasskey,
  signInHomesWithPasskeyAt,
} from './yourPasskeyHome';

export interface HomePasskeySignIn {
  /** One touch; rejects with the failure, which the button says (`phonePersonalProblem`). */
  run(): Promise<void>;
  /** What the app shows instead while it opens the homes, or when one didn't open; null otherwise. */
  screen: ReactElement | null;
}

type Done = {
  result: Awaited<ReturnType<typeof signInHomesWithPasskey>>['result'];
  open: string | null;
  rpId: HomePasskeyRpId;
};

export function useHomePasskeySignIn(input: {
  /** Control, which answers the challenge and the person's list. */
  env: { control: Pick<ControlApi, 'personalPasskeyOptions' | 'personalPasskeyVerify'> };
  /** Opens a home it let this phone in at. */
  onOpenHome: (box: string) => void;
  /** This phone's Home stores and key; the phone's own (`nativeHomeDevice()`) when left out. */
  device?: HomeDevice;
}): HomePasskeySignIn {
  const { rawLocale } = useI18n();
  const latest = useRef(input);
  latest.current = input;
  const [step, setStep] = useState<'signing_in' | 'opening' | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const enter = useCallback((open: string | null) => {
    setDone(null);
    if (open) latest.current.onOpenHome(open);
  }, []);
  // `again`: Try again on the result screen. The person used their passkey already, so a dismissed prompt keeps them
  // there, under the RP ID that worked.
  const attempt = useCallback(
    async (again: HomePasskeyRpId | null) => {
      const signIn = {
        control: latest.current.env.control,
        device: latest.current.device ?? nativeHomeDevice(),
        platform: PHONE_PLATFORM,
        locale: rawLocale ?? 'en',
        onStep: setStep,
      };
      let got: Done['result'];
      let rpId: HomePasskeyRpId;
      try {
        if (again) {
          got = await signInHomesWithPasskeyAt(signIn, again);
          rpId = again;
        } else ({ result: got, rpId } = await signInHomesWithPasskey(signIn));
      } catch (error) {
        if (again && error instanceof PasskeyCancelled) return;
        throw error;
      } finally {
        setStep(null);
      }
      const open = homeToOpen(got.outcomes);
      if (homeSignInNeedsResult(got.outcomes)) setDone({ result: got, open, rpId });
      else enter(open);
    },
    [rawLocale, enter],
  );
  const run = useCallback(() => attempt(null), [attempt]);
  const runAgain = useCallback(() => attempt(done?.rpId ?? null), [attempt, done?.rpId]);
  if (done) {
    const { result, open } = done;
    const summary = homeSignInSummary(result.outcomes, rawLocale);
    const own = (input.device ?? nativeHomeDevice()).own.list();
    const nameOf = (box: string) => own.find((b) => b.box === box)?.name;
    return {
      run,
      screen: (
        <YourPasskeyResultScreen
          title={summary.title}
          text={summary.text}
          rows={homeOutcomeRows(result.outcomes, nameOf, rawLocale)}
          onContinue={open ? () => enter(open) : null}
          onAgain={runAgain}
          onOtherWay={() => setDone(null)}
        />
      ),
    };
  }
  return {
    run,
    screen: step ? (
      <YourPasskeyProgressScreen step={step} opening={homeSignInText(rawLocale).opening} />
    ) : null,
  };
}
