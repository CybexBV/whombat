/**
 * Passkeys in the fake world (passkeys.md AP-796): what control and the Whombat check, in the shapes they check it,
 * without the signature (the fake trusts the browser's authenticator, a CDP virtual one in the e2e suite). Both sides
 * read the client data (type and challenge) and the user handle; the Whombat also reads the backup-eligible flag of
 * the authenticator data a registration's JSON carries, for the PK-07 setting.
 */
import { base64urlDecode } from '@whombat/protocol';
import {
  HOSTED_APP_RP_ID,
  isPersonalPasskeyRpId,
  type OwnerPasskeyRecord,
  PASSKEY_WAIT_S,
  type PasskeyChange,
  type PasskeyConfirmBeginOutput,
  PERSONAL_PASSKEY_RP_ID,
  passkeyChangeChallengeBase64url,
} from '@whombat/protocol/session';

export interface FakeControlPasskey {
  id: string;
  name: string;
  appliance: string | null;
  owner?: OwnerPasskeyRecord;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface FakeWhombatPasskey {
  id: string;
  name: string;
  accountId: string;
  createdAt: string;
  lastUsedAt: string | null;
  synced: boolean;
  removed: boolean;
  ownerHandle?: string;
  publicKey?: string;
  /** A box passkey's RP ID, the box's own host (4.3). */
  rpId?: string;
}

/** `clientDataJSON` as the verifiers read it; null when it isn't one. */
export function clientData(b64: unknown): { type: string; challenge: string; origin: string } | null {
  if (typeof b64 !== 'string') return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(base64urlDecode(b64))) as Record<string, unknown>;
    return typeof v.type === 'string' && typeof v.challenge === 'string' && typeof v.origin === 'string'
      ? { type: v.type, challenge: v.challenge, origin: v.origin }
      : null;
  } catch {
    return null;
  }
}

/** The BE flag (backup eligible: the passkey can sync) of the authenticator data, when the JSON carries it. */
export function backupEligible(authenticatorData: unknown): boolean {
  if (typeof authenticatorData !== 'string') return false;
  try {
    const bytes = base64urlDecode(authenticatorData);
    return ((bytes[32] ?? 0) & 0x08) !== 0;
  } catch {
    return false;
  }
}

/** A passkey as `passkeys.list` lists it. */
export function passkeySummary(
  p: FakeWhombatPasskey,
  personName: string,
  current: boolean,
): Record<string, unknown> {
  return {
    id: p.id,
    name: p.name,
    accountId: p.accountId,
    personName,
    createdAt: p.createdAt,
    lastUsedAt: p.lastUsedAt,
    synced: p.synced,
    current,
    ...(p.ownerHandle && { ownerHandle: p.ownerHandle, publicKey: p.publicKey }),
    ...(p.rpId && { rpId: p.rpId }),
  };
}

/**
 * The RP ID a Whombat's `personalPasskey.begin` answers: the one the app asked for when it is one of your passkey's
 * (`app.whombat.com` from the hosted app), else `whombat.app`, as the real Whombat chooses it.
 */
export function personalRpIdOf(requested: unknown): string {
  return typeof requested === 'string' && isPersonalPasskeyRpId(requested)
    ? requested
    : PERSONAL_PASSKEY_RP_ID;
}

/** What the touch before a change reads and writes on a fake Whombat. */
interface PasskeysOf {
  passkeys?: FakeWhombatPasskey[];
  /** Account → until when it can add no passkey: its last one went without a touch. */
  passkeyWaits?: Record<string, string>;
}

const sameChange = (a: PasskeyChange, b: PasskeyChange) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The touch before a person's passkeys change (Whombat passkeys.md PK-15), as the real Whombat decides it: asked once the
 * account has a passkey for app.whombat.com, good for one change of one session, and a day's wait after the last one went
 * without it. Sessions are the callers' own keys.
 */
export function fakePasskeyChanges(newNonce: () => string) {
  /** Each session's begin, then the change its touch said yes to (`nonce` null). */
  const touches = new Map<string, { change: PasskeyChange; nonce: string | null }>();
  const hosted = (box: PasskeysOf, accountId: string) =>
    (box.passkeys ?? []).filter(
      (p) => p.accountId === accountId && !p.removed && (p.rpId ?? HOSTED_APP_RP_ID) === HOSTED_APP_RP_ID,
    );
  const waits = (box: PasskeysOf, accountId: string, now: string) => {
    const until = box.passkeyWaits?.[accountId];
    return until && until > now && !hosted(box, accountId).length ? until : null;
  };
  /** The session's yes for `change`, used up. */
  const take = (session: string, change: PasskeyChange) => {
    const yes = touches.get(session);
    touches.delete(session);
    return yes?.nonce === null && sameChange(yes.change, change);
  };
  return {
    waits,
    begin(
      box: PasskeysOf,
      session: string,
      by: { accountId: string; appliance: string; endpoint: string; change: PasskeyChange; now: string },
    ): PasskeyConfirmBeginOutput {
      const { accountId, change, now, ...sides } = by;
      const yes = touches.get(session);
      if (yes?.nonce === null && sameChange(yes.change, change))
        return { ask: 'nothing', nonce: null, options: null, until: null };
      const mine = hosted(box, accountId);
      const last = change.do === 'remove' && mine.length === 1 && mine[0]?.id === change.id;
      if (!(change.do === 'add' ? mine.length : last)) {
        const until = change.do === 'add' ? waits(box, accountId, now) : null;
        return { ask: until ? 'wait' : 'nothing', nonce: null, options: null, until };
      }
      const nonce = newNonce();
      touches.set(session, { change, nonce });
      return {
        ask: 'touch',
        nonce,
        until: null,
        options: {
          challenge: passkeyChangeChallengeBase64url({ nonce, ...sides, change }),
          rpId: HOSTED_APP_RP_ID,
          allowCredentials: mine.map((p) => ({ id: p.id, type: 'public-key' })),
          userVerification: 'required',
          timeout: 120_000,
        },
      };
    },
    /** `passkey.confirm`: whether the touch is one of the account's, for this session's begin. */
    confirm(
      box: PasskeysOf,
      session: string,
      by: { accountId: string; appliance: string; endpoint: string; now: string },
      input: { nonce: string; response: { id: string; response: { clientDataJSON: string } } },
    ): boolean {
      const begun = touches.get(session);
      touches.delete(session);
      const data = clientData(input.response.response.clientDataJSON);
      const { accountId, now, ...sides } = by;
      const passkey = hosted(box, accountId).find((p) => p.id === input.response.id);
      if (
        !begun?.nonce ||
        !passkey ||
        begun.nonce !== input.nonce ||
        data?.type !== 'webauthn.get' ||
        data.challenge !==
          passkeyChangeChallengeBase64url({ nonce: begun.nonce, ...sides, change: begun.change })
      )
        return false;
      passkey.lastUsedAt = now;
      touches.set(session, { change: begun.change, nonce: null });
      return true;
    },
    /** Why a passkey new to the account is refused now, the session's yes used up; null: it may be saved. */
    refusal(
      box: PasskeysOf,
      session: string,
      accountId: string,
      now: string,
    ): { code: 'passkey_required' } | { code: 'passkey_wait'; until: string } | null {
      if (take(session, { do: 'add' })) {
        delete box.passkeyWaits?.[accountId];
        return null;
      }
      if (hosted(box, accountId).length) return { code: 'passkey_required' };
      const until = waits(box, accountId, now);
      return until ? { code: 'passkey_wait', until } : null;
    },
    /** Before `passkey` goes: from when the next one can be added, when this makes the account wait. */
    removing(box: PasskeysOf, session: string, passkey: FakeWhombatPasskey, now: string): string | null {
      const yes = take(session, { do: 'remove', id: passkey.id });
      const mine = hosted(box, passkey.accountId);
      if (yes || mine.length !== 1 || mine[0]?.id !== passkey.id) return null;
      const until = new Date(Date.parse(now) + PASSKEY_WAIT_S * 1000).toISOString();
      box.passkeyWaits = { ...box.passkeyWaits, [passkey.accountId]: until };
      return until;
    },
  };
}
