/**
 * Your passkey in the Whombat Home app (docs/decisions/product-apps.md, docs/decisions/home.md “Your passkey on a Home
 * box”): one touch through control lets this phone in at the homes of the person's list and nowhere else. The touch
 * names the phone's own Home key, every home is opened over a Home session with it, and no Whombat is ever asked: a box
 * the list names that isn't a home is left closed (and kept in the list), so the Home app has no session with any
 * Whombat. The whole signed list is kept, so a later link from either app still names every box. Pure: the hook is
 * `YourPasskeySignInHome.tsx`.
 */
import {
  PasskeyCancelled,
  PasskeyError,
  type PersonalPasskeyListStore,
  type PersonalSignIn,
  type PersonalSignInDeps,
  type PersonalSignInOutcome,
  type PersonalSignInScope,
  personalPasskeyNoneHere,
  signInWithPersonalPasskey,
} from '@whombat/client/managed';
import { type EndpointPlatform, HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID } from '@whombat/protocol/session';
import type { HomeDevice } from '../homeBoxApp/device';
import { phoneHomeSignIn } from '../homeBoxApp/personalSignIn';
import { mobileTranslator } from '../i18n/translate';
import { type PersonalOutcomeRow, personalOutcomeRows } from './yourPasskey';

/** The Home app opens homes only: the list's Whombats stay closed here, and in the list. */
export const HOME_SIGN_IN_SCOPE: PersonalSignInScope = Object.freeze({ app: 'home' });

export type HomePasskeyRpId = typeof HOSTED_APP_RP_ID | typeof PERSONAL_PASSKEY_RP_ID;

/** The Home app asks no Whombat to let it in: an enrolment it is offered anyway is refused before it starts. */
function noWhombat(): Promise<never> {
  return Promise.reject(new PasskeyError('unsupported'));
}

export interface HomePasskeySignInInput {
  control: PersonalSignInDeps['control'];
  /** This phone's Home stores, key and passkeys (`nativeHomeDevice()`). */
  device: Pick<
    HomeDevice,
    'own' | 'identity' | 'appVersion' | 'phoneName' | 'webSocket' | 'relaySocket' | 'crypto' | 'passkeys'
  >;
  /** This phone's platform, as the homes list it. */
  platform: EndpointPlatform;
  locale: string;
  onStep?: (step: 'signing_in' | 'opening') => void;
}

/**
 * One touch under `rpId`: control's challenge for this phone's Home key, the list it answers checked with the touch,
 * then each home of it over a Home session (a home that lets the phone in joins its own Home list). Throws
 * (`PasskeyCancelled`, `PasskeyError`, `ControlError`) only before anything was let in.
 */
export async function signInHomesWithPasskeyAt(
  input: HomePasskeySignInInput,
  rpId: HomePasskeyRpId,
): Promise<PersonalSignIn> {
  const passkeys = input.device.passkeys;
  if (!passkeys) throw new PasskeyError('unsupported');
  const identity = await input.device.identity.get();
  const home = await phoneHomeSignIn(input.device, identity, input.locale);
  const result = await signInWithPersonalPasskey(
    {
      control: input.control,
      platform: passkeys.platform,
      endpoint: {
        peerId: identity.peerId,
        label: input.device.phoneName(input.locale),
        platform: input.platform,
      },
      openEnroll: noWhombat,
      home,
      scope: HOME_SIGN_IN_SCOPE,
      ...(input.onStep && { onStep: (step: 'signing_in' | 'opening') => input.onStep?.(step) }),
    },
    { rpId },
  );
  keepHomeSignIn(passkeys.list, result);
  return { ...result, outcomes: homeOutcomes(result.outcomes) };
}

/** One touch updates a list saved before sign-in supplied names. An empty scope never enrols a device. */
export async function refreshWhombatNames(input: HomePasskeySignInInput, signal: AbortSignal) {
  const { device } = input;
  const passkeys = device.passkeys;
  const before = passkeys?.list.get()?.record;
  if (!passkeys || !before) throw new PasskeyError('unsupported');
  const identity = await device.identity.get();
  const { result } = await withHomePasskeyRp((rpId) =>
    signInWithPersonalPasskey(
      {
        control: input.control,
        platform: passkeys.platform,
        endpoint: {
          peerId: identity.peerId,
          label: device.phoneName(input.locale),
          platform: input.platform,
        },
        scope: { app: 'home', only: [] },
        openEnroll: noWhombat,
      },
      { rpId, allowCredentialIds: [before.credentialId], signal },
    ),
  );
  const current = passkeys.list.get()?.record;
  if (
    signal.aborted ||
    !current ||
    current.credentialId !== before.credentialId ||
    current.userHandle !== before.userHandle
  )
    throw new PasskeyCancelled();
  const { record, names } = result.list;
  if (
    record.credentialId !== before.credentialId ||
    record.userHandle !== before.userHandle ||
    record.revision < current.revision ||
    !names
  )
    throw new PasskeyError('options_mismatch');
  passkeys.list.put(result.list);
  if (!passkeys.list.get()?.names) throw new PasskeyError('unreachable');
}

/**
 * The sign-in the Home app's button runs: `app.whombat.com` first, and `whombat.app` once only when this phone has no
 * passkey of the person's there (one made before the move). A dismissed prompt stays dismissed.
 */
export async function signInHomesWithPasskey(input: HomePasskeySignInInput): Promise<{
  result: PersonalSignIn;
  rpId: HomePasskeyRpId;
}> {
  return withHomePasskeyRp((rpId) => signInHomesWithPasskeyAt(input, rpId), { probeOnDismiss: true });
}

export async function withHomePasskeyRp(
  run: (rpId: HomePasskeyRpId) => Promise<PersonalSignIn>,
  options?: { probeOnDismiss: boolean },
): Promise<{ result: PersonalSignIn; rpId: HomePasskeyRpId }> {
  try {
    return { result: await run(HOSTED_APP_RP_ID), rpId: HOSTED_APP_RP_ID };
  } catch (error) {
    // Home sign-in also checks for an older passkey on ambiguous Android dismissals. A picker tap stops here.
    if (error instanceof PasskeyCancelled && !options?.probeOnDismiss) throw error;
    if (!personalPasskeyNoneHere(error)) throw error;
    try {
      return {
        result: await run(PERSONAL_PASSKEY_RP_ID),
        rpId: PERSONAL_PASSKEY_RP_ID,
      };
    } catch (fallbackError) {
      // On Android a dismissed `app.whombat.com` prompt can probe `whombat.app` and find none: keep it a dismissal.
      if (
        error instanceof PasskeyCancelled &&
        fallbackError instanceof PasskeyError &&
        fallbackError.code === 'none'
      )
        throw error;
      throw fallbackError;
    }
  }
}

/**
 * Keeps what the sign-in answered: the whole signed list, every box of it and the hints of which are homes, never cut
 * down to the homes this app opens. The homes that let the phone in are in its own Home list already.
 */
export function keepHomeSignIn(
  list: Pick<PersonalPasskeyListStore, 'put'>,
  result: Pick<PersonalSignIn, 'list'>,
) {
  list.put(result.list);
}

/** The sign-in's homes: only those, whatever else an answer carries. */
export function homeOutcomes<T extends Pick<PersonalSignInOutcome, 'homeBox'>>(outcomes: readonly T[]): T[] {
  return outcomes.filter((o) => o.homeBox === true);
}

/** The home to open after a sign-in: the first of the list that let this phone in; null when none did. */
export function homeToOpen(
  outcomes: readonly Pick<PersonalSignInOutcome, 'appliance' | 'kind'>[],
): string | null {
  return outcomes.find((o) => o.kind === 'open')?.appliance ?? null;
}

/** Whether the result screen is worth showing: a home didn't open, or the list names none. */
export function homeSignInNeedsResult(outcomes: readonly Pick<PersonalSignInOutcome, 'kind'>[]): boolean {
  return outcomes.length === 0 || outcomes.some((o) => o.kind !== 'open');
}

/** The Home app's words for a sign-in with your passkey. */
export function homeSignInText(locale?: string | null) {
  const { t, tp } = mobileTranslator(locale);
  return {
    opening: t('homeSignIn.opening'),
    doneTitle: t('homeSignIn.doneTitle'),
    opened: (count: number) => tp('homeSignIn.opened', count),
    noneTitle: t('homeSignIn.noneTitle'),
    noneText: t('homeSignIn.noneText'),
    noHomeTitle: t('homeSignIn.noHomeTitle'),
    noHomeText: t('homeSignIn.noHomeText'),
    unnamed: t('homeSignIn.unnamed'),
  } as const;
}

/** The result screen's title and line: how many homes opened, none, or that the passkey names no home yet. */
export function homeSignInSummary(
  outcomes: readonly Pick<PersonalSignInOutcome, 'kind'>[],
  locale?: string | null,
): { title: string; text: string; opened: number } {
  const w = homeSignInText(locale);
  const opened = outcomes.filter((o) => o.kind === 'open').length;
  if (outcomes.length === 0) return { title: w.noHomeTitle, text: w.noHomeText, opened };
  if (opened === 0) return { title: w.noneTitle, text: w.noneText, opened };
  return { title: w.doneTitle, text: w.opened(opened), opened };
}

/**
 * One row per home tried, in the list's order: its name as it said it, else the one this phone keeps, else “A Whombat
 * Home” (never its address or key), and what happened there.
 */
export function homeOutcomeRows(
  outcomes: readonly (Pick<PersonalSignInOutcome, 'appliance' | 'host' | 'kind'> & {
    homeName?: string | null;
  })[],
  nameOf: (box: string) => string | null | undefined,
  locale?: string | null,
): PersonalOutcomeRow[] {
  const unnamed = homeSignInText(locale).unnamed;
  return personalOutcomeRows(outcomes, (box) => nameOf(box) || unnamed, locale);
}
