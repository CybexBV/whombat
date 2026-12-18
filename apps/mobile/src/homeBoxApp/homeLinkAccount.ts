/**
 * The person's Whombat Link as Whombat Home's own app uses it (docs/decisions/product-apps.md): the homes the account's
 * Link lists, next to the ones this phone keeps; an unclaimed one claimed at its own address with the six letters on
 * its screen; and a code of eight letters from a Home box's screen added to the account first. Only Home boxes: a
 * Whombat's code or row is the Whombat app's. Pure helpers and the list's loading; the screens draw them.
 */
import {
  type OwnHomeBox,
  ownHomeBoxOfLinked,
  ownLinkHostOf,
  parseHomeClaimUrl,
} from '@whombat/client/home-box-app';
import {
  type ControlApi,
  type LinkAccount,
  type LinkedBox,
  type LinkLookup,
  normalizeLinkCode,
  pollLinkAddress,
} from '@whombat/client/managed';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** An unclaimed Home box in the account's Link: claimed straight at its own address, with its claim secret. */
export interface HomeClaimTarget {
  /** Its device id in the account's Link. */
  device: string;
  /** Its own address (`<label>.whombat.app`). */
  host: string;
  /** The claim secret of its claim link (`https://<host>/c/<secret>`). */
  claim: string;
  /** Its content PeerId (from control or `#p=`), used to claim over the open route. */
  peerId?: string;
}

/** The claim of an unclaimed Home box, from the claim link control gave for it; null when the link isn't one. */
export function homeClaimTargetOf(input: {
  device: string;
  claimUrl: string | null | undefined;
  peerId?: string | null | undefined;
}): HomeClaimTarget | null {
  const parsed = parseHomeClaimUrl(input.claimUrl);
  if (!parsed) return null;
  const peerId = input.peerId ?? parsed.peerId;
  return {
    device: input.device,
    host: parsed.host,
    claim: parsed.claim,
    ...(peerId ? { peerId } : {}),
  };
}

/**
 * The account's Link as the first screen shows it: `none` without an account (or a control that has no Link), the
 * account's Link, or `error` when it couldn't be read (the phone's own homes still show).
 */
export type HomeLinkList = LinkAccount | 'none' | 'loading' | 'error';

/**
 * The account's Link while `control` is the signed-in account's (null: signed out). `account` names whose it is: another
 * account forgets the list it had. `reload` asks again and keeps what shows until the answer comes.
 */
export function useHomeLinkAccount(
  control: Pick<ControlApi, 'linkAccount'> | null,
  account: string | null = null,
): {
  list: HomeLinkList;
  reload: () => void;
  /** Takes what a change (Remove) answered, without asking again. */
  set: (account: LinkAccount) => void;
} {
  // The client is reused across sign-ins. Keep a distinct owner for every sign-in, even A → B → A.
  const owner = useMemo(() => ({ control, account }), [control, account]);
  const empty = control?.linkAccount ? 'loading' : 'none';
  const [record, setRecord] = useState<{ owner: typeof owner; list: HomeLinkList }>({ owner, list: empty });
  const [asked, setAsked] = useState(0);
  const latest = useRef(0);
  const current = useRef(owner);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each reload asks again without hiding this account's list.
  useEffect(() => {
    const n = ++latest.current;
    current.current = owner;
    setRecord((old) => (old.owner === owner ? old : { owner, list: empty }));
    const answer = owner.control?.linkAccount?.();
    if (!answer) return;
    void answer.then(
      (got) => {
        if (n === latest.current) setRecord({ owner, list: got });
      },
      () => {
        if (n !== latest.current) return;
        // A temporary failure can keep a previously loaded list for this account alone.
        setRecord((old) =>
          old.owner === owner && typeof old.list === 'object' ? old : { owner, list: 'error' },
        );
      },
    );
    return () => {
      latest.current++;
    };
  }, [owner, empty, asked]);
  const reload = useCallback(() => setAsked((n) => n + 1), []);
  const set = useCallback(
    (got: LinkAccount) => {
      if (current.current !== owner) return;
      latest.current++;
      setRecord({ owner, list: got });
    },
    [owner],
  );
  return { list: record.owner === owner ? record.list : empty, reload, set };
}

/** The account's Link from the list, or null while there is none to show. */
export function linkedOf(list: HomeLinkList): LinkAccount | null {
  return typeof list === 'object' ? list : null;
}

/** What a typed code is, before control is asked: a code of eight letters, or why not. */
export function homeLinkCodeOf(typed: string): { code: string } | { problem: 'badCode' } {
  const code = normalizeLinkCode(typed);
  return code ? { code } : { problem: 'badCode' };
}

/**
 * Whether the code's box is a Home box: only those go into the account from Home's app. Control names the kind; a code
 * without one is a Whombat's, as control's contract says.
 */
export function lookupIsHome(lookup: Pick<LinkLookup, 'kind'>): boolean {
  return lookup.kind === 'homebox';
}

/** Where adding a code ended: its claim, the account's list (it was set up already), or the wait ran out. */
export type HomeLinkAdded =
  | { kind: 'claim'; target: HomeClaimTarget }
  | { kind: 'listed' }
  | { kind: 'slow' };

/**
 * After the code's Home box joined the account's Link: waits until it has its own address and claim link, so the
 * person types only the six letters on its screen. A Home box set up already is in the person's list now.
 */
export async function waitForHomeClaim(input: {
  device: string;
  load: () => Promise<LinkAccount>;
  live?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<HomeLinkAdded | 'stopped'> {
  const got = await pollLinkAddress({
    device: input.device,
    load: input.load,
    ...(input.live && { live: input.live }),
    ...(input.sleep && { sleep: input.sleep }),
    ...(input.now && { now: input.now }),
  });
  if (got === 'stopped') return 'stopped';
  if (got === 'timeout') return { kind: 'slow' };
  const target = got.claim
    ? homeClaimTargetOf({ device: input.device, claimUrl: got.url, peerId: got.box.peerId })
    : null;
  if (target) return { kind: 'claim', target };
  return got.claim ? { kind: 'slow' } : { kind: 'listed' };
}

/**
 * The records of this phone's own list the account's Link names better: a home found by its address alone takes the
 * Link's device id, and a home whose own address changed takes the new one. Only the Link's homes; the rest stay.
 */
export function ownHomesFromLink(
  own: readonly OwnHomeBox[],
  boxes: readonly Pick<LinkedBox, 'kind' | 'device' | 'host'>[],
): OwnHomeBox[] {
  const updates: OwnHomeBox[] = [];
  for (const box of boxes) {
    if (box.kind !== 'homebox') continue;
    const rec = ownHomeBoxOfLinked(own, box);
    if (!rec) continue;
    const host = ownLinkHostOf(box.host);
    if (rec.device && (!host || rec.host === host)) continue;
    updates.push({ ...rec, device: box.device, ...(host ? { host } : {}) });
  }
  return updates;
}
