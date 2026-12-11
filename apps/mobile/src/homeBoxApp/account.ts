/**
 * The person's Whombat account as a Home box's pages need it: to add the Home box's own Link to the account with the
 * code the Home box got for it (`OwnLink.pending`), as the account site's Link page does. Inside a Whombat it is the
 * account the phone is signed in to; in the Home-only pages the app gives it, or none when the phone has no account.
 * Also the pure line the own Link's part shows about it.
 */
import { homeSince } from '@whombat/client/home-box';
import { fillWords, homeBoxAppWords, type OwnLinkRead } from '@whombat/client/home-box-app';
import type { ControlApi, LinkAccount, LinkLookup } from '@whombat/client/managed';
import { createContext, useContext, useMemo } from 'react';
import { useManaged } from '../managed/context';

export interface HomeAccount {
  /** Which box a code belongs to, and the Subscription Terms version to accept (`link.lookup`). */
  lookup(code: string): Promise<LinkLookup>;
  /** Adds the code's box to the account's Link (`link.confirm`), with the terms the person ticked. */
  confirm(code: string, terms?: { version: string }): Promise<unknown>;
  /** The account's Link plan and control's offer, to say what one more box adds; absent on an older control. */
  plan?(): Promise<Pick<LinkAccount, 'plan' | 'offer'>>;
}

export const HomeAccountContext = createContext<HomeAccount | null>(null);

/** The account's calls from control's, or null where this control can't look up or confirm a code. */
export function homeAccountOf(
  control: Pick<ControlApi, 'linkLookup' | 'linkConfirm' | 'linkAccount'> | null | undefined,
): HomeAccount | null {
  const lookup = control?.linkLookup?.bind(control);
  const confirm = control?.linkConfirm?.bind(control);
  const plan = control?.linkAccount?.bind(control);
  if (!lookup || !confirm) return null;
  return { lookup, confirm: (code, terms) => confirm(code, terms), ...(plan && { plan }) };
}

/** The person's account here: the one the Home-only pages were given, else the open Whombat's. */
export function useHomeAccount(): HomeAccount | null {
  const given = useContext(HomeAccountContext);
  const control = useManaged()?.control ?? null;
  return useMemo(() => given ?? homeAccountOf(control), [given, control]);
}

export interface OwnLinkAccountView {
  /** The code to add the Home box to the account, while its Link waits for that; null otherwise. */
  pending: { code: string; until: string } | null;
  /** “Add to my account” is offered: there is a code, an account to add it to, and the phone may sign up for Link. */
  canAdd: boolean;
  /** Nothing brings the Home box its updates: its own Link is off and none of the person's Whombats carries it. */
  getUpdates: string | null;
}

/**
 * What the own Link's part says about the person's account. The code shows while the Home box waits for it; adding it
 * is offered only with an account and where the phone may sell Link (never on the iPhone). A Home box with no Whombat
 * carrying it gets its updates only through its own Link, so the part says to turn that on while it's off.
 */
export function ownLinkAccountView(
  read: OwnLinkRead | undefined,
  input: { carried: boolean; account: boolean; offerLink: boolean; locale?: string | null },
): OwnLinkAccountView {
  const w = homeBoxAppWords(input.locale).standalone.phone;
  const pending = read?.on && read.pending ? read.pending : null;
  return {
    pending: pending
      ? {
          code: pending.code,
          until: fillWords(w.pendingUntil, { time: homeSince(pending.expiresAt, { locale: input.locale }) }),
        }
      : null,
    canAdd: pending !== null && input.account && input.offerLink,
    getUpdates: read && !read.on && !input.carried ? w.getUpdates : null,
  };
}
