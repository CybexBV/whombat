/**
 * Home's review of a held control in React (Home API 2.46; `./heldReview`). Works in React DOM and React Native, so the
 * web and the phone act the same: when Home's engine held one of this app's controls because it would replace someone's
 * choice, ask Home's review of that same change once, show it, and send `targets.choose` only when the person confirms.
 *
 * Nothing is ever sent again by itself: a refusal or a lost answer closes the review and says so under the value, and
 * the page reads again. Cancel leaves the other choice as it is. A review shows only when Home answered exactly the
 * review asked for, in the session it was asked in, while its control is still the value's newest: a newer tap there,
 * another held control, another person, role or route, or the review's screen going away closes it unsent.
 *
 * An Ask me connector setting Home answered `confirm_control` for takes the same review, with the same checks: Home's
 * answer already names the setting, so nothing is asked first, and only Confirm sends `control` once, as
 * `confirmControlInput` made it. It closes unsent when it expires on Home's clock.
 */
import { useQueryClient } from '@tanstack/react-query';
import { ControlOutput } from '@whombat/home-api';
import { type HomeError, TargetChoiceResult, type TargetRequest } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type HomeControlRefusal, newControlRequest } from '../homeBox/control';
import { elapsedNow } from '../homeBox/elapsed';
import {
  type HomeConfirmControl,
  type HomeHeldControl,
  type HomeHeldTarget,
  useHomeHeldControl,
} from '../homeBox/react';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { type HomeAppApi, homeAppError } from './api';
import {
  confirmControlView,
  type HeldReviewed,
  type HeldReviewView,
  heldReviewAnswer,
  heldReviewAsk,
  heldReviewView,
} from './heldReview';

export type HeldReviewOutcome = 'accepted' | 'refused' | 'lost' | 'cancelled' | 'not_confirmed';

/** How often an open review is worded again, so its time left and its expiry move on while it shows. */
const HELD_REVIEW_TICK_MS = 10_000;
/** A connector review lasts at most 30 seconds: it is checked every second, so it closes when it expires. */
const CONFIRM_REVIEW_TICK_MS = 1_000;

type Open =
  | {
      control: HomeHeldTarget;
      review: HeldReviewed;
      /** The review asked for: Home's choice goes with its request id. */
      asked: TargetRequest;
      /** Whether the session the review was asked in is still the one open; null where the app can't tell. */
      still: (() => boolean) | null;
    }
  | { control: HomeConfirmControl; review?: undefined; asked?: undefined; still: (() => boolean) | null };

/** The review's own id: Home's review of a held target, or the connector review's. */
const openId = (open: Open): string => (open.review ? open.review.review : open.control.confirm.review);

function openView(open: Open, o: HomeViewOptions, localNow: number): HeldReviewView | null {
  return open.review
    ? heldReviewView(open.control, open.review, o, localNow)
    : confirmControlView(open.control, o, localNow);
}

/** What a refused connector confirmation says under the value: never a review again by itself. */
function confirmRefusal(error: HomeError): HomeControlRefusal {
  switch (error.code) {
    case 'paused':
      return 'paused';
    case 'held':
      return 'held';
    case 'not_controllable':
      return error.why === 'held' ? 'held' : 'failed';
    case 'confirm_control':
      return 'ask';
    default:
      return 'failed';
  }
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
  const inFlight = useRef<{
    review: string;
    control: HomeHeldControl;
    outcome: Promise<HeldReviewOutcome>;
  } | null>(null);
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
      if (pending.current) doneRef.current(pending.current, pending.current.confirm ? 'ask' : 'held');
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
    if (!held || !drawn || asked.current === held) return;
    const current = appRef.current;
    const still = held.session === undefined ? (current?.reviewSession?.() ?? null) : held.session;
    if (!claim(held, still)) return;
    asked.current = held;
    pending.current = held;
    const finish = (refusal: HomeControlRefusal) => {
      if (pending.current === held) pending.current = null;
      done(held, refusal);
    };
    // No session open to ask in: nothing was sent, and nothing is.
    if (!current || (current.reviewSession && !still) || (still && !still())) {
      finish(held.confirm ? 'ask' : 'no_answer');
      return;
    }
    // An Ask me connector setting: Home's answer is the review. It shows only while its control is the newest.
    if (held.confirm) {
      if (!isCurrent(held)) finish('ask');
      else setOpen({ control: held, still });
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
    if (!open || held === open.control || sending === openId(open)) return;
    setOpen(null);
    if (pending.current === open.control) pending.current = null;
  }, [open, held, sending]);

  /**
   * Sends the confirmed connector setting once, exactly as `confirmControlInput` made it, and takes only Home's answer
   * to that very control as done. A lost or other answer is never taken as success, and nothing is sent again.
   */
  const sendConfirm = useCallback(
    async (
      current: HomeAppApi,
      control: HomeConfirmControl,
      still: (() => boolean) | null,
    ): Promise<HeldReviewOutcome> => {
      if (
        !isCurrent(control) ||
        (still && !still()) ||
        confirmControlView(control, o, elapsedNow())?.expired !== false
      ) {
        close(control, 'ask');
        void readAgain();
        return 'refused';
      }
      let answer: unknown;
      try {
        answer = await current.call('control', control.input);
      } catch (e) {
        const error = homeAppError(e);
        if (error?.code === 'not_confirmed') {
          // A send may already have acted. Never suggest trying again or attribute another request's result to it.
          const same = error.request === control.input.request && error.value === control.confirm.value;
          close(control, same ? error : 'no_answer');
          void readAgain();
          return same ? 'not_confirmed' : 'lost';
        }
        close(control, !error || error.code === 'unreachable' ? 'no_answer' : confirmRefusal(error));
        void readAgain();
        return error && error.code !== 'unreachable' ? 'refused' : 'lost';
      }
      const parsed = ControlOutput.safeParse(answer);
      if (
        !parsed.success ||
        parsed.data.request !== control.input.request ||
        parsed.data.value !== control.confirm.value
      ) {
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

  const send = useCallback(
    async (opened: Open): Promise<HeldReviewOutcome> => {
      const current = appRef.current;
      if (!current) {
        close(opened.control, opened.review ? 'no_answer' : 'ask');
        return 'lost';
      }
      if (!opened.review) return sendConfirm(current, opened.control, opened.still);
      const { control, review, asked: request, still } = opened;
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
      const decision = result.decision;
      if (decision?.result.kind === 'chosen' && decision.result.feedback.status === 'not_confirmed') {
        // The decision can choose a different setting. Match what was requested and the channel it used.
        const { intent, value } = control.held;
        const same =
          decision.result.channel === value &&
          decision.requested.action === intent.action &&
          decision.requested.value === intent.value;
        close(
          control,
          same ? { code: 'not_confirmed', request: result.request, value, sentAt: decision.at } : 'no_answer',
        );
        void readAgain();
        return same ? 'not_confirmed' : 'lost';
      }
      close(control, null);
      void readAgain();
      return 'accepted';
    },
    [close, isCurrent, readAgain, o, sendConfirm],
  );

  /** Sends the reviewed choice once: a second tap gets the first tap's outcome. */
  const confirm = useCallback((): Promise<HeldReviewOutcome> => {
    if (!open) return Promise.resolve('cancelled');
    const id = openId(open);
    const already = inFlight.current;
    // Only the very same review's tap: another press's review is never answered with this one's outcome.
    if (already?.review === id && already.control === open.control) return already.outcome;
    setSending(id);
    const outcome = send(open).finally(() => setSending((now) => (now === id ? null : now)));
    inFlight.current = { review: id, control: open.control, outcome };
    return outcome;
  }, [open, send]);

  const busy = open !== null && sending === openId(open);

  /** Leaves the other choice as it is; the word under the value says nothing was sent. */
  const cancel = useCallback(() => {
    if (open && !busy) close(open.control, open.review ? 'held' : 'ask');
  }, [open, busy, close]);

  // While a review shows, its words are made again now and then: “In 14 minutes” counts down on Home's clock on every
  // screen, whether or not the screen's own options change.
  const [tick, setTick] = useState(0);
  const showing = open === null ? null : open.review ? HELD_REVIEW_TICK_MS : CONFIRM_REVIEW_TICK_MS;
  useEffect(() => {
    if (showing === null) return;
    const id = setInterval(() => setTick((n) => n + 1), showing);
    return () => clearInterval(id);
  }, [showing]);
  const view: HeldReviewView | null = useMemo(() => {
    void tick;
    return open ? openView(open, o, elapsedNow()) : null;
  }, [open, o, tick]);
  // A review of something else than what the person changed is never shown or sent. A connector review that expired
  // on Home's clock closes unsent; one already on its way finishes first.
  useEffect(() => {
    if (!open) return;
    if (!view) close(open.control, open.review ? 'held' : 'ask');
    else if (!open.review && view.expired && sending !== openId(open)) close(open.control, 'ask');
  }, [open, view, close, sending]);

  // A sealed session can be replaced while the sheet stays mounted. Hide it on the very first such render.
  const sameSession = !open?.still || open.still();
  useEffect(() => {
    if (open && !sameSession) close(open.control, null);
  }, [open, sameSession, close]);
  return { view: sameSession && drawn && held === open?.control ? view : null, busy, confirm, cancel };
}
