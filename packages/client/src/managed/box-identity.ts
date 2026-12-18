/**
 * Who a box the account linked is, for the hosted claim and sign-in at app.whombat.com (Whombat open-route.md ORT-10):
 * control's `LinkedBox.peerId` names its PeerId, so the app pins it and reaches the box through the relay by it (the open
 * route). Only when control leaves it out (an older control, or a box it has none for) does the app ask the box's own
 * address who it is (`GET https://<host>/v1/direct`, which the door answers for app.whombat.com).
 */
import { DIRECT_PATH, DirectIdentity } from '@whombat/protocol/direct';
import { PeerIdString } from '@whombat/protocol/session';
import type { LinkAccount, LinkedBox } from './control';
import { isOwnAddressHost } from './own-address';

export interface LinkedBoxIdentityInput {
  /** The box's control device id (`wb-…`), when known; else it is matched by `host`. */
  device?: string | null;
  /** The box's own-address host (`<name>.whombat.app`), for the match and the fallback. */
  host?: string | null;
  /** Control's account with its linked boxes; absent without a Link account. */
  linkAccount?: (() => Promise<LinkAccount>) | undefined;
  /** An account already read (the caller's), instead of reading it again. */
  account?: LinkAccount | null;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

export interface LinkedBoxIdentity {
  peerId: string;
  /** Where the PeerId came from: control's list, or the box's own address. */
  from: 'control' | 'address';
  /** The account's record of the box, when control has it. */
  box: LinkedBox | null;
}

/** The account's record of a box: by device id, else by its own address. */
export function linkedBoxOf(
  account: Pick<LinkAccount, 'boxes'> | null | undefined,
  match: { device?: string | null; host?: string | null; peerId?: string | null },
): LinkedBox | null {
  const host = match.host?.trim().toLowerCase() || null;
  return (
    account?.boxes.find(
      (b) =>
        (match.device && b.device === match.device) ||
        (match.peerId && b.peerId === match.peerId) ||
        (host !== null && b.host?.trim().toLowerCase() === host),
    ) ?? null
  );
}

/**
 * The box's PeerId: control's (`LinkedBox.peerId`), else the one its own address says. Null when neither says one (no
 * Link account and no address, or nothing answered).
 */
export async function linkedBoxIdentity(input: LinkedBoxIdentityInput): Promise<LinkedBoxIdentity | null> {
  let account = input.account ?? null;
  if (!account && input.linkAccount) {
    try {
      account = await input.linkAccount();
    } catch {
      // Not signed in, or control didn't answer: the address may still say.
    }
  }
  const box = linkedBoxOf(account, input);
  if (box?.peerId && PeerIdString.safeParse(box.peerId).success)
    return { peerId: box.peerId, from: 'control', box };
  const host = (input.host ?? box?.host)?.trim().toLowerCase();
  if (!host || !isOwnAddressHost(host)) return null;
  const get = input.fetch ?? ((url, init) => fetch(url, init));
  try {
    const res = await get(`https://${host}${DIRECT_PATH}`, { mode: 'cors', credentials: 'omit' });
    if (!res.ok) return null;
    const parsed = DirectIdentity.safeParse(await res.json());
    return parsed.success ? { peerId: parsed.data.appliance, from: 'address', box } : null;
  } catch {
    return null;
  }
}
