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
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import {
  HOSTED_APP_RP_ID,
  type PersonalPasskeyList,
  personalPasskeyRpIdFor,
} from '@whombat/protocol/session';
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

/** What every setup of your passkey here needs. */
interface SetupHere {
  session: ApplianceSession | null;
  /** The Whombat's PeerId as this page pinned it. */
  appliance: string;
  /** This browser's key's PeerId. */
  endpoint: string | null;
  onDone?: (way: 'linked' | 'made') => void;
}

/** The Whombat's own person: their backups armed, and the account at control told which passkey is theirs. */
export interface PersonSetupInput extends SetupHere {
  member?: false;
  armBackups: boolean;
  /** Whether the account already has a unified `app.whombat.com` passkey (`false`: start on make). */
  hasExistingKey?: boolean | null;
  /** Known `app.whombat.com` credential id to focus linking and block duplicates. */
  credentialId?: string | null;
  /** Control client, used to save the account's `yourKey` hint after creating/linking under `app.whombat.com`. */
  control?: Partial<Pick<ControlApi, 'session' | 'setYourKey'>> | null;
}

/**
 * A member of the Whombat: their own passkey and nothing of the person's (docs/decisions/one-passkey.md). The browser may be
 * the person's too, with their account signed in at control and their list kept here, so nothing at control is read or
 * written, no backups are armed, and the kept list is used or replaced only when the box names its passkey as this
 * member's.
 */
export interface MemberSetupInput extends SetupHere {
  member: true;
  armBackups?: never;
  hasExistingKey?: never;
  credentialId?: never;
  control?: never;
}

/** The account this session acts as on the Whombat. */
function accountOf(session: ApplianceSession): string | null {
  const s = typeof session.state === 'function' ? session.state() : null;
  return s?.status === 'open' ? (s.info.account?.id ?? null) : null;
}

/**
 * Sets your passkey up on this Whombat: the person's own passkey first (linked with one touch); a dismissed prompt,
 * none to pick or one that opens no Whombat turns the action into “Make my passkey”. A member's starts on “Make my
 * passkey” unless the list this browser keeps is of a passkey the box names as theirs, and “I already have a passkey”
 * still links the one they have (its list comes from the box then).
 */
export function usePersonalPasskeySetup(input: PersonSetupInput | MemberSetupInput): PersonalSetup {
  const { session, appliance, endpoint, onDone } = input;
  const member = input.member === true;
  // A member's setup takes nothing of the person's, whatever a caller hands it.
  const armBackups = member ? false : (input.armBackups ?? false);
  const hasExistingKey = member ? null : input.hasExistingKey;
  const credentialId = member ? null : input.credentialId;
  const control = member ? null : input.control;
  const userPicked = useRef(false);
  // Prefer linking the person's existing passkey unless we explicitly know the account has none yet, so a second
  // Whombat or fresh browser never silently creates a duplicate passkey. A member's waits on what the box says.
  const [way, setWay] = useState<'link' | 'make'>(() =>
    member || (hasExistingKey === false && !PERSONAL_LIST.get()) ? 'make' : 'link',
  );
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A member's passkeys as the box names them (null until it answered): the only ones whose kept list is theirs.
  const [own, setOwn] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!member || !session) return;
    let live = true;
    void sessionOps.passkeysList(session).then(
      (list) => {
        const me = accountOf(session);
        if (live) setOwn(new Set(list.passkeys.filter((p) => p.accountId === me).map((p) => p.id)));
      },
      () => live && setOwn(new Set()),
    );
    return () => {
      live = false;
    };
  }, [member, session]);
  const ownList = useCallback(
    (kept: PersonalPasskeyList | null) => (kept && own?.has(kept.record.credentialId) ? kept : null),
    [own],
  );
  useEffect(() => {
    if (userPicked.current || busy) return;
    if (member) {
      if (ownList(PERSONAL_LIST.get())) setWay('link');
    } else if (hasExistingKey === false && !PERSONAL_LIST.get()) setWay('make');
  }, [member, ownList, hasExistingKey, busy]);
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
      const kept = PERSONAL_LIST.get();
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
        // Making one takes no kept list. Linking does: one of another passkey than the touch names is ignored, and a
        // member's own (made on another Whombat, not linked here yet) still carries its Whombats.
        list: way === 'link' ? kept : member ? null : kept,
        way,
        onPrompt: (step) => setPrompt(PROMPTS[step]()),
      });
      // A member never replaces a kept list of another passkey: it may be the Whombat's person's.
      const now = PERSONAL_LIST.get();
      if (!member || !now || now.record.credentialId === done.list.record.credentialId) {
        PERSONAL_LIST.put(done.list, [{ appliance, kind: 'linked' }]);
      }
      if (member) setOwn((was) => new Set([...(was ?? []), done.list.record.credentialId]));
      if (control && pageRpId === HOSTED_APP_RP_ID && done.yourKeyBind) {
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
  }, [session, endpoint, appliance, armBackups, credentialId, control, member, way, onDone]);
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
