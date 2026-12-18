/**
 * Home's review of a held control in React (Home API 2.45; `./heldReview`). Works in React DOM and React Native, so the
 * web and the phone act the same: when Home's engine held one of this app's controls because it would replace someone's
 * choice, ask Home's review of that same change once, show it, and send `targets.choose` only when the person confirms.
 *
 * Nothing is ever sent again by itself: a refusal or a lost answer closes the review and says so under the value, and
 * the page reads again. Cancel leaves the other choice as it is.
 */
import { useQueryClient } from '@tanstack/react-query';
import { heldReviewRequest, type TargetChoiceResult, type TargetReview } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { type HomeHeldControl, useHomeHeldControl } from '../homeBox/react';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import { type HeldReviewed, heldReviewView } from './heldReview';
import type { RoomReviewView } from './roomPilot';

export type HeldReviewOutcome = 'accepted' | 'refused' | 'lost' | 'cancelled';

interface Open {
  control: HomeHeldControl;
  review: HeldReviewed;
}

/**
 * The held control waiting for the person, as a review they can confirm: `view` while it shows (null otherwise), `busy`
 * while the choice is on its way, `confirm` and `cancel`. Only one review takes each held control; one that isn't
 * `active` (a screen behind another) leaves it to the one in front.
 */
export function useHeldReview(app: HomeAppApi | null, o: HomeViewOptions, active = true) {
  const qc = useQueryClient();
  const { held, claim, done } = useHomeHeldControl();
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const appRef = useRef(app);
  appRef.current = app;
  const asked = useRef<HomeHeldControl | null>(null);
  // The held control this review took and hasn't closed yet: closed as held when the review goes away.
  const pending = useRef<HomeHeldControl | null>(null);
  const doneRef = useRef(done);
  doneRef.current = done;
  // The held control on offer now: an answer for an older one, after a newer tap, is not shown.
  const latest = useRef(held);
  latest.current = held;
  const mounted = useRef(true);
  const sent = useRef(new Map<string, Promise<HeldReviewOutcome>>());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pending.current) doneRef.current(pending.current, 'held');
      pending.current = null;
    };
  }, []);

  // Reads the page's values again, so what the device does next shows wherever it is drawn.
  const readAgain = useCallback(
    () => qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] }).catch(() => {}),
    [qc],
  );

  // A new held control: ask Home's review of the same change, once.
  useEffect(() => {
    if (!held || !active || asked.current === held || !claim(held)) return;
    asked.current = held;
    pending.current = held;
    const finish = (refusal: Parameters<typeof done>[1]) => {
      if (pending.current === held) pending.current = null;
      done(held, refusal);
    };
    const current = appRef.current;
    if (!current) {
      finish('no_answer');
      return;
    }
    void (async () => {
      try {
        const answer = (await current.call(
          'targets.review',
          heldReviewRequest(held.held, newControlRequest()),
        )) as TargetReview;
        if (!mounted.current) return;
        if (answer.status === 'refused' || latest.current !== held) {
          // The other choice still stands, the target changed, or a newer tap came: the value says nothing was sent.
          finish('held');
          void readAgain();
          return;
        }
        setOpen({ control: held, review: answer });
      } catch (e) {
        if (!mounted.current) return;
        finish(homeAppError(e)?.code === 'unreachable' || !homeAppError(e) ? 'no_answer' : 'held');
      }
    })();
  }, [held, active, claim, done, readAgain]);

  const close = useCallback(
    (control: HomeHeldControl, refusal: Parameters<typeof done>[1]) => {
      setOpen((now) => (now?.control === control ? null : now));
      if (pending.current === control) pending.current = null;
      done(control, refusal);
    },
    [done],
  );

  const send = useCallback(
    async ({ control, review }: Open): Promise<HeldReviewOutcome> => {
      const current = appRef.current;
      if (!current) {
        close(control, 'no_answer');
        return 'lost';
      }
      // An expired review is asked again by the person's next tap, never sent.
      if (heldReviewView(control, review, o, Date.now())?.expired !== false) {
        close(control, 'held');
        void readAgain();
        return 'refused';
      }
      let answer: TargetChoiceResult;
      try {
        answer = (await current.call('targets.choose', {
          review: review.review,
          request: review.request.request,
          confirmed: true,
        })) as TargetChoiceResult;
      } catch (e) {
        // The answer was lost: Home may or may not have it. Read again, say so, and never send it again by itself.
        const error = homeAppError(e);
        close(control, !error || error.code === 'unreachable' ? 'no_answer' : 'failed');
        void readAgain();
        return error && error.code !== 'unreachable' ? 'refused' : 'lost';
      }
      if (answer.status === 'refused') {
        close(control, answer.problem === 'protection' ? 'protected' : 'held');
        void readAgain();
        return 'refused';
      }
      close(control, null);
      void readAgain();
      return 'accepted';
    },
    [close, readAgain, o],
  );

  /** Sends the reviewed choice once: a second tap gets the first tap's outcome. */
  const confirm = useCallback((): Promise<HeldReviewOutcome> => {
    if (!open) return Promise.resolve('cancelled');
    const already = sent.current.get(open.review.review);
    if (already) return already;
    setBusy(true);
    const outcome = send(open).finally(() => setBusy(false));
    sent.current.set(open.review.review, outcome);
    return outcome;
  }, [open, send]);

  /** Leaves the other choice as it is; the word under the value says nothing was sent. */
  const cancel = useCallback(() => {
    if (open && !busy) close(open.control, 'held');
  }, [open, busy, close]);

  const view: RoomReviewView | null = useMemo(
    () => (open ? heldReviewView(open.control, open.review, o, Date.now()) : null),
    [open, o],
  );
  // A review of something else than what the person changed is never shown or sent.
  useEffect(() => {
    if (open && !view) close(open.control, 'held');
  }, [open, view, close]);

  return { view, busy, confirm, cancel };
}
