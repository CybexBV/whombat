/**
 * Your passkey on a Home box in React (Whombat docs/decisions/home.md, “Your passkey on a Home box”), the same on the
 * web and the phone: “Sign in with your passkey” on a Home box that doesn't know this device yet, at home without the
 * internet, and “Use your passkey here” after claiming or joining one.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SetYourKeyBody } from '../managed/control';
import { PasskeyCancelled, type PasskeyPlatform } from '../managed/passkeys';
import {
  type PersonalPasskeyListStore,
  type PersonalPasskeyStep,
  personalPasskeyNoneHere,
  personalPasskeyProblem,
  personalPasskeyWords,
  personalSetupAfter,
  setUpPersonalPasskeyOnHome,
} from '../managed/personal-passkeys';
import type { HomeConnection } from './connection';
import { HOME_PASSKEY_RP_ORDER, homePasskeyMaker } from './passkey';
import { fillWords, homeBoxAppWords } from './words';

export interface HomePasskeySignIn {
  busy: boolean;
  /** What went wrong, in a sentence; null when nothing did (or the person dismissed the prompt). */
  problem: string | null;
  /** One touch; true once the Home box let this device in. */
  run(): Promise<boolean>;
}

/**
 * “Sign in with your passkey” on a Home box that doesn't know this device yet: the Home box's own challenge, over the way
 * the connection reaches it (the home network works without the internet). `rpIds` in the order to look under.
 */
export function useHomePasskeySignIn(input: {
  connection: HomeConnection | null;
  platform: Pick<PasskeyPlatform, 'get'> | null;
  /** The home's name, for what it says. */
  home: string;
  rpIds?: readonly string[];
  locale?: string | null;
}): HomePasskeySignIn {
  const latest = useRef(input);
  latest.current = input;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = useCallback(async () => {
    const { connection, platform, home, rpIds, locale } = latest.current;
    if (!connection || !platform) return false;
    const w = homeBoxAppWords(locale);
    const maker = homePasskeyMaker(platform, rpIds ?? HOME_PASSKEY_RP_ORDER);
    setBusy(true);
    setProblem(null);
    try {
      const got = await connection.signInWithPasskey(maker.make);
      if (got === 'open') return true;
      const why = maker.problem();
      if (got === 'unknown_key') {
        // No passkey came: dismissed (said nowhere), none here, or the platform couldn't ask.
        if (why && !(why instanceof PasskeyCancelled))
          setProblem(
            personalPasskeyNoneHere(why)
              ? fillWords(w.passkey.none, { home })
              : personalPasskeyProblem(why, locale),
          );
        return false;
      }
      setProblem(
        got === 'passkey'
          ? fillWords(w.passkey.none, { home })
          : got === 'full'
            ? fillWords(w.session.full, { home })
            : got === 'unreachable'
              ? w.errors.unreachable
              : w.errors.failed,
      );
      return false;
    } catch (error) {
      setProblem(personalPasskeyProblem(error, locale));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, problem, run };
}

export interface HomePasskeySetup {
  /** `link`: add this Home box to the person's existing passkey; `make`: create a new passkey. */
  way: 'link' | 'make';
  busy: boolean;
  /** What the device asks for while it works. */
  prompt: string | null;
  problem: string | null;
  /** What it did, once done (“Your passkey opens Linden Lane now.”). */
  done: string | null;
  /** Sets it up; true once the passkey opens this Home box. */
  run(): Promise<boolean>;
  /** Switch to using an existing Whombat passkey. */
  again(): void;
  /** Switch to creating a new passkey. */
  makeNew(): void;
}

/**
 * “Use your passkey here” on a Home box (after claiming or joining it): the person's own passkey first, linked with one
 * touch; a dismissed prompt, none to pick or one that opens nothing turns the action into “Make my passkey”. The list
 * it ends with is kept on this device (`list`), so the next link needs no round to the account.
 */
export function useHomePasskeySetup(input: {
  connection: HomeConnection | null;
  platform: Pick<PasskeyPlatform, 'create' | 'get' | 'prf' | 'forget'> | null;
  /** The Home box's PeerId as this device pinned it. */
  box: string;
  home: string;
  /** This device's label (“Chrome on a Mac”), what the Home box names the passkey. */
  name: string;
  list: PersonalPasskeyListStore | null;
  rpId?: string;
  /** Whether the signed-in account already has an `app.whombat.com` personal passkey (false: start on make). */
  hasExistingKey?: boolean | null;
  /** Known `app.whombat.com` credential id to focus link or exclude duplicate creation. */
  credentialId?: string | null;
  /** Signed-in Control account ID for signing `PUT /v1/auth/your-key` proof before wiping the owner seed. */
  bindAccountId?: string | null;
  locale?: string | null;
  onDone?: (way: 'linked' | 'made', yourKeyBind?: SetYourKeyBody | null) => void;
}): HomePasskeySetup {
  const latest = useRef(input);
  latest.current = input;
  const userPicked = useRef(false);
  // Prefer linking an existing Whombat passkey unless we explicitly know the account has none yet, so a second box
  // or fresh browser never silently creates a duplicate passkey.
  const [way, setWay] = useState<'link' | 'make'>(() =>
    input.hasExistingKey === false && !input.list?.get() ? 'make' : 'link',
  );
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    if (userPicked.current || busy) return;
    if (input.hasExistingKey === false && !input.list?.get()) setWay('make');
  }, [input.hasExistingKey, input.list, busy]);
  const run = useCallback(async () => {
    const { connection, platform, box, home, name, list, rpId, credentialId, bindAccountId, locale, onDone } =
      latest.current;
    const session = connection?.session() ?? null;
    if (!session || !platform) return false;
    const prompts = personalPasskeyWords(locale).prompts;
    const w = homeBoxAppWords(locale).passkey;
    setBusy(true);
    setProblem(null);
    try {
      const got = await setUpPersonalPasskeyOnHome({
        home: session,
        platform,
        appliance: box,
        name,
        ...(rpId && { rpId }),
        ...(credentialId ? { credentialId, excludeCredentialIds: [credentialId] } : {}),
        ...(bindAccountId ? { bindAccountId } : {}),
        list: list?.get() ?? null,
        way,
        onPrompt: (step: PersonalPasskeyStep) => setPrompt(prompts[step]),
      });
      list?.put(got.list, [{ appliance: box, kind: 'linked' }]);
      setDone(fillWords(got.way === 'made' ? w.made : w.linked, { home }));
      onDone?.(got.way, got.yourKeyBind ?? null);
      return true;
    } catch (error) {
      const next = personalSetupAfter(error, way, (e) => personalPasskeyProblem(e, locale), locale);
      setWay(next.way);
      setProblem(next.problem);
      return false;
    } finally {
      setBusy(false);
      setPrompt(null);
    }
  }, [way]);
  const again = useCallback(() => {
    userPicked.current = true;
    setWay('link');
    setProblem(null);
  }, []);
  const makeNew = useCallback(() => {
    userPicked.current = true;
    setWay('make');
    setProblem(null);
  }, []);
  return { way, busy, prompt, problem, done, run, again, makeNew };
}
