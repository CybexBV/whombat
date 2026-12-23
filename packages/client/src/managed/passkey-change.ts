/**
 * A touch before the person's passkeys change (Whombat docs/decisions/passkeys.md PK-15), shared by web and phone. A
 * Whombat that has a passkey of theirs for app.whombat.com asks for one they have before another is added; a removal
 * confirmed with one leaves no wait before the next.
 *
 *   await touchBeforeAdding({ session, platform, appliance, endpoint, onPrompt });
 *   // …make or link the new passkey
 *
 *   const { removed, addFrom } = await removeWithTouch({ …, id, withoutTouch: () => window.confirm(…) });
 *
 * The challenge is computed here, from the Whombat this device pinned and this device's own key, and must be the one the
 * Whombat sent: no Whombat can get a touch meant for another one by handing this device that one's challenge. An older
 * Whombat knows nothing of this and asks nothing.
 */
import {
  type PasskeyChange,
  passkeyChangeChallengeBase64url,
  type WebAuthnRequestOptions,
} from '@whombat/protocol/session';
import { OperationError, bootSessionOps as sessionOps } from '../session/managed-ops-boot';
import type { ApplianceSession } from '../session/types';
import {
  canonicalAssertion,
  PasskeyError,
  type PasskeyPlatform,
  passkeyErrorOf,
  passkeyRemoveAtControl,
} from './passkeys';

/** The touch a Whombat wants before a change. */
export interface PasskeyTouchAsked {
  change: PasskeyChange;
  nonce: string;
  options: WebAuthnRequestOptions;
}

/** What a touch needs: the Whombat's session, its PeerId as this device pinned it, and this device's own key. */
export interface PasskeyTouchDeps {
  session: ApplianceSession;
  /** Null where passkeys don't work: no touch can be given here. */
  platform: Pick<PasskeyPlatform, 'get'> | null;
  appliance: string;
  /** This device's key's PeerId (the session's). Null on a device without one, which can give no touch. */
  endpoint: string | null;
  /** The device is about to ask for the touch. */
  onPrompt?: (() => void) | undefined;
}

/**
 * What a Whombat wants before `change`: a touch, or null for nothing. `PasskeyError('wait')` while the last passkey's
 * removal still holds a new one up, `PasskeyError('elsewhere')` when none of the person's passkeys works on this page.
 */
export async function askPasskeyChange(
  session: ApplianceSession,
  change: PasskeyChange,
  o?: { deadlineMs?: number },
): Promise<PasskeyTouchAsked | null> {
  let begun: Awaited<ReturnType<typeof sessionOps.passkeyConfirmBegin>>;
  try {
    begun = await sessionOps.passkeyConfirmBegin(session, change, o);
  } catch (error) {
    if (error instanceof OperationError && error.code === 'unknown_op') return null;
    throw error;
  }
  switch (begun.ask) {
    case 'nothing':
      return null;
    case 'elsewhere':
      throw new PasskeyError('elsewhere');
    case 'wait':
      throw new PasskeyError('wait', undefined, { until: begun.until });
    case 'touch':
      if (!begun.nonce || !begun.options) throw new PasskeyError('options_mismatch');
      return { change, nonce: begun.nonce, options: begun.options };
  }
}

/**
 * Gives the touch a Whombat asked for. `PasskeyError('required')` when none came (dismissed, not on this device, refused):
 * the change needs one, and its words say what to do about a lost passkey.
 */
export async function givePasskeyTouch(deps: PasskeyTouchDeps, asked: PasskeyTouchAsked): Promise<void> {
  const { change, nonce, options } = asked;
  const { platform, appliance, endpoint } = deps;
  if (!platform || !endpoint) throw new PasskeyError('required');
  const challenge = passkeyChangeChallengeBase64url({ nonce, appliance, endpoint, change });
  if (options.challenge !== challenge) throw new PasskeyError('options_mismatch');
  deps.onPrompt?.();
  try {
    const raw = await platform.get({
      challenge,
      rpId: options.rpId,
      allowCredentials: options.allowCredentials,
      userVerification: 'required',
      ...(options.timeout && { timeout: options.timeout }),
    });
    await sessionOps.passkeyConfirm(deps.session, { nonce, response: canonicalAssertion(raw) });
  } catch (error) {
    if (passkeyErrorOf(error) === 'unreachable') throw error;
    throw new PasskeyError('required', undefined, { cause: error });
  }
}

/**
 * The touch that comes before a passkey new to a Whombat, when it wants one. `linking`: the passkey about to be linked;
 * one that is there already adds nothing, so it needs no touch.
 */
export async function touchBeforeAdding(
  deps: PasskeyTouchDeps & { linking?: string | null; deadlineMs?: number },
): Promise<void> {
  const asked = await askPasskeyChange(
    deps.session,
    { do: 'add' },
    deps.deadlineMs !== undefined ? { deadlineMs: deps.deadlineMs } : undefined,
  );
  if (asked && !isThere(asked, deps.linking)) await givePasskeyTouch(deps, asked);
}

/** Whether the passkey about to be linked is one of those the Whombat has: linking it again adds nothing. */
export const isThere = (asked: PasskeyTouchAsked, linking: string | null | undefined): boolean =>
  !!linking && asked.options.allowCredentials.some((c) => c.id === linking);

/**
 * Removes one of the person's passkeys from a Whombat, with a touch first where that spares them the wait before the next
 * one. No touch here (dismissed, lost, another page, a challenge this device doesn't sign): `withoutTouch` asks whether to
 * go on, and says what it costs: removing is always possible. With `account`, control's own record of it goes too.
 */
export async function removeWithTouch(
  deps: PasskeyTouchDeps & {
    id: string;
    withoutTouch: () => boolean | Promise<boolean>;
    account?: Omit<Parameters<typeof passkeyRemoveAtControl>[0], 'appliance'>;
  },
): Promise<{ removed: boolean; addFrom: string | null }> {
  const change = { do: 'remove', id: deps.id } as const;
  try {
    const asked = await askPasskeyChange(deps.session, change);
    if (asked) await givePasskeyTouch(deps, asked);
  } catch (error) {
    if (!['required', 'elsewhere', 'options_mismatch'].includes(passkeyErrorOf(error) ?? '')) throw error;
    if (!(await deps.withoutTouch())) return { removed: false, addFrom: null };
  }
  const { addFrom } = await sessionOps.passkeyRemove(deps.session, deps.id);
  if (deps.account) await passkeyRemoveAtControl({ ...deps.account, appliance: deps.appliance });
  return { removed: true, addFrom: addFrom ?? null };
}
