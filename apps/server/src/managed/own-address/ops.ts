/**
 * The own address's session ops (docs/decisions/own-address.md; contracts 4.3 `session/own-address.ts`):
 *
 * - `ownAddress.status {}` (any of the person's devices): the address, its certificate, the owner's switch and the
 *   certificate watch; null on a box without one.
 * - `ownAddress.reach.set {on}` (the person): Open from anywhere, in Network and access. Off, the box takes only the
 *   certificate authority's validations from the door, so renewals go on, and no open streams through the relay.
 * - `ownAddress.closed.set {closed}` (the person): Old address, in Network and access. Closed, browsers at the box's
 *   own address redirect to app.whombat.com, `/v1/direct` and WebSocket upgrades are refused, box-passkey joins stop,
 *   and screens and links stop naming the host, while the open route and certificate renewals keep running.
 * - `ownAddress.check {label}` and `ownAddress.rename {label}`: kept for apps that still offer to change the address's
 *   name. Names are no longer chosen or changed, so the box answers without asking control and changes nothing.
 *
 * An app before session minor 6 reads only the older three-word hosts: it gets no address rather than one it can't
 * parse (`older-apps.ts`).
 * - `account.link.lookup {code}` and `account.link {code}` (the person): linking the box to the person's Whombat account
 *   with the one-time code that account shows. The lookup names the account (“Link to <email>?”), the link ties them;
 *   both go to control through the manager, signed with the box's key. Control's refusals come back by their codes.
 */
import type {
  AccountLinkErrorCode,
  OwnAddressCheckOutput,
  OwnAddressClosedSetOutput,
  OwnAddressReachSetOutput,
  OwnAddressRenameOutput,
  OwnAddressStatusOutput,
} from '@whombat/protocol/session';
import { ACCOUNT_LINK_ERROR_CODES } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { applianceState } from '../../db/schema/index';
import { dbWrite } from '../../db/writes';
import { ApiError } from '../../lib/errors';
import type { SessionOpContext } from '../dispatcher';
import { ManagerCallError, managerUnreachable } from '../ports';
import { requireEnrolled, requirePerson } from '../trust';
import { ownAddressFor } from './older-apps';
import type { OwnAddressService } from './state';

const STATE_ID = 1;

/** What the person reads for each of control's refusals of a link code. */
const LINK_REFUSALS: Readonly<Record<AccountLinkErrorCode, { code: string; message: string }>> = {
  link_code_invalid: {
    code: 'not_found',
    message: 'That code doesn’t work. Check the code on your account’s page, or make a new one.',
  },
  link_code_expired: { code: 'expired', message: 'That code’s ten minutes are over. Make a new one.' },
  link_code_used: { code: 'conflict', message: 'That code was used already. Make a new one.' },
  link_other_account: { code: 'conflict', message: 'This Whombat is already linked to another account.' },
  link_devices_allowed: {
    code: 'not_allowed',
    message: 'Your plan has no room for another Whombat. Change your plan on your account’s page first.',
  },
  link_terms: {
    code: 'not_allowed',
    message: 'Accept the Whombat terms on your account’s page first, then try again.',
  },
  control_unreachable: {
    code: 'unavailable',
    message: 'Whombat can’t reach your account right now. Try again in a minute.',
  },
};

/** A manager or control refusal of `account.link*` as the session's error. */
export function linkRefusal(err: unknown): ApiError {
  let reason: AccountLinkErrorCode | null = null;
  if (err instanceof ManagerCallError) {
    if (managerUnreachable(err) && err.code !== 'control_refused') reason = 'control_unreachable';
    else {
      const text = `${err.code} ${err.message}`;
      reason = ACCOUNT_LINK_ERROR_CODES.find((c) => new RegExp(`\\b${c}\\b`).test(text)) ?? null;
    }
  }
  if (!reason) {
    if (err instanceof ApiError) return err;
    return new ApiError('unavailable', LINK_REFUSALS.control_unreachable.message, {
      details: { code: 'control_unreachable' },
    });
  }
  const refusal = LINK_REFUSALS[reason];
  return new ApiError(refusal.code as never, refusal.message, { details: { code: reason } });
}

/**
 * The refusal of a rename. Its code is the one an app that still offers Change reads as “That name isn’t available.”,
 * which is true of every name now; the words say why for whoever reads them (the assistant).
 */
function renameRefused(): ApiError {
  return new ApiError('not_allowed', 'A Whombat’s address can’t be changed any more.', {
    details: { code: 'label_reserved' },
  });
}

/** An app that can't read this box's address never had its switch to press (`older-apps.ts`). */
function unreadable(): ApiError {
  return new ApiError('unavailable', 'This Whombat can’t change its address yet.', {
    details: { code: 'own_address_unavailable' },
  });
}

function own(c: SessionOpContext): OwnAddressService {
  const service = c.ownAddress;
  if (!service?.hasAddress())
    throw new ApiError('unavailable', 'This Whombat has no address of its own yet.', {
      details: { code: 'own_address_unavailable' },
    });
  return service;
}

const iso = (epochSeconds: number) => new Date(epochSeconds * 1000).toISOString();

export const OWN_ADDRESS_SESSION_HANDLERS = {
  'ownAddress.status': async (c: SessionOpContext): Promise<z.input<typeof OwnAddressStatusOutput>> => {
    requireEnrolled(c.principal);
    return { ownAddress: ownAddressFor((await c.ownAddress?.summary()) ?? null, c.principal.protocolMinor) };
  },
  'ownAddress.reach.set': async (
    c: SessionOpContext,
    input: { on: boolean },
  ): Promise<z.input<typeof OwnAddressReachSetOutput>> => {
    requirePerson(c.principal);
    const service = own(c);
    // An older app that can't read the address never had the switch to press.
    const before = ownAddressFor(await service.summary(), c.principal.protocolMinor);
    if (!before) throw unreadable();
    await service.setReach(input.on);
    return { ownAddress: ownAddressFor(await service.summary(), c.principal.protocolMinor) ?? before };
  },
  'ownAddress.closed.set': async (
    c: SessionOpContext,
    input: { closed: boolean },
  ): Promise<z.input<typeof OwnAddressClosedSetOutput>> => {
    requirePerson(c.principal);
    const service = own(c);
    const before = ownAddressFor(await service.summary(), c.principal.protocolMinor);
    if (!before) throw unreadable();
    await service.setClosed(input.closed);
    return { ownAddress: ownAddressFor(await service.summary(), c.principal.protocolMinor) ?? before };
  },
  // An app that still offers Change asks about each typed name: every one is unavailable, so its Change button stays
  // off. Control isn't asked.
  'ownAddress.check': async (
    c: SessionOpContext,
    input: { label: string },
  ): Promise<z.input<typeof OwnAddressCheckOutput>> => {
    requirePerson(c.principal);
    return { label: input.label, verdict: 'reserved' };
  },
  'ownAddress.rename': async (c: SessionOpContext): Promise<z.input<typeof OwnAddressRenameOutput>> => {
    requirePerson(c.principal);
    throw renameRefused();
  },
  'account.link.lookup': async (c: SessionOpContext, input: { code: string }) => {
    requirePerson(c.principal);
    const lookup = c.manager?.accountLinkLookup?.bind(c.manager);
    if (!lookup || c.trust.community)
      throw new ApiError('not_allowed', 'This Whombat isn’t linked to a Whombat account.');
    try {
      const found = await lookup({ code: input.code });
      return { email: found.email, expiresAt: iso(found.expiresAt) };
    } catch (err) {
      throw linkRefusal(err);
    }
  },
  'account.link': async (c: SessionOpContext, input: { code: string }) => {
    requirePerson(c.principal);
    const link = c.manager?.accountLink?.bind(c.manager);
    if (!link || c.trust.community)
      throw new ApiError('not_allowed', 'This Whombat isn’t linked to a Whombat account.');
    let linked: { email: string; linkedAt: number };
    try {
      linked = await link({ code: input.code });
    } catch (err) {
      throw linkRefusal(err);
    }
    const linkedAt = new Date(linked.linkedAt * 1000);
    await dbWrite(c.services.db, (w) =>
      w
        .update(applianceState)
        .set({ accountLinkedAt: linkedAt, accountLinkedEmail: linked.email, updatedAt: c.services.clock() })
        .where(eq(applianceState.id, STATE_ID)),
    );
    // Control keeps backup envelopes for this box's passkeys only once it is linked: declare them now.
    c.trust.boxPasskeys.declareSoon();
    return { email: linked.email, linkedAt: linkedAt.toISOString() };
  },
} as const;
