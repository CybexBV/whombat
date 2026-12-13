/**
 * The owner's handover rehearsal and a room's line in React (docs/design-handoff/home-handover/): React DOM and React
 * Native alike, so the web and the phone behave the same.
 *
 * One request at a time, and only the newest answer counts: a press while another is on its way, an action the report
 * doesn't offer now, or a review that is out of date sends nothing. A step whose answer was lost is never sent again;
 * the page reads the rehearsal instead. Home refusing the person, or the session ending their access, drops the report
 * and the open review at once. A dropped connection only takes the actions away; when it opens again, the page reads
 * the rehearsal again before anything is offered.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  HANDOVER_STEP_OF,
  type HandoverAction,
  type HandoverGroupKey,
  type HandoverReport,
  type HandoverReview,
  type HandoverRoomNotice,
  type HomeHandoverRehearsal,
  handoverOffered,
  handoverReviewValid,
  parseHandoverReport,
} from './handover';

export type HandoverPage =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'invalid' }
  | { status: 'empty' }
  | { status: 'lost' }
  | { status: 'ready'; report: HandoverReport };

/**
 * How an action came out: `done`; `unresolved` (Check again found the same problem); `stale` (the report or the review
 * was out of date, nothing was sent or Home refused it); `refused` (access ended); `failed` (no answer: read again);
 * `ignored` (not offered now, or another request is on its way).
 */
export type HandoverOutcome = 'done' | 'unresolved' | 'stale' | 'refused' | 'failed' | 'ignored';

export interface HandoverRehearsalHandle {
  page: HandoverPage;
  /** The action on its way; the page offers nothing else until it answers. */
  busy: HandoverAction | null;
  /** The session is open, so actions may be offered. */
  online: boolean;
  /** Reads the rehearsal again, once. */
  retry: () => void;
  /** Asks for an offered action. Review handback's confirmation passes the review it confirms. */
  act: (
    action: HandoverAction,
    group: HandoverGroupKey,
    review?: HandoverReview | null,
  ) => Promise<HandoverOutcome>;
}

export interface HandoverSession {
  /** The session is open. */
  online: boolean;
  /** Home refused the person or the session ended their access (`handoverAccessEnded`). */
  ended: boolean;
}

export function useHandoverRehearsal(
  source: HomeHandoverRehearsal | null,
  session: HandoverSession,
  now: () => number = Date.now,
): HandoverRehearsalHandle {
  const [page, setPage] = useState<HandoverPage>(session.ended ? { status: 'lost' } : { status: 'loading' });
  const [busy, setBusy] = useState<HandoverAction | null>(null);
  const pageRef = useRef(page);
  pageRef.current = page;
  const busyRef = useRef<HandoverAction | null>(null);
  const seq = useRef(0);
  const live = useRef(true);
  const { online, ended } = session;

  const read = useCallback(() => {
    if (!source) return;
    const mine = ++seq.current;
    setPage({ status: 'loading' });
    source.read().then(
      (answer) => {
        if (!live.current || mine !== seq.current) return;
        if (answer.kind === 'refused') return setPage({ status: 'lost' });
        if (answer.kind === 'none') return setPage({ status: 'empty' });
        const report = parseHandoverReport(answer.report);
        setPage(report ? { status: 'ready', report } : { status: 'invalid' });
      },
      () => {
        if (live.current && mine === seq.current) setPage({ status: 'error' });
      },
    );
  }, [source]);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Access ending drops everything at once, and any answer still on its way is ignored.
  useEffect(() => {
    if (!ended) return;
    seq.current++;
    setPage({ status: 'lost' });
  }, [ended]);

  // The first read, and a fresh one each time the session opens again.
  useEffect(() => {
    if (ended || !online) return;
    read();
  }, [read, online, ended]);

  const retry = useCallback(() => {
    const status = pageRef.current.status;
    if (ended || busyRef.current || (status !== 'error' && status !== 'empty')) return;
    read();
  }, [ended, read]);

  const act = useCallback(
    async (action: HandoverAction, group: HandoverGroupKey, review?: HandoverReview | null) => {
      const current = pageRef.current;
      if (!source || busyRef.current || !online || ended || current.status !== 'ready') return 'ignored';
      const report = current.report;
      if (!handoverOffered(report, group, action)) return 'ignored';
      if (
        action === 'review' &&
        (!review || review.group !== group || !handoverReviewValid(review, report, now()))
      )
        return 'stale';
      busyRef.current = action;
      setBusy(action);
      const mine = ++seq.current;
      try {
        const result = await source.step({
          step: HANDOVER_STEP_OF[action],
          group,
          revision: report.revision,
          inventory: report.inventory,
        });
        if (!live.current || mine !== seq.current) return 'ignored';
        if (!result.ok && result.problem === 'refused') {
          setPage({ status: 'lost' });
          return 'refused';
        }
        const next = parseHandoverReport(result.report);
        if (!next) {
          setPage({ status: 'invalid' });
          return 'failed';
        }
        setPage({ status: 'ready', report: next });
        if (!result.ok) return 'stale';
        return result.unresolved ? 'unresolved' : 'done';
      } catch {
        if (!live.current || mine !== seq.current) return 'ignored';
        // The answer was lost: never send it again, read what the rehearsal holds now.
        read();
        return 'failed';
      } finally {
        busyRef.current = null;
        if (live.current) setBusy(null);
      }
    },
    [source, online, ended, now, read],
  );

  return { page, busy, online: online && !ended, retry, act };
}

export interface HandoverRoomHandle {
  /** The room's line; null when its routines aren't part of a handover or nothing was read yet. */
  notice: HandoverRoomNotice | null;
  checking: boolean;
  /** Reads the room's line again. Never resumes anything. */
  check: () => Promise<HandoverRoomNotice['state'] | 'failed' | 'ignored'>;
}

/**
 * A room's own line about its light routines, read on its own (never from the owner's report). A failed read of a
 * room that had a line keeps the light's name and says its state is unknown; access ending clears it.
 */
export function useHandoverRoomNotice(
  source: HomeHandoverRehearsal | null,
  room: string,
  session: HandoverSession,
): HandoverRoomHandle {
  const [notice, setNotice] = useState<HandoverRoomNotice | null>(null);
  const [checking, setChecking] = useState(false);
  const seq = useRef(0);
  const live = useRef(true);
  const busy = useRef(false);
  const { online, ended } = session;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const read = useCallback(async (): Promise<HandoverRoomNotice['state'] | 'failed' | 'ignored'> => {
    if (!source) return 'ignored';
    const mine = ++seq.current;
    try {
      const next = await source.room(room);
      if (!live.current || mine !== seq.current) return 'ignored';
      setNotice(next);
      return next?.state ?? 'running';
    } catch {
      if (!live.current || mine !== seq.current) return 'ignored';
      setNotice((prev) => (prev ? { ...prev, state: 'unknown' } : null));
      return 'failed';
    }
  }, [source, room]);

  useEffect(() => {
    if (!ended) return;
    seq.current++;
    setNotice(null);
  }, [ended]);

  useEffect(() => {
    if (ended || !online) return;
    void read();
  }, [read, online, ended]);

  const check = useCallback(async () => {
    if (busy.current || ended) return 'ignored' as const;
    busy.current = true;
    setChecking(true);
    try {
      return await read();
    } finally {
      busy.current = false;
      if (live.current) setChecking(false);
    }
  }, [ended, read]);

  return { notice: ended ? null : notice, checking, check };
}
