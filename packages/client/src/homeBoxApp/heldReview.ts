/**
 * Home's review when a control would replace someone's choice (Home API 2.46, docs/contracts/home-targets.md “Native
 * control”). A tap on a switch, a slider or a blind's Stop anywhere in the app goes to Home as `control`; Home's one
 * engine sends nothing and answers `held` when it would ask the person to confirm. The app then asks Home's review of
 * the same change and shows it the way a pilot room shows a light's review: the current end, Home's proposed end, and
 * Confirm. Only Confirm sends (`targets.choose`), once; Cancel leaves the other choice as it is.
 *
 * Pure, so the web and the phone say the same. Every time is Home's: the `held` answer carries Home's time and whether
 * its clock is set, and the time since it arrived is measured on this device only as time passed.
 */
import {
  type HeldError,
  type HoldEnd,
  heldReviewRequest,
  type TargetIntent,
  type TargetRequest,
  TargetReview,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { homeRoomWords, type RoomEndContext, type RoomReviewView, roomEndAt, roomEndLine } from './roomPilot';

/** A `held` answer to one of this app's controls, and when it arrived on this device's own clock. */
export interface HeldControl {
  held: HeldError;
  receivedAt: number;
}

/** A held control's review in words, with what the control does, so the review's mark is the control's own. */
export interface HeldReviewView extends RoomReviewView {
  /** The held change's action: a blind's `position` or `stop`, a switch's `power`. */
  action: TargetIntent['action'];
}

/** A review Home answered for a held control. */
export type HeldReviewed = Extract<TargetReview, { status: 'review' }>;

/** The review a held control asks Home for: the same target, revision and change, with a request id of its own. */
export function heldReviewAsk(control: HeldControl, request: string): TargetRequest {
  return heldReviewRequest(control.held, request);
}

/**
 * Home's answer as the review that was asked for, or null: a refusal, an answer that isn't a review, or a review of
 * anything else (another target, revision, request id or change, or with a duration, a proposal or any other option
 * added on the way) is never shown, so the person can only ever confirm the change they made.
 */
export function heldReviewAnswer(asked: TargetRequest, answer: unknown): HeldReviewed | null {
  const parsed = TargetReview.safeParse(answer);
  if (!parsed.success || parsed.data.status !== 'review') return null;
  const got = parsed.data.request;
  const want = asked.choice;
  const choice = got.choice;
  const same =
    got.target === asked.target &&
    got.revision === asked.revision &&
    got.request === asked.request &&
    got.proposal === undefined &&
    asked.proposal === undefined &&
    want.kind === 'set' &&
    want.seconds === undefined &&
    choice.kind === 'set' &&
    choice.seconds === undefined &&
    choice.intent.action === want.intent.action &&
    choice.intent.value === want.intent.value;
  return same ? parsed.data : null;
}

/** Home's time now: the `held` answer's own time plus what passed on this device since it arrived. */
export function heldHomeNow(control: HeldControl, localNow: number): number {
  return Date.parse(control.held.at) + Math.max(0, localNow - control.receivedAt);
}

function endContext(control: HeldControl, o: HomeViewOptions, localNow: number): RoomEndContext {
  return {
    w: homeRoomWords(o.locale),
    o,
    now: heldHomeNow(control, localNow),
    clock: control.held.clock,
  };
}

/** The action's name, as its button says it: Turn on, Turn off, Stop or Change. */
function actionWord(control: HeldControl, w: RoomEndContext['w']): string {
  const intent = control.held.intent;
  if (intent.action === 'power') return intent.value ? w.act.turnOn : w.act.turnOff;
  if (intent.action === 'stop') return w.act.stop;
  return w.act.change;
}

/**
 * The review in words, with Home's own ends; null when the review isn't of this held control (another target or
 * revision, another change than the one the person made, or one with a duration or proposal of its own).
 */
export function heldReviewView(
  control: HeldControl,
  review: HeldReviewed,
  o: HomeViewOptions,
  localNow: number,
): HeldReviewView | null {
  const { held } = control;
  const choice = review.request.choice;
  if (
    review.request.target !== held.target ||
    review.request.revision !== held.revision ||
    review.request.proposal !== undefined ||
    choice.kind !== 'set' ||
    choice.seconds !== undefined ||
    choice.intent.action !== held.intent.action ||
    choice.intent.value !== held.intent.value
  )
    return null;
  const c = endContext(control, o, localNow);
  const w = c.w;
  const action = actionWord(control, w);
  const endWord = (end: HoldEnd | null, none: string) => {
    if (!end) return none;
    if ('at' in end) return roomEndAt(c, end.at);
    return end.kind === 'session' ? w.end.session : w.end.notKnown;
  };
  const other = w.review.other;
  const proposed = review.proposed;
  const hint = !proposed
    ? other.none
    : 'at' in proposed
      ? roomEndLine(c, proposed.at, other.until, other.for)
      : proposed.kind === 'session'
        ? other.session
        : other.later;
  return {
    title: `${action} · ${held.name}`,
    sub: w.review.held,
    current: endWord(review.current, w.review.noPause),
    proposed: endWord(proposed, w.review.now),
    hint,
    confirm: action,
    expired: Date.parse(review.expires) <= c.now,
    action: held.intent.action,
  };
}
