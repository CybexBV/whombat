/**
 * Your passkey on the phone (Whombat docs/decisions/one-passkey.md, docs/app/decisions/one-passkey.md): what a sign-in with it
 * keeps (each Whombat of the signed list as a Whombat this phone joined, pinned from the list and reached at its own
 * address), how each Whombat's outcome reads, which Whombats this phone knows still lack it, where “Use your passkey
 * here too” was put off, and the phone's own words. The steps themselves are the shared client's
 * (`signInWithPersonalPasskey`, `setUpPersonalPasskeyHere`, `linkPersonalPasskey`). Pure: no React Native here.
 */
import { createClient } from '@whombat/client';
import {
  type ApplianceRegistry,
  type ControlApi,
  type KnownAppliance,
  operationReason,
  type PasskeyPlatform,
  type PersonalSignIn,
  type PersonalSignInOutcome,
  type PersonalSignInScope,
  PinConflictError,
  passkeyErrorOf,
  personalPasskeyNoneHere,
  personalPasskeyOpenedWords,
  personalPasskeyProblem,
  type SyncStorage,
  signInWithPersonalPasskey,
} from '@whombat/client/managed';
import { type ApplianceSession, OperationError } from '@whombat/client/session';
import {
  type EndpointPlatform,
  HOSTED_APP_RP_ID,
  PERSONAL_PASSKEY_RP_ID,
  type PersonalPasskeyList,
  personalPasskeyRpIdFor,
} from '@whombat/protocol/session';
import { mobileTranslator } from '../i18n/translate';
import { COMMUNITY_ORG } from './community';

/* Where a Whombat of the list answers ------------------------------------------------------------------------- */

/** `https://<host>/` when `host` is a Whombat's own address (the only place your passkey works), else null. */
export function ownAddressOf(host: string | null | undefined): string | null {
  const h = host?.trim().toLowerCase();
  return h && personalPasskeyRpIdFor(h) === PERSONAL_PASSKEY_RP_ID ? `https://${h}/` : null;
}

/** Whether your passkey can be used with a Whombat whose own address this phone kept (`https://name.whombat.app/`). */
export function personalPasskeyHere(ownAddress: string | null | undefined): boolean {
  return !!ownAddressOf(/^https:\/\/([^/:]+)\/?$/.exec(ownAddress ?? '')?.[1] ?? null);
}

/**
 * How the phone reaches a Whombat of the list to let itself in: at the own address control's hint names, else the one
 * this phone kept for it, and the direct ways it kept. Null when there is no way at all (it reads as not reached). The
 * PeerId is always the signed list's, whatever the hint says: a wrong hint can only fail.
 */
export function enrollWaysFor(
  host: string | null,
  known: Pick<KnownAppliance, 'ownAddress' | 'direct'> | null | undefined,
): { own: string | null; direct: KnownAppliance['direct'] } | null {
  const own = ownAddressOf(host) ?? known?.ownAddress ?? null;
  const direct = known?.direct ?? null;
  return own || direct ? { own, direct } : null;
}

/* What a sign-in keeps --------------------------------------------------------------------------------------- */

/** The Whombat app opens Whombats only (docs/decisions/product-apps.md): the list's homes stay closed, and in the list. */
export const WHOMBAT_SIGN_IN_SCOPE: PersonalSignInScope = Object.freeze({ app: 'whombat' });

/** The Whombats this phone was let in to itself: a hint from control can't make one of them read as a home. */
export function whombatPeersOf(registry: Pick<ApplianceRegistry, 'list'>): string[] {
  return registry
    .list()
    .filter((a) => a.enrolled)
    .map((a) => a.peerId);
}

/**
 * The sign-in's Whombats. A home among the outcomes (from a sign-in that wasn't scoped to this app) is the Home app's:
 * the Whombat app neither keeps nor shows it.
 */
export function whombatOutcomes<T extends Pick<PersonalSignInOutcome, 'homeBox'>>(
  outcomes: readonly T[],
): T[] {
  return outcomes.filter((o) => !o.homeBox);
}

/**
 * The record for a Whombat a sign-in with your passkey opened: kept with the Whombats this phone joined (by PeerId, no
 * account's directory), pinned from the signed list (`passkey`) unless an earlier pin of the same PeerId stays, let in,
 * dialed first at its own address. What the phone knew of it (its name, direct ways) stays.
 */
export function signedInRecord(
  outcome: Extract<PersonalSignInOutcome, { kind: 'open' }>,
  known: KnownAppliance | undefined,
): KnownAppliance {
  const own = ownAddressOf(outcome.host) ?? known?.ownAddress ?? null;
  const accountId = outcome.enrolled?.accountId ?? known?.accountId;
  return {
    device: outcome.appliance,
    orgId: COMMUNITY_ORG,
    name: known?.name ?? null,
    peerId: outcome.appliance,
    pinSource: known?.pinSource ?? 'passkey',
    enrolled: true,
    kitPending: false,
    ...(accountId && { accountId }),
    ...(known?.direct !== undefined && { direct: known.direct }),
    ...(own && { ownAddress: own }),
  };
}

/**
 * Keeps every Whombat the sign-in opened in `registry` (the phone's joined Whombats) and answers which ones, and the one
 * to open now: the one used last when it is among them, else the list's first. A Home box it opened is no Whombat: the
 * shared flow keeps it in the phone's own Home list, and it is answered apart (`homes`), to open when no Whombat did.
 */
export function keepSignedIn(
  registry: ApplianceRegistry,
  result: Pick<PersonalSignIn, 'outcomes'>,
): { opened: string[]; open: string | null; homes: string[] } {
  const opened: string[] = [];
  const homes: string[] = [];
  for (const outcome of result.outcomes) {
    if (outcome.kind !== 'open') continue;
    if (outcome.homeBox) {
      homes.push(outcome.appliance);
      continue;
    }
    try {
      registry.put(signedInRecord(outcome, registry.get(outcome.appliance)));
      opened.push(outcome.appliance);
    } catch (error) {
      // A record of this id pinned to another identity: a sign-in never changes a pin.
      if (!(error instanceof PinConflictError)) throw error;
    }
  }
  const last = registry.lastUsed();
  return { opened, open: last && opened.includes(last) ? last : (opened[0] ?? null), homes };
}

export interface RefreshAddressResult {
  /** True when the target Whombat's saved own address changed to a new host. */
  updated: boolean;
  /** The target Whombat's refreshed own address (`https://<host>/`), or null when unavailable. */
  address: string | null;
}

/**
 * Refreshes the saved own addresses of enrolled Whombats on the person's passkey list without signing out or leaving
 * the active screen. Tries `app.whombat.com` first and falls back to `whombat.app` for passkeys made before the move;
 * only updates already-enrolled records so unenrolled boxes are never marked enrolled.
 */
export async function refreshPersonalAddresses(input: {
  control: ControlApi;
  platform: PasskeyPlatform;
  endpoint: { peerId: string; label: string; platform: EndpointPlatform };
  registry: ApplianceRegistry;
  targetDevice: string;
  onList?: (list: PersonalPasskeyList) => void;
  onBackupKey?: (
    device: string,
    key: NonNullable<Extract<PersonalSignInOutcome, { kind: 'open' }>['backupKey']>,
  ) => void;
}): Promise<RefreshAddressResult> {
  const before = input.registry.get(input.targetDevice)?.ownAddress ?? null;
  const deps = {
    control: input.control,
    platform: input.platform,
    endpoint: input.endpoint,
    openEnroll: () => Promise.resolve(null),
  };
  let result: PersonalSignIn;
  try {
    result = await signInWithPersonalPasskey(deps, { rpId: HOSTED_APP_RP_ID });
  } catch (error) {
    if (!personalPasskeyNoneHere(error)) throw error;
    result = await signInWithPersonalPasskey(deps, { rpId: PERSONAL_PASSKEY_RP_ID });
  }
  input.onList?.(result.list);
  for (const outcome of result.outcomes) {
    if (outcome.kind !== 'open' || outcome.homeBox) continue;
    const known =
      input.registry.get(outcome.appliance) ??
      input.registry.list().find((k) => k.enrolled && k.peerId === outcome.appliance);
    if (!known?.enrolled || known.peerId !== outcome.appliance) continue;
    const own = ownAddressOf(outcome.host);
    if (own && own !== known.ownAddress) {
      input.registry.put({ ...known, ownAddress: own });
    }
    if (outcome.backupKey) input.onBackupKey?.(known.device, outcome.backupKey);
  }
  const after = input.registry.get(input.targetDevice)?.ownAddress ?? null;
  return { updated: after !== null && after !== before, address: after };
}

/* Their names ------------------------------------------------------------------------------------------------- */

/** The Whombat's own name, from its answer to who this phone is there (`me.get`); null when it doesn't say. */
async function nameThere(session: ApplianceSession): Promise<string | null> {
  const me = await createClient({ session }).me.get({ deadlineMs: 8_000 });
  return me.memberships[0]?.burrowName?.trim() || null;
}

/**
 * Names the Whombats this phone is let in at but never saw named (a sign-in with your passkey keeps them all before any
 * is opened): each is asked its own name, one at a time, and keeps it, so the switcher says it instead of a key. One
 * that doesn't answer stays unnamed and is asked again next time. Answers the devices named.
 */
export async function nameUnnamedWhombats(
  registry: ApplianceRegistry,
  connect: (device: string) => ApplianceSession | null,
  options: { except?: string | null; read?: (session: ApplianceSession) => Promise<string | null> } = {},
): Promise<string[]> {
  const read = options.read ?? nameThere;
  const named: string[] = [];
  const unnamed = registry.list().filter((k) => k.enrolled && !k.name && k.device !== options.except);
  for (const k of unnamed) {
    const session = connect(k.device);
    if (!session) continue;
    try {
      session.connect();
      const name = await read(session);
      const now = registry.get(k.device);
      if (name && now && !now.name) {
        registry.put({ ...now, name });
        named.push(k.device);
      }
    } catch {
      // Not reached now: asked again at the next start.
    } finally {
      session.close();
    }
  }
  return named;
}

/* How it went, per Whombat --------------------------------------------------------------------------------------- */

export type PersonalRowState = 'open' | 'offline' | 'refused' | 'failed';

export interface PersonalOutcomeRow {
  appliance: string;
  name: string;
  state: PersonalRowState;
  text: string;
}

/**
 * One row per box of the list, in its order: its name (a Home box's as it said it, else the one this phone keeps, else
 * its own address, else “A Whombat”) and what happened there in a few words.
 */
export function personalOutcomeRows(
  outcomes: readonly (Pick<PersonalSignInOutcome, 'appliance' | 'host' | 'kind'> & {
    homeName?: string | null;
  })[],
  nameOf: (appliance: string) => string | null | undefined,
  locale?: string | null,
): PersonalOutcomeRow[] {
  const w = yourPasskeyText(locale);
  return outcomes.map((o) => ({
    appliance: o.appliance,
    name: o.homeName || nameOf(o.appliance) || o.host || w.unnamed,
    state: o.kind,
    text: w.state[o.kind],
  }));
}

/** The result screen's title and line: how many opened, and what to do about the rest. */
export function personalSignInSummary(
  outcomes: readonly Pick<PersonalSignInOutcome, 'kind' | 'homeBox'>[],
  locale?: string | null,
): { title: string; text: string | null; opened: number } {
  const w = yourPasskeyText(locale);
  const opened = outcomes.filter((o) => o.kind === 'open').length;
  if (opened === 0) return { title: w.noneTitle, text: w.noneText, opened };
  return { title: w.doneTitle, text: personalPasskeyOpenedWords(outcomes, locale), opened };
}

/** Whether the result screen is worth showing: something didn't open. All open goes straight in. */
export function personalNeedsResult(outcomes: readonly Pick<PersonalSignInOutcome, 'kind'>[]): boolean {
  return outcomes.length === 0 || outcomes.some((o) => o.kind !== 'open');
}

/* What failed, in the phone's words ------------------------------------------------------------------------------- */

/** A failure of making, linking or signing in with your passkey on the phone; null when the prompt was dismissed. */
export function phonePersonalProblem(error: unknown, locale?: string | null): string | null {
  const w = yourPasskeyText(locale);
  if (error instanceof OperationError && operationReason(error) === 'own_address_unavailable')
    return w.noAddress;
  if (passkeyErrorOf(error) === 'unsupported') return w.unsupported;
  return personalPasskeyProblem(error, locale);
}

/* Which Whombats still lack it ---------------------------------------------------------------------------------- */

/**
 * The Whombats this phone is let in at that the list it keeps doesn't name, or whose link didn't go through
 * (`unlinked`), besides the one open here: “Use your passkey on all your Whombats” links them with one touch. None while
 * the phone keeps no list (set it up here first).
 */
export function missingPasskey<T extends Pick<KnownAppliance, 'device' | 'peerId' | 'enrolled'>>(
  known: readonly T[],
  list: PersonalPasskeyList | null,
  here: string,
  unlinked: readonly string[] = [],
): T[] {
  if (!list) return [];
  const has = new Set(list.record.appliances.filter((peer) => !unlinked.includes(peer)));
  const seen = new Set<string>();
  return known.filter((k) => {
    if (!k.enrolled || k.peerId === here || has.has(k.peerId) || seen.has(k.peerId)) return false;
    seen.add(k.peerId);
    return true;
  });
}

/* “Use your passkey here too”, put off ------------------------------------------------------------------------- */

const NUDGE_KEY = 'whombat:personal-passkey-nudge';

export interface PersonalNudgeMemory {
  /** Whether the line may show for this Whombat and this phone's key. */
  shows(device: string, endpoint: string): boolean;
  /** Not now (or done): not offered again for this Whombat and key. */
  later(device: string, endpoint: string): void;
}

/** Where Not now is remembered: the newest 100, per Whombat and phone key. Storage that fails shows the line. */
export function createPersonalNudgeMemory(
  storage: SyncStorage | (() => SyncStorage | null | undefined),
): PersonalNudgeMemory {
  const reach = () => (typeof storage === 'function' ? storage() : storage);
  const read = (): string[] => {
    try {
      const v = JSON.parse(reach()?.getItem(NUDGE_KEY) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  const key = (device: string, endpoint: string) => `${device}|${endpoint}`;
  return {
    shows: (device, endpoint) => !read().includes(key(device, endpoint)),
    later(device, endpoint) {
      try {
        const k = key(device, endpoint);
        reach()?.setItem(NUDGE_KEY, JSON.stringify([...read().filter((x) => x !== k), k].slice(-100)));
      } catch {
        // Not remembered: offered again next time.
      }
    },
  };
}

/* The phone's words (the shared client's `personalPasskeyWords` besides) ----------------------------------------- */

export function yourPasskeyText(locale?: string | null) {
  const { t } = mobileTranslator(locale);
  return {
    opening: t('yourPasskey.opening'),
    doneTitle: t('yourPasskey.doneTitle'),
    noneTitle: t('yourPasskey.noneTitle'),
    noneText: t('yourPasskey.noneText'),
    state: {
      open: t('yourPasskey.state.open'),
      offline: t('yourPasskey.state.offline'),
      refused: t('yourPasskey.state.refused'),
      failed: t('yourPasskey.state.failed'),
    } satisfies Record<PersonalRowState, string>,
    continue: t('yourPasskey.continue'),
    again: t('yourPasskey.again'),
    otherWay: t('yourPasskey.otherWay'),
    unnamed: t('yourPasskey.unnamed'),
    linkAll: t('yourPasskey.linkAll'),
    linkAllMeta: (names: readonly string[]) => t('yourPasskey.linkAllMeta', { names: names.join(', ') }),
    noAddress: t('yourPasskey.noAddress'),
    unsupported: t('yourPasskey.unsupported'),
  } as const;
}
