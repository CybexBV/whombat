/**
 * Home's review of a held control in React (Home API 2.46; `./heldReview`). Works in React DOM and React Native, so the
 * web and the phone act the same: when Home's engine held one of this app's controls because it would replace someone's
 * choice, ask Home's review of that same change once, show it, and send `targets.choose` only when the person confirms.
 *
 * Nothing is ever sent again by itself: a refusal or a lost answer closes the review and says so under the value, and
 * the page reads again. Cancel leaves the other choice as it is. A review shows only when Home answered exactly the
 * review asked for, in the session it was asked in, while its control is still the value's newest: a newer tap there,
 * another held control, another person, role or route, or the review's screen going away closes it unsent.
 */
import { useQueryClient } from '@tanstack/react-query';
import { TargetChoiceResult, type TargetRequest } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type HomeControlRefusal, newControlRequest } from '../homeBox/control';
import { elapsedNow } from '../homeBox/elapsed';
import { type HomeHeldControl, useHomeHeldControl } from '../homeBox/react';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HeldReviewed,
  type HeldReviewView,
  heldReviewAnswer,
  heldReviewAsk,
  heldReviewView,
} from './heldReview';

export type HeldReviewOutcome = 'accepted' | 'refused' | 'lost' | 'cancelled';

/** How often an open review is worded again, so its time left and its expiry move on while it shows. */
const HELD_REVIEW_TICK_MS = 10_000;

interface Open {
  control: HomeHeldControl;
  review: HeldReviewed;
  /** The review asked for: Home's choice goes with its request id. */
  asked: TargetRequest;
  /** Whether the session the review was asked in is still the one open; null where the app can't tell. */
  still: (() => boolean) | null;
}

/**
 * The held control waiting for the person, as a review they can confirm: `view` while it shows (null otherwise), `busy`
 * while the choice is on its way, `confirm` and `cancel`. Only one review takes each held control; one that isn't
 * `active` (a screen behind another) leaves it to the one in front. While no review is `active` with an `app`, Home's
 * held controls are only said under their values and never offered for review.
 */
export function useHeldReview(app: HomeAppApi | null, o: HomeViewOptions, active = true) {
  const qc = useQueryClient();
  const { held, host, claim, isCurrent, done } = useHomeHeldControl();
  const [open, setOpen] = useState<Open | null>(null);
  // The review whose choice is on its way. Only the newest choice and its outcome are kept: a second tap gets the
  // first tap's outcome, and nothing grows while the page stays open.
  const [sending, setSending] = useState<string | null>(null);
  const inFlight = useRef<{ review: string; outcome: Promise<HeldReviewOutcome> } | null>(null);
  const appRef = useRef(app);
  appRef.current = app;
  const asked = useRef<HomeHeldControl | null>(null);
  // The held control this review took and hasn't closed yet: closed as held when the review goes away.
  const pending = useRef<HomeHeldControl | null>(null);
  const doneRef = useRef(done);
  doneRef.current = done;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pending.current) doneRef.current(pending.current, 'held');
      pending.current = null;
    };
  }, []);

  // Home's held controls are offered only while a review that can show them is drawn.
  const drawn = active && app !== null;
  useEffect(() => (drawn ? host() : undefined), [drawn, host]);

  // Reads the page's values again, so what the device does next shows wherever it is drawn.
  const readAgain = useCallback(
    () => qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] }).catch(() => {}),
    [qc],
  );

  // A new held control: ask Home's review of the same change, once, in the session open now.
  useEffect(() => {
    if (!held || !drawn || asked.current === held || !claim(held)) return;
    asked.current = held;
    pending.current = held;
    const finish = (refusal: HomeControlRefusal) => {
      if (pending.current === held) pending.current = null;
      done(held, refusal);
    };
    const current = appRef.current;
    const still = current?.reviewSession ? current.reviewSession() : null;
    // No session open to ask in: nothing was sent, and nothing is.
    if (!current || (current.reviewSession && !still)) {
      finish('no_answer');
      return;
    }
    const ask = heldReviewAsk(held, newControlRequest());
    void (async () => {
      let answer: unknown;
      try {
        answer = await current.call('targets.review', ask);
      } catch (e) {
        if (!mounted.current) return;
        const error = homeAppError(e);
        finish(!error || error.code === 'unreachable' ? 'no_answer' : 'held');
        return;
      }
      if (!mounted.current) return;
      const review = heldReviewAnswer(ask, answer);
      // A refusal, a review of anything but what was asked, a newer tap or held control meanwhile, or another session:
      // the value says nothing was sent, and the page reads again.
      if (!review || !isCurrent(held) || (still && !still())) {
        finish('held');
        void readAgain();
        return;
      }
      setOpen({ control: held, review, asked: ask, still });
    })();
  }, [held, drawn, claim, isCurrent, done, readAgain]);

  const close = useCallback(
    (control: HomeHeldControl, refusal: HomeControlRefusal | null) => {
      setOpen((now) => (now?.control === control ? null : now));
      if (pending.current === control) pending.current = null;
      done(control, refusal);
    },
    [done],
  );

  // Withdrawn (a newer tap on its value, another held control, or no review drawn any more): it closes unsent. A choice
  // already on its way finishes first and says how it went.
  useEffect(() => {
    if (!open || held === open.control || sending === open.review.review) return;
    setOpen(null);
    if (pending.current === open.control) pending.current = null;
  }, [open, held, sending]);

  const send = useCallback(
    async ({ control, review, asked: request, still }: Open): Promise<HeldReviewOutcome> => {
      const current = appRef.current;
      if (!current) {
        close(control, 'no_answer');
        return 'lost';
      }
      // Sent only for the review still shown for its value's newest control, in the session it was asked in, before
      // it expires on Home's clock (Home's time when it held the control, plus the time passed here since, whatever
      // this phone's own clock did meanwhile). Anything else is asked again by the person's next tap, never sent.
      if (
        !isCurrent(control) ||
        (still && !still()) ||
        heldReviewView(control, review, o, elapsedNow())?.expired !== false
      ) {
        close(control, 'held');
        void readAgain();
        return 'refused';
      }
      let answer: unknown;
      try {
        answer = await current.call('targets.choose', {
          review: review.review,
          request: request.request,
          confirmed: true,
        });
      } catch (e) {
        // The answer was lost: Home may or may not have it. Read again, say so, and never send it again by itself.
        const error = homeAppError(e);
        close(control, !error || error.code === 'unreachable' ? 'no_answer' : 'failed');
        void readAgain();
        return error && error.code !== 'unreachable' ? 'refused' : 'lost';
      }
      const parsed = TargetChoiceResult.safeParse(answer);
      const result = parsed.success ? parsed.data : null;
      if (result?.status === 'refused') {
        close(control, result.problem === 'protection' ? 'protected' : 'held');
        void readAgain();
        return 'refused';
      }
      // Not Home's acceptance of this very choice: what Home did isn't known, so the page reads what it has.
      if (!result || result.request !== request.request || result.target !== request.target) {
        close(control, 'no_answer');
        void readAgain();
        return 'lost';
      }
      close(control, null);
      void readAgain();
      return 'accepted';
    },
    [close, isCurrent, readAgain, o],
  );

  /** Sends the reviewed choice once: a second tap gets the first tap's outcome. */
  const confirm = useCallback((): Promise<HeldReviewOutcome> => {
    if (!open) return Promise.resolve('cancelled');
    const id = open.review.review;
    const already = inFlight.current;
    if (already?.review === id) return already.outcome;
    setSending(id);
    const outcome = send(open).finally(() => setSending((now) => (now === id ? null : now)));
    inFlight.current = { review: id, outcome };
    return outcome;
  }, [open, send]);

  const busy = open !== null && sending === open.review.review;

  /** Leaves the other choice as it is; the word under the value says nothing was sent. */
  const cancel = useCallback(() => {
    if (open && !busy) close(open.control, 'held');
  }, [open, busy, close]);

  // While a review shows, its words are made again now and then: “In 14 minutes” counts down on Home's clock on every
  // screen, whether or not the screen's own options change.
  const [tick, setTick] = useState(0);
  const showing = open !== null;
  useEffect(() => {
    if (!showing) return;
    const id = setInterval(() => setTick((n) => n + 1), HELD_REVIEW_TICK_MS);
    return () => clearInterval(id);
  }, [showing]);
  const view: HeldReviewView | null = useMemo(() => {
    void tick;
    return open ? heldReviewView(open.control, open.review, o, elapsedNow()) : null;
  }, [open, o, tick]);
  // A review of something else than what the person changed is never shown or sent.
  useEffect(() => {
    if (open && !view) close(open.control, 'held');
  }, [open, view, close]);

  return { view, busy, confirm, cancel };
}
