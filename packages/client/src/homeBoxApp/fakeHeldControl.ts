/**
 * Home's one engine holding a control on the made-up Home box (Home API 2.46, docs/contracts/home-targets.md “Native
 * control”), for fixture mode, the visual checks and tests. In the `another` story another resident chose the
 * kitchen's ceiling light, its garden blind and the living room's front blind until fourteen minutes past the minute
 * the story starts (22:15 on the design's evening). A switch, slider or Stop on them sends nothing: Home answers `held`
 * (`confirmation_required`) with the target, its revision and the control as a target intent.
 *
 * Home's review of that same change shows the other choice's end and the made-up home's 30 minutes from the minute.
 * Only `targets.choose` with that review, confirmed, sends the control, once, to the made-up home, which then reports
 * back as it always does; the person's own choice then stands, so their next control goes straight through. Cancel
 * leaves the other choice, and the next tap is held again.
 *
 * `clock` is whether Home's calendar clock is set: while it is `untrusted` every `held` answer says so and the apps show
 * the ends as the time left.
 *
 * In the `ask` story nothing is held: the kitchen thermostat's set point is set to Ask me instead. A press sends nothing,
 * and Home answers `confirm_control` with the device, the setting, the exact value pressed, a single-use review that
 * lasts 30 seconds and a new request id. Only `control` again with that review, that request and the very same value,
 * before it expires, sends the value once to the made-up home, which then reports back as it always does. Anything
 * else sends nothing. A newer press replaces the earlier review for that setting. Invalid confirmations expire.
 * Nothing here reaches a network or equipment.
 */
import { type ControlValue, controlValueFits, type ValueRange } from '@whombat/home-api';
import type {
  ConfirmControlError,
  HeldError,
  HoldEnd,
  HomeError,
  TargetChoiceResult,
  TargetClock,
  TargetHold,
  TargetIntent,
  TargetProblem,
  TargetRequest,
  TargetReview,
} from '@whombat/home-api/v2';

/** The stories Home's engine can tell: `another` holds a control on someone's choice, `ask` asks before a setting. */
export const FAKE_HELD_SCENARIOS = ['another', 'ask', 'unconfirmed'] as const;
export type FakeHeldScenario = (typeof FAKE_HELD_SCENARIOS)[number];

export function isFakeHeldScenario(value: unknown): value is FakeHeldScenario {
  return typeof value === 'string' && (FAKE_HELD_SCENARIOS as readonly string[]).includes(value);
}

type Action = 'power' | 'brightness' | 'position' | 'stop';

/** The made-up home's values another resident chose, by device and its control's word. */
export const FAKE_HELD_TARGETS = [
  {
    target: 'ht_kitchenceilingaa',
    device: 'kitchen-ceiling',
    controls: { on: 'power', level: 'brightness' },
  },
  {
    target: 'ht_kitchenblindaaaa',
    device: 'kitchen-blind',
    controls: { position: 'position', move: 'stop' },
  },
  { target: 'ht_livingblindaaaaa', device: 'living-blind', controls: { position: 'position', move: 'stop' } },
] as const satisfies readonly {
  target: string;
  device: string;
  controls: Readonly<Record<string, Action>>;
}[];

type HeldTarget = (typeof FAKE_HELD_TARGETS)[number];

/** The made-up home's settings set to Ask me in the `ask` story: Home asks the person before it sends one. */
export const FAKE_ASK_SETTINGS = ['kitchen-thermostat.set-to'] as const;

/** The other choice ends this many minutes after the minute the story starts. */
const OTHER_MINUTES = 14;
/** The made-up home's saved duration for a choice made by hand, from the minute, as the room pilot's. */
const CHOICE_MINUTES = 30;
const REVIEW_MS = 120_000;
/** An Ask me review lasts the contract's longest. */
const ASK_MS = 30_000;
const MINUTE = 60_000;

/** Home's answer to one call, as the made-up home gives it. */
export type FakeHeldAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };
type Answer = FakeHeldAnswer;

/** What one control asked for, as `control` takes it. */
export interface FakeHeldSend {
  device: string;
  control: string;
  value: ControlValue;
  request: string;
}

export interface FakeHeldControlOptions {
  scenario: FakeHeldScenario;
  now: () => Date;
  /** Whether Home's calendar clock is set. */
  clock: TargetClock;
  /** A device's name as the made-up home calls it. */
  name: (device: string) => string | null;
  /** Whether control is paused: then the made-up home answers `paused` itself, and nothing is held. */
  paused: () => boolean;
  /**
   * A value's name and what may be set on it, as the made-up home has them; null when it can't be set. The `ask`
   * story's review names the setting with it.
   */
  setting?: (value: string) => { name: string; range: ValueRange } | null;
  /**
   * Sends a confirmed choice's control to the made-up home, as Home's engine does once the person confirmed, and gives
   * the made-up home's answer.
   */
  send: (input: FakeHeldSend) => Promise<FakeHeldAnswer>;
}

export interface FakeHeldControl {
  readonly scenario: FakeHeldScenario;
  /** Answers `control`, `targets.review` and `targets.choose` for the held targets; null for anything else. */
  answer(call: string, input: Record<string, unknown>): Promise<Answer> | null;
}

interface Review {
  review: string;
  request: TargetRequest;
  expires: number;
  proposed: HoldEnd;
  held: HeldTarget;
}

const iso = (ms: number) => new Date(ms).toISOString();
const fromTheMinute = (ms: number, minutes: number) => Math.floor(ms / MINUTE) * MINUTE + minutes * MINUTE;

/** The control as a target intent; null for a value Home's engine doesn't hold (a blind's up or down). */
function intentOf(action: Action, value: unknown): TargetIntent | null {
  if (action === 'power') return typeof value === 'boolean' ? { action, value } : null;
  if (action === 'stop') return value === 'stop' ? { action, value: 'stop' } : null;
  return typeof value === 'number' && value >= 0 && value <= 100 ? { action, value } : null;
}

/** The control's word on the device for an intent, or null when the target has none for it. */
function wordOf(held: HeldTarget, intent: TargetIntent): string | null {
  for (const [word, action] of Object.entries(held.controls)) if (action === intent.action) return word;
  return null;
}

export function createFakeHeldControl(options: FakeHeldControlOptions): FakeHeldControl {
  if (options.scenario === 'ask') return createFakeAskControl(options);
  if (options.scenario === 'unconfirmed') {
    // The light gives no new reading. The last known state stays in every read.
    return {
      scenario: options.scenario,
      answer(call, input) {
        if (
          call !== 'control' ||
          options.paused() ||
          input.device !== 'kitchen-ceiling' ||
          input.control !== 'on'
        )
          return null;
        return Promise.resolve({
          ok: false,
          error: {
            code: 'not_confirmed',
            request: String(input.request),
            value: 'kitchen-ceiling.on',
            sentAt: options.now().toISOString(),
          },
        });
      },
    };
  }
  const now = () => options.now().getTime();
  const otherEnd: HoldEnd = { kind: 'timer', at: iso(fromTheMinute(now(), OTHER_MINUTES)) };
  const state = new Map<string, { held: HeldTarget; revision: number; hold: TargetHold | null }>(
    FAKE_HELD_TARGETS.map((held) => [
      held.target,
      {
        held,
        revision: 3,
        hold: { origin: 'another', scope: 'target', end: otherEnd, resume: true, extend: true },
      },
    ]),
  );
  const reviews = new Map<string, Review>();
  const accepted = new Map<string, TargetChoiceResult>();
  let seq = 0;

  const holdOf = (target: string, at: number): TargetHold | null => {
    const s = state.get(target);
    if (!s?.hold) return null;
    // A choice past its end has ended: Home plans again and holds nothing.
    if ('at' in s.hold.end && Date.parse(s.hold.end.at) <= at) s.hold = null;
    return s.hold;
  };

  const refuse = (problem: TargetProblem): Promise<Answer> =>
    Promise.resolve({ ok: true, output: { status: 'refused', problem } });

  const control = (input: Record<string, unknown>): Promise<Answer> | null => {
    const held = FAKE_HELD_TARGETS.find((h) => h.device === input.device);
    const word = typeof input.control === 'string' ? input.control : '';
    const action = held ? (held.controls as Readonly<Record<string, Action>>)[word] : undefined;
    if (!held || !action || options.paused()) return null;
    const at = now();
    if (holdOf(held.target, at)?.origin !== 'another') return null;
    const intent = intentOf(action, input.value);
    if (!intent) return null;
    const error: HeldError = {
      code: 'held',
      value: `${held.device}.${word}`,
      request: String(input.request),
      target: held.target,
      revision: state.get(held.target)?.revision ?? 0,
      name: options.name(held.device) ?? held.device,
      intent,
      at: iso(at),
      clock: options.clock,
      problem: 'confirmation_required',
    };
    return Promise.resolve({ ok: false, error });
  };

  const review = (input: TargetRequest): Promise<Answer> | null => {
    const s = state.get(input.target);
    if (!s) return null;
    if (options.paused()) return refuse('paused');
    if (input.revision !== s.revision) return refuse('changed');
    if (input.choice.kind !== 'set' || !wordOf(s.held, input.choice.intent)) return refuse('unsupported');
    const at = now();
    const hold = holdOf(input.target, at);
    const proposed: HoldEnd = { kind: 'timer', at: iso(fromTheMinute(at, CHOICE_MINUTES)) };
    const r: Review = {
      review: `held-review-${String(++seq).padStart(6, '0')}`,
      request: input,
      expires: at + REVIEW_MS,
      proposed,
      held: s.held,
    };
    reviews.set(r.review, r);
    const output: TargetReview = {
      status: 'review',
      review: r.review,
      request: input,
      expires: iso(r.expires),
      current: hold?.end ?? null,
      proposed,
      confirm: hold?.origin === 'another',
    };
    return Promise.resolve({ ok: true, output });
  };

  const choose = (input: { review: string; request: string; confirmed: boolean }): Promise<Answer> | null => {
    const again = accepted.get(input.request);
    if (again) return Promise.resolve({ ok: true, output: again });
    const r = reviews.get(input.review);
    // Another review than this story's: the room pilot's, or none at all.
    if (!r) return null;
    if (r.request.request !== input.request) return refuse('expired');
    reviews.delete(input.review);
    const at = now();
    if (r.expires <= at) return refuse('expired');
    if (!input.confirmed) return refuse('confirmation_required');
    if (options.paused()) return refuse('paused');
    const s = state.get(r.held.target);
    const choice = r.request.choice;
    if (!s || s.revision !== r.request.revision || choice.kind !== 'set') return refuse('changed');
    const intent = choice.intent;
    const word = wordOf(r.held, intent);
    if (!word) return refuse('unsupported');
    // Sent once, as the person confirmed it; the made-up home reports back as it always does.
    void options
      .send({ device: r.held.device, control: word, value: intent.value, request: input.request })
      .catch(() => {});
    s.revision++;
    s.hold = { origin: 'yours', scope: 'target', end: r.proposed, resume: true, extend: true };
    const output: TargetChoiceResult = {
      status: 'accepted',
      request: input.request,
      target: r.held.target,
      revision: s.revision,
      decision: {
        request: input.request,
        at: iso(at),
        requested: intent,
        reason: 'manual',
        result: {
          kind: 'chosen',
          chosen: intent,
          channel: `${r.held.device}.${word}`,
          feedback: { status: 'pending' },
        },
      },
      hold: s.hold,
    };
    accepted.set(input.request, output);
    return Promise.resolve({ ok: true, output });
  };

  return {
    scenario: options.scenario,
    answer(call, input) {
      switch (call) {
        case 'control':
          return control(input);
        case 'targets.review':
          return review(input as unknown as TargetRequest);
        case 'targets.choose':
          return choose(input as { review: string; request: string; confirmed: boolean });
        default:
          return null;
      }
    },
  };
}

/** Whether two control values are the very same: a colour by its hue and saturation. */
function sameValue(a: ControlValue, b: unknown): boolean {
  if (typeof a === 'object')
    return typeof b === 'object' && b !== null && 'hue' in b && 'saturation' in b
      ? a.hue === b.hue && a.saturation === b.saturation
      : false;
  return a === b;
}

/**
 * The `ask` story: a press on an Ask me setting answers `confirm_control` and sends nothing; only its review, confirmed
 * with its own request and the same value before it expires, sends that value once. A request already sent is handed
 * to the made-up home, which answers it again as before without sending anything.
 */
function createFakeAskControl(options: FakeHeldControlOptions): FakeHeldControl {
  const now = () => options.now().getTime();
  const reviews = new Map<string, ConfirmControlError>();
  const sent = new Set<string>();
  let seq = 0;

  const control = (input: Record<string, unknown>): Promise<Answer> | null => {
    const device = typeof input.device === 'string' ? input.device : '';
    const word = typeof input.control === 'string' ? input.control : '';
    const value = `${device}.${word}`;
    if (!(FAKE_ASK_SETTINGS as readonly string[]).includes(value) || options.paused()) return null;
    const setting = options.setting?.(value);
    const set = input.value as ControlValue;
    // A value the setting can't take: the made-up home refuses it as it always does.
    if (!setting || !controlValueFits(setting.range, set)) return null;
    const request = String(input.request);
    const forward = () => options.send({ device, control: word, value: set, request });
    if (sent.has(request)) return forward();
    const at = now();
    if (typeof input.connectorReview === 'string') {
      const r = reviews.get(value);
      if (
        r?.review === input.connectorReview &&
        r.nextRequest === request &&
        sameValue(r.set, set) &&
        Date.parse(r.expires) > at
      ) {
        reviews.delete(value);
        sent.add(request);
        return forward();
      }
      return Promise.resolve({ ok: false, error: { code: 'expired' } });
    }
    // Asked again: nothing is sent until the person confirms this very value.
    seq++;
    const confirm: ConfirmControlError = {
      code: 'confirm_control',
      value,
      request,
      name: options.name(device) ?? device,
      setting: setting.name,
      range: setting.range,
      set,
      at: iso(at),
      expires: iso(at + ASK_MS),
      review: `5e771e00-0000-4000-8000-${String(seq).padStart(12, '0')}`,
      nextRequest: `ask-confirm-${String(seq).padStart(6, '0')}`,
    };
    reviews.set(value, confirm);
    return Promise.resolve({ ok: false, error: confirm });
  };

  return {
    scenario: options.scenario,
    answer: (call, input) => (call === 'control' ? control(input) : null),
  };
}
