/**
 * Home's review when a control would replace someone's choice (Home API 2.46, docs/contracts/home-targets.md “Native
 * control”). A tap on a switch, a slider or a blind's Stop anywhere in the app goes to Home as `control`; Home's one
 * engine sends nothing and answers `held` when it would ask the person to confirm. The app then asks Home's review of
 * the same change and shows it the way a pilot room shows a light's review: the current end, Home's proposed end, and
 * Confirm. Only Confirm sends (`targets.choose`), once; Cancel leaves the other choice as it is.
 *
 * Pure, so the web and the phone say the same. Every time is Home's: the `held` answer carries Home's time and whether
 * its clock is set, and the time since it arrived is measured on this device only as time passed, on its steady clock
 * (`elapsedNow`), so a step of the phone's own clock moves nothing. A setting a person
 * picks (a blind's position, a brightness, a temperature) is named in the review exactly as Home reviewed it, so the
 * person confirms the very change; never one worked out from a reading on this device.
 *
 * An Ask me connector setting outside a target's own actions (a lamp's colour or colour temperature, a thermostat, a
 * blind's move) answers `confirm_control` instead: the same sheet names the device, the setting and the exact choice
 * Home will send, with no ends, because the confirmation only allows that one setting and replaces no other choice.
 */
import type { ControlValue, ValueRange } from '@whombat/home-api';
import {
  type ConfirmControlError,
  type HeldError,
  type HoldEnd,
  heldReviewRequest,
  type TargetIntent,
  type TargetRequest,
  TargetReview,
} from '@whombat/home-api/v2';
import { formatHomeNumber, formatHomeStateWord } from '../homeBox/format';
import type { HomeViewOptions } from '../homeBox/when';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_GROUP_ACTIONS_WORDS } from '../i18n/messages/homeGroupActions';
import { HOME_HOUSEHOLD_WORDS } from '../i18n/messages/homeHousehold';
import { clientTree } from '../i18n/tree';
import { homeRoomWords, type RoomEndContext, type RoomReviewView, roomEndAt, roomEndLine } from './roomPilot';
import { sameTargetRequest } from './targetReview';
import { fillWords } from './words';

/** A `held` answer to one of this app's controls, and when it arrived on this device's steady clock (`elapsedNow`). */
export interface HeldControl {
  held: HeldError;
  receivedAt: number;
}

/**
 * A held control's review in words, with what the control does, so the review's mark is the control's own. Its title
 * names the change: `Turn off · Ceiling`, `Stop · Garden blind`, and for a setting the setting itself,
 * `Change · Garden blind · 80 % closed`.
 */
export interface HeldReviewView extends RoomReviewView {
  /** The held change's action: a blind's `position` or `stop`, a switch's `power`; `connector` for an Ask me setting. */
  action: TargetIntent['action'] | 'connector';
  /**
   * An Ask me connector setting's review: the setting and the exact choice, shown in place of the ends (`current` and
   * `proposed` are empty then). Absent for a held target's review.
   */
  rows?: readonly (readonly [string, string])[];
}

/** Home's `confirm_control` answer to one of this app's controls, and when it arrived on this device's steady clock. */
export interface ConfirmControl {
  confirm: ConfirmControlError;
  receivedAt: number;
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
  const same =
    asked.proposal === undefined &&
    asked.choice.kind === 'set' &&
    asked.choice.seconds === undefined &&
    sameTargetRequest(asked, parsed.data.request);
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

/** The decimals of a number as JavaScript writes it shortest: two for `21.25`, eight for `1.5e-7`, none for `80`. */
function decimalsOf(value: number): number {
  const [digits = '', exponent = '0'] = String(Math.abs(value)).split('e');
  return Math.max(0, (digits.split('.')[1] ?? '').length - Number(exponent));
}

/**
 * A number exactly as Home reviewed it, in the language's own way (`80`, `80.5`, Dutch `21,25`): every decimal it has
 * and at least `least`, never rounded, so two settings never read alike. Some engines format at most 20 decimals; a
 * number with more reads as JavaScript writes it, which is still exact.
 */
function exactNumber(value: number, locale: string | null | undefined, least = 0): string {
  const decimals = Math.max(least, decimalsOf(value));
  return decimals <= 20 ? formatHomeNumber(value, decimals, locale) : String(value);
}

/**
 * The setting a held change asks for, as Home's controls say it: a blind's position as how far it closes (Home counts
 * 0 open and 100 closed, as the blind's own slider), `Brightness 60 %`, `Speed 40 %`, `Temperature 21.5 °C` and
 * `Charging current 16 A`. Null for a switch and a Stop, whose own word says it all.
 */
function settingWords(intent: TargetIntent, locale: string | null | undefined): string | null {
  const set = clientTree(locale, HOME_GROUP_ACTIONS_WORDS).set;
  switch (intent.action) {
    case 'power':
    case 'stop':
      return null;
    case 'position': {
      const w = clientTree(locale, HOME_BOX_WORDS);
      if (intent.value === 0) return w.readings.open;
      if (intent.value === 100) return w.readings.closed;
      return fillWords(w.room.positionClosed, { percent: `${exactNumber(intent.value, locale)} %` });
    }
    case 'brightness':
    case 'speed':
      return fillWords(set[intent.action], { value: `${exactNumber(intent.value, locale)} %` });
    case 'setpoint':
      // As the thermostat's own control writes it: at least one decimal, `21.0 °C`.
      return fillWords(set.setpoint, { value: `${exactNumber(intent.value, locale, 1)} °C` });
    case 'current':
      return fillWords(set.current, { value: `${exactNumber(intent.value, locale)} A` });
  }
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
  // The setting Home reviewed, which is the one the person chose: checked above.
  const setting = settingWords(choice.intent, o.locale);
  return {
    title: setting === null ? `${action} · ${held.name}` : `${action} · ${held.name} · ${setting}`,
    sub: review.current
      ? w.review.held
      : clientTree(o.locale, HOME_HOUSEHOLD_WORDS).problem.confirmation_required,
    current: endWord(review.current, w.review.noPause),
    proposed: endWord(proposed, w.review.now),
    hint,
    confirm: action,
    expired: Date.parse(review.expires) <= c.now,
    action: held.intent.action,
  };
}

/** Home's time now for a connector review: its answer's own time plus what passed on this device since it arrived. */
export function confirmHomeNow(control: ConfirmControl, localNow: number): number {
  return Date.parse(control.confirm.at) + Math.max(0, localNow - control.receivedAt);
}

/**
 * The choice exactly as Home will send it, in the person's language: `3000 K`, `21.5 °C`, both parts of a colour, a
 * state's own word. Null for a value that doesn't fit its range's kind: then nothing shows and nothing can be confirmed.
 */
function confirmChoiceWords(
  range: ValueRange,
  set: ControlValue,
  locale: string | null | undefined,
): string | null {
  const w = homeRoomWords(locale).review.connector;
  if (typeof set === 'object') {
    if (range.kind !== 'colour') return null;
    return fillWords(w.colour, {
      hue: exactNumber(set.hue, locale),
      saturation: exactNumber(set.saturation, locale),
    });
  }
  if (typeof set === 'boolean') {
    const readings = clientTree(locale, HOME_BOX_WORDS).readings;
    if (range.kind === 'on') return set ? readings.on : readings.off;
    if (range.kind === 'open') return set ? readings.open : readings.closed;
    return null;
  }
  if (typeof set === 'number') {
    if (range.kind !== 'number') return null;
    // As a thermostat's own control writes it: at least one decimal, `21.0 °C`.
    return `${exactNumber(set, locale, range.unit === '°C' ? 1 : 0)} ${range.unit}`;
  }
  if (range.kind !== 'state' || !range.states.includes(set)) return null;
  return Object.hasOwn(w.move, set) ? w.move[set as keyof typeof w.move] : formatHomeStateWord(set, locale);
}

/**
 * An Ask me connector setting's review in words, from Home's `confirm_control` answer only: the device, the setting and
 * the exact choice. It says nothing about ends or another choice, and counts no time down: it only expires, on Home's
 * clock as time passed here. Null when the choice doesn't fit the setting's range.
 */
export function confirmControlView(
  control: ConfirmControl,
  o: HomeViewOptions,
  localNow: number,
): HeldReviewView | null {
  const { confirm } = control;
  const choice = confirmChoiceWords(confirm.range, confirm.set, o.locale);
  if (choice === null) return null;
  const w = homeRoomWords(o.locale);
  const action =
    confirm.range.kind === 'on' && typeof confirm.set === 'boolean'
      ? confirm.set
        ? w.act.turnOn
        : w.act.turnOff
      : confirm.set === 'stop'
        ? w.act.stop
        : w.act.change;
  const words = w.review.connector;
  return {
    title: `${action} · ${confirm.name}`,
    sub: words.sub,
    current: '',
    proposed: '',
    hint: words.hint,
    confirm: action,
    expired: Date.parse(confirm.expires) <= confirmHomeNow(control, localNow),
    action: 'connector',
    rows: [
      [words.setting, confirm.setting],
      [words.choice, choice],
    ],
  };
}
