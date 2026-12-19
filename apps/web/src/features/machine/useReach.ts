/**
 * How this Whombat is reached (`reach.get`, 4.4; Whombat docs/decisions/whombat-link.md): Link, its own address and
 * Tailscale, asked again every few seconds while Link starts (the person confirms the code elsewhere), with turning
 * Link on and off, the owner's Open from anywhere (`ownAddress.reach.set`) and Old address (`ownAddress.closed.set`).
 * `undefined` while asked the first time; `null` on a box before Link (`unknown_op`) or one that couldn't say.
 */
import {
  linkPollMs,
  readReach,
  setOldAddressClosed,
  setOpenFromAnywhere,
  whombatLinkErrorText,
} from '@whombat/client/managed';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import type { ReachGetOutput } from '@whombat/protocol/session';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface Reach {
  reach: ReachGetOutput | null | undefined;
  busy: 'on' | 'off' | null;
  error: string | null;
  turnOn: () => Promise<void>;
  turnOff: () => Promise<boolean>;
  /** The owner's choices for email through Whombat Link (4.15): whether it saved. */
  setMail: (change: { offline?: boolean; notifications?: boolean }) => Promise<boolean>;
  /** Open from anywhere, on or off: whether the box has it so (read again when the answer was lost on the way). */
  setOpen: (on: boolean) => Promise<boolean>;
  /** Open from anywhere is being changed. */
  openBusy: boolean;
  /** Closes the old address or opens it again: whether the box has it so (read again when the answer was lost). */
  setClosed: (closed: boolean) => Promise<boolean>;
  /** Old address is being changed. */
  closedBusy: boolean;
  reload: () => void;
}

export function useReach(session: ApplianceSession | null | undefined): Reach {
  const [reach, setReach] = useState<ReachGetOutput | null | undefined>(undefined);
  const [asked, setAsked] = useState(0);
  const [settled, setSettled] = useState(0);
  const [busy, setBusy] = useState<'on' | 'off' | null>(null);
  const [openBusy, setOpenBusy] = useState(false);
  const [closedBusy, setClosedBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` asks again.
  useEffect(() => {
    if (!session) return;
    let live = true;
    const seq = ++reqSeqRef.current;
    readReach(session)
      .then(
        (r) => live && reqSeqRef.current === seq && setReach(r),
        // A blip keeps what was shown; nothing shown yet reads as “can't say”.
        () => live && reqSeqRef.current === seq && setReach((prev) => prev ?? null),
      )
      .finally(() => {
        if (live) setSettled((n) => n + 1);
      });
    return () => {
      live = false;
    };
  }, [session, asked]);

  const poll = linkPollMs(reach?.link);
  // biome-ignore lint/correctness/useExhaustiveDependencies: schedule the next poll after every settled read (including errors) while Link starts.
  useEffect(() => {
    if (!poll) return;
    const t = setTimeout(() => setAsked((n) => n + 1), poll);
    return () => clearTimeout(t);
  }, [poll, reach, settled]);

  const turn = useCallback(
    async (on: boolean): Promise<boolean> => {
      if (!session) return false;
      const seq = ++reqSeqRef.current;
      setBusy(on ? 'on' : 'off');
      setError(null);
      try {
        const out = on ? await sessionOps.linkOn(session) : await sessionOps.linkOff(session);
        if (reqSeqRef.current === seq) setReach((r) => (r ? { ...r, link: out.link } : r));
        return true;
      } catch (e) {
        setError(whombatLinkErrorText(e));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [session],
  );

  const setMail = useCallback(
    async (change: { offline?: boolean; notifications?: boolean }): Promise<boolean> => {
      if (!session) return false;
      const seq = ++reqSeqRef.current;
      try {
        const out = await sessionOps.linkMailSet(session, change);
        if (reqSeqRef.current === seq) setReach((r) => (r ? { ...r, link: out.link } : r));
        return true;
      } catch {
        return false;
      }
    },
    [session],
  );

  const setOpen = useCallback(
    async (on: boolean): Promise<boolean> => {
      if (!session) return false;
      const seq = ++reqSeqRef.current;
      setOpenBusy(true);
      try {
        const own = await setOpenFromAnywhere(session, on);
        if (own && reqSeqRef.current === seq) setReach((r) => (r ? { ...r, ownAddress: own } : r));
        return own !== null;
      } finally {
        setOpenBusy(false);
      }
    },
    [session],
  );

  const setClosed = useCallback(
    async (closed: boolean): Promise<boolean> => {
      if (!session) return false;
      const seq = ++reqSeqRef.current;
      setClosedBusy(true);
      try {
        const own = await setOldAddressClosed(session, closed);
        if (own && reqSeqRef.current === seq) setReach((r) => (r ? { ...r, ownAddress: own } : r));
        return own !== null;
      } finally {
        setClosedBusy(false);
      }
    },
    [session],
  );

  return {
    reach,
    busy,
    error,
    setMail,
    setOpen,
    openBusy,
    setClosed,
    closedBusy,
    turnOn: async () => {
      await turn(true);
    },
    turnOff: () => turn(false),
    reload: () => setAsked((n) => n + 1),
  };
}

/** The clock, once a second while `on` (a code's time left). */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
