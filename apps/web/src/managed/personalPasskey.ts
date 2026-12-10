/**
 * Your passkey on a Whombat's own page (Whombat one-passkey.md; docs/app/decisions/one-passkey.md): the list this
 * browser keeps at this address, whether a page opened with `#passkey` asks for it at once, and the one way every screen
 * sets it up here: your passkey first, a new one only when the person picked none (OPK-04).
 */
import {
  bindYourKey,
  type ControlApi,
  createPersonalPasskeyListStore,
  type PersonalPasskeyStep,
  personalPasskeyProblem,
  personalSetupAfter,
  setUpPersonalPasskeyHere,
} from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { HOSTED_APP_RP_ID, personalPasskeyRpIdFor } from '@whombat/protocol/session';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PERSONAL_PASSKEY_TEXT } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import { browserLabel } from './keys';
import { PASSKEYS, webAuthnExists } from './passkeyEnv';

/** The list of Whombats this browser keeps at this address (local storage, reached when used). */
export const PERSONAL_LIST = createPersonalPasskeyListStore(() => window.localStorage);

/** Whether your passkey can be used on a page at `host`: `app.whombat.com` or a Whombat's own address, with WebAuthn. */
export function personalPasskeyHere(host: string | null | undefined): boolean {
  return personalPasskeyRpIdFor(host) !== null && webAuthnExists();
}

/** Whether new personal passkeys may be created on this page: only on `app.whombat.com` (never on box subdomains). */
export function canCreatePersonalPasskeyHere(host: string | null | undefined): boolean {
  return personalPasskeyRpIdFor(host) === HOSTED_APP_RP_ID && webAuthnExists();
}

/* `#passkey`: asked at once, once ------------------------------------------------------------------------------- */

let asked: boolean | null = null;

/**
 * Whether this page was opened with `#passkey` (“Open” on the account site or in the Whombats menu), read once per page
 * load and taken out of the address at once.
 */
export function takePasskeyAsk(): boolean {
  if (asked === null) {
    asked = window.location.hash === '#passkey';
    if (asked) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
  return asked;
}

/** The ask is spent: a later sign-in screen on this page waits for the person's tap. */
export function spendPasskeyAsk(): boolean {
  const was = asked === true;
  asked = false;
  return was;
}

/* Setting it up here ------------------------------------------------------------------------------------------- */

export interface PersonalSetup {
  /** `link`: add this Whombat to the person's existing passkey; `make`: create a new passkey. */
  way: 'link' | 'make';
  busy: boolean;
  /** What the device asks for while it works. */
  prompt: string | null;
  problem: string | null;
  /** Sets it up; true once it opens this Whombat. */
  run(): Promise<boolean>;
  /** Switch to using an existing passkey. */
  again(): void;
  /** Switch to creating a new passkey. */
  makeNew(): void;
}

const PROMPTS: Record<PersonalPasskeyStep, () => string> = {
  find: () => PERSONAL_PASSKEY_TEXT.prompts.find,
  create: () => PERSONAL_PASSKEY_TEXT.prompts.create,
  unlock: () => PERSONAL_PASSKEY_TEXT.prompts.unlock,
};

/**
 * Sets your passkey up on this Whombat: the person's own passkey first (linked with one touch); a dismissed prompt,
 * none to pick or one that opens no Whombat turns the action into “Make my passkey”. `armBackups` for the Whombat's own
 * person (never a member).
 */
export function usePersonalPasskeySetup(input: {
  session: ApplianceSession | null;
  /** The Whombat's PeerId as this page pinned it. */
  appliance: string;
  /** This browser's key's PeerId. */
  endpoint: string | null;
  armBackups: boolean;
  /** Whether the account already has a unified `app.whombat.com` passkey (`false`: start on make). */
  hasExistingKey?: boolean | null;
  /** Known `app.whombat.com` credential id to focus linking and block duplicates. */
  credentialId?: string | null;
  /** Control client, used to save the account's `yourKey` hint after creating/linking under `app.whombat.com`. */
  control?: Partial<Pick<ControlApi, 'session' | 'setYourKey'>> | null;
  onDone?: (way: 'linked' | 'made') => void;
}): PersonalSetup {
  const { session, appliance, endpoint, armBackups, hasExistingKey, credentialId, control, onDone } = input;
  const userPicked = useRef(false);
  // Prefer linking the person's existing passkey unless we explicitly know the account has none yet, so a second
  // Whombat or fresh browser never silently creates a duplicate passkey.
  const [way, setWay] = useState<'link' | 'make'>(() =>
    hasExistingKey === false && !PERSONAL_LIST.get() ? 'make' : 'link',
  );
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (userPicked.current || busy) return;
    if (hasExistingKey === false && !PERSONAL_LIST.get()) setWay('make');
  }, [hasExistingKey, busy]);
  const run = useCallback(async () => {
    if (!session || !endpoint) return false;
    setBusy(true);
    setProblem(null);
    try {
      const pageRpId =
        typeof window !== 'undefined'
          ? (personalPasskeyRpIdFor(window.location.hostname) ?? undefined)
          : undefined;
      const bindAccountId =
        control?.setYourKey && pageRpId === HOSTED_APP_RP_ID
          ? ((await control.session?.().catch(() => null))?.account.accountId ?? null)
          : null;
      const done = await setUpPersonalPasskeyHere({
        session,
        platform: PASSKEYS,
        appliance,
        endpoint,
        name: browserLabel(),
        armBackups,
        ...(pageRpId && { rpId: pageRpId }),
        ...(credentialId ? { credentialId, excludeCredentialIds: [credentialId] } : {}),
        ...(bindAccountId ? { bindAccountId } : {}),
        list: PERSONAL_LIST.get(),
        way,
        onPrompt: (step) => setPrompt(PROMPTS[step]()),
      });
      PERSONAL_LIST.put(done.list, [{ appliance, kind: 'linked' }]);
      if (pageRpId === HOSTED_APP_RP_ID && done.yourKeyBind) {
        void bindYourKey(control, done.yourKeyBind);
      }
      onDone?.(done.way);
      return true;
    } catch (error) {
      // No passkey picked, or one that opens nothing: making one is the way on.
      const locale = currentLocale();
      const next = personalSetupAfter(error, way, (e) => personalPasskeyProblem(e, locale), locale);
      setWay(next.way);
      setProblem(next.problem);
      return false;
    } finally {
      setBusy(false);
      setPrompt(null);
    }
  }, [session, endpoint, appliance, armBackups, credentialId, control, way, onDone]);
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
  return { way, busy, prompt, problem, run, again, makeNew };
}
