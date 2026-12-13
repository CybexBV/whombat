/**
 * Switching the home from a screen (docs/decisions/home.md): the rows and figures
 * of a Home widget carry their device and the words of what they may set, and a touch sends `screen.control` as the
 * screen itself. This is the screen's side of it, pure so it is tested once: how it paces what it sends, after the Home
 * section's controls (docs/design-handoff/home-controls/NOTES.md decision 7), and what a control shows between the
 * touch and the device's own report.
 *
 * A control never runs ahead of its device (decision 4): what was asked shows as a waiting look until the device says
 * so; a confirmed answer carries what the device reported, which shows until the screen's next read agrees.
 */

/** A value a control sends: on or off, open or closed, a number, a state's word. */
export type HomeControlValue = boolean | number | string;

/** What `screen.control` takes: the device, its value's own word, what is wanted and a request id of its own. */
export interface ScreenControlRequest {
  device: string;
  control: string;
  value: HomeControlValue;
  request: string;
}

/** A device's reading in an answer, as far as the screen reads it. */
export type ScreenControlReading =
  | { kind: 'number'; value: number }
  | { kind: 'on'; on: boolean }
  | { kind: 'open'; open: boolean }
  | { kind: 'state'; state: string }
  | { kind: 'presence'; present: boolean }
  | { kind: 'colour'; hue: number; saturation: number };

/** What `screen.control` answered: confirmed or on its way, or a Home box refusal (its `code`, and `why` for some). */
export type ScreenControlAnswer =
  | { ok: true; outcome: 'confirmed' | 'on_its_way'; reading?: ScreenControlReading | null | undefined }
  | { ok: false; error: { code: string; why?: string | undefined } };

/**
 * What a control is: a light's switch, a dimmer's brightness, a blind's “how far closed”, a set point's minus and plus,
 * a door's or gate's open. A number keeps to `min`…`max` in `step`s (the row's percent, the set point's own range).
 */
export interface HomeControlTarget {
  device: string;
  control: string;
  kind: 'switch' | 'dimmer' | 'blind' | 'setpoint' | 'door';
  min: number;
  max: number;
  step: number;
}

/** A percent a row's dimmer or blind sets: 0 to 100 in steps of one, as the Home box words its rows. */
export const PERCENT = { min: 0, max: 100, step: 1 } as const;

/** Why a control didn't go, in a word on its row. */
export type HomeControlRefusal = 'paused' | 'no_answer' | 'not_confirmed' | 'unlock' | 'failed';

/** One control's moment: asked, answered, refused. Kept per value (`device.control`), the newest only. */
export interface HomeControlMoment {
  request: string;
  want: HomeControlValue;
  /** `held`: minus or plus tapped, waiting for another tap; `sent`: no answer yet. */
  phase: 'held' | 'sent' | 'confirmed' | 'on_its_way' | 'refused';
  /** What the device reported in a confirmed answer. */
  reported?: HomeControlValue | undefined;
  refusal?: HomeControlRefusal | undefined;
}

/** What a control draws now. */
export interface HomeControlShown {
  /** What was asked and isn't reported yet: drawn hollow, never as the value. */
  want: HomeControlValue | null;
  /** What the device reported in its answer, before the screen's next read has it: drawn as the value. */
  value: HomeControlValue | null;
  /** The word under the value. */
  line: { word: 'waiting' | 'onItsWay' | HomeControlRefusal; warn: boolean; busy: boolean } | null;
}

/** Taps on minus or plus this close together go as one; a dimmer sends at most this often while dragged. */
export const CONTROL_PACE_MS = 600;
/** At most this many controls per device in any `CONTROL_WINDOW_MS` (the Home box takes 10). */
export const CONTROL_PER_DEVICE = 8;
export const CONTROL_WINDOW_MS = 5000;
/** A confirmed value shows until the screen's next read has it, at most this long. */
export const CONFIRMED_SHOWN_MS = 12_000;
/** A blind or valve is there within a few minutes or not at all. */
export const ON_ITS_WAY_AT_MOST_MS = 5 * 60_000;
/**
 * A word why a control didn't go stays this long: a wall screen is shared, so it mustn't tell the next person about a
 * touch they didn't make.
 */
export const REFUSAL_SHOWN_MS = 10_000;
/** A lost answer is asked again once, with the same request id, after this long. */
export const RESEND_AFTER_MS = 1000;

export const controlKey = (t: Pick<HomeControlTarget, 'device' | 'control'>) => `${t.device}.${t.control}`;

/** A number kept to its range and its steps (the Home box refuses anything else). */
export function snapControl(t: Pick<HomeControlTarget, 'min' | 'max' | 'step'>, value: number): number {
  const steps = Math.round((value - t.min) / t.step);
  const snapped = Math.min(t.max, Math.max(t.min, t.min + steps * t.step));
  // Steps of 0.5 or 0.1 must not end as 21.499999.
  const decimals = Math.min(6, (String(t.step).split('.')[1] ?? '').length);
  return Number(snapped.toFixed(decimals));
}

/** Minus or plus from a figure: one step of its range, never past its ends. */
export function stepControl(t: HomeControlTarget, from: number, by: -1 | 1): number {
  return snapControl(t, from + by * t.step);
}

/** Whether the device reports what was asked: a percent within one (KNX has 255 steps), a set point within 0.05. */
export function sameControlValue(
  kind: HomeControlTarget['kind'],
  a: HomeControlValue | null | undefined,
  b: HomeControlValue | null | undefined,
): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (typeof a === 'number' && typeof b === 'number')
    return Math.abs(a - b) <= (kind === 'setpoint' ? 0.05 : 1);
  return a === b;
}

/** The value a reading stands for. */
export function readingValue(reading: ScreenControlReading | null | undefined): HomeControlValue | null {
  if (!reading) return null;
  switch (reading.kind) {
    case 'number':
      return reading.value;
    case 'on':
      return reading.on;
    case 'open':
      return reading.open;
    case 'state':
      return reading.state;
    case 'presence':
    case 'colour':
      return null;
  }
}

/** Why the Home box refused, in the screen's word for it. */
export function refusalOf(error: { code: string; why?: string | undefined }): HomeControlRefusal {
  if (error.code === 'paused') return 'paused';
  if (error.code === 'unreachable') return 'no_answer';
  if (error.code === 'not_confirmed') return 'not_confirmed';
  if (error.code === 'not_controllable' && error.why === 'unlock_first') return 'unlock';
  return 'failed';
}

/**
 * What a control draws, from its moment and what the screen's view reports now; null when there is nothing to add to
 * the view (no moment, or the device reports what was asked).
 */
export function controlShown(
  kind: HomeControlTarget['kind'],
  m: HomeControlMoment | undefined,
  reported: HomeControlValue | null | undefined,
): HomeControlShown | null {
  if (!m) return null;
  switch (m.phase) {
    case 'held':
    case 'sent':
      return { want: m.want, value: null, line: { word: 'waiting', warn: false, busy: true } };
    case 'confirmed': {
      const value = m.reported ?? m.want;
      if (sameControlValue(kind, value, reported)) return null;
      return { want: null, value, line: null };
    }
    case 'on_its_way':
      if (sameControlValue(kind, m.want, reported)) return null;
      return { want: m.want, value: null, line: { word: 'onItsWay', warn: false, busy: true } };
    case 'refused': {
      const r = m.refusal ?? 'failed';
      return {
        want: null,
        value: null,
        line: { word: r, warn: r === 'not_confirmed' || r === 'no_answer', busy: false },
      };
    }
  }
}

/** A new request id for each control sent (sent again only after a lost answer). */
export function newControlRequest(): string {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return `s${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}`;
}

export interface ControlClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realClock: ControlClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface HomeControlHooks {
  /** Sends one control as this screen. */
  send(request: ScreenControlRequest): Promise<ScreenControlAnswer>;
  /** An answer came: the host reads the screen again at once, so the device's report shows. */
  onAnswer?(): void;
  /** A door or gate asked to be unlocked first: the host shows its PIN pad. */
  onUnlock?(): void;
}

/**
 * A screen's controls: what each value shows between a touch and the device's report, and how they are sent. `tap`
 * sends at once (a switch, a door); `drag` while a dimmer is dragged, at most every 0.6 s; `release` the last value when
 * let go (a blind sends only this); `step` waits 0.6 s for another tap on minus or plus. Whatever is sent keeps within 8
 * per device in any 5 s: past that it waits its turn and only the newest value of each waits.
 */
export class HomeControlStore {
  private readonly moments = new Map<string, HomeControlMoment>();
  private readonly expiries = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();
  private readonly sentAt = new Map<string, number[]>();
  private readonly waiting = new Map<string, { target: HomeControlTarget; value: HomeControlValue }>();
  private readonly deviceTimers = new Map<string, unknown>();
  private readonly drags = new Map<
    string,
    { lastAt: number; lastValue: HomeControlValue | null; timer: unknown; next: HomeControlValue | null }
  >();
  private readonly steps = new Map<string, unknown>();

  constructor(
    private readonly hooks: HomeControlHooks,
    private readonly clock: ControlClock = realClock,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The value's moment now (the same object until it changes). */
  moment(key: string): HomeControlMoment | undefined {
    return this.moments.get(key);
  }

  /** The device reports what was asked: the moment is done, so a later change by something else isn't taken for it. */
  settle(key: string, request: string): void {
    const m = this.moments.get(key);
    if (!m || m.request !== request || m.phase === 'held' || m.phase === 'sent') return;
    this.drop(key);
  }

  /** A tap: a switch, a door. */
  tap(target: HomeControlTarget, value: HomeControlValue): void {
    this.cancelGesture(controlKey(target));
    this.deliver(target, value);
  }

  /** A dimmer moved under the finger. */
  drag(target: HomeControlTarget, value: number): void {
    const key = controlKey(target);
    const v = snapControl(target, value);
    const now = this.clock.now();
    const d = this.drags.get(key) ?? {
      lastAt: Number.NEGATIVE_INFINITY,
      lastValue: null,
      timer: null,
      next: null,
    };
    this.drags.set(key, d);
    if (now - d.lastAt >= CONTROL_PACE_MS && d.timer === null) {
      d.lastAt = now;
      d.lastValue = v;
      this.deliver(target, v);
      return;
    }
    d.next = v;
    if (d.timer === null)
      d.timer = this.clock.setTimeout(
        () => {
          d.timer = null;
          if (d.next === null) return;
          const next = d.next;
          d.next = null;
          d.lastAt = this.clock.now();
          d.lastValue = next;
          this.deliver(target, next);
        },
        CONTROL_PACE_MS - (now - d.lastAt),
      );
  }

  /** Let go (or a key pressed): the last value goes, unless the drag just sent it. */
  release(target: HomeControlTarget, value: number): void {
    const key = controlKey(target);
    const v = snapControl(target, value);
    const d = this.drags.get(key);
    this.cancelGesture(key);
    if (d && d.lastValue === v) return;
    this.deliver(target, v);
  }

  /** Minus or plus: shows the figure at once as asked, and sends the last one 0.6 s after the last tap. */
  step(target: HomeControlTarget, value: number): void {
    const key = controlKey(target);
    const v = snapControl(target, value);
    const before = this.steps.get(key);
    if (before !== undefined) this.clock.clearTimeout(before);
    this.unexpire(key);
    this.set(key, { request: '', want: v, phase: 'held' });
    this.steps.set(
      key,
      this.clock.setTimeout(() => {
        this.steps.delete(key);
        this.deliver(target, v);
      }, CONTROL_PACE_MS),
    );
  }

  /**
   * Lets go of every timer and moment (the screen is drawn no more); answers still on their way are then ignored. It
   * stays usable, as React may draw the same screen again.
   */
  dispose(): void {
    for (const d of this.drags.values()) if (d.timer !== null) this.clock.clearTimeout(d.timer);
    for (const t of this.steps.values()) this.clock.clearTimeout(t);
    for (const t of this.deviceTimers.values()) this.clock.clearTimeout(t);
    for (const t of this.expiries.values()) this.clock.clearTimeout(t);
    this.drags.clear();
    this.steps.clear();
    this.deviceTimers.clear();
    this.expiries.clear();
    this.waiting.clear();
    this.moments.clear();
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  private set(key: string, m: HomeControlMoment): void {
    this.moments.set(key, m);
    this.notify();
  }

  private drop(key: string): void {
    this.unexpire(key);
    if (this.moments.delete(key)) this.notify();
  }

  private unexpire(key: string): void {
    const t = this.expiries.get(key);
    if (t !== undefined) this.clock.clearTimeout(t);
    this.expiries.delete(key);
  }

  /** The moment goes by itself after `ms`, unless another control on the same value came first. */
  private expire(key: string, request: string, ms: number): void {
    this.unexpire(key);
    this.expiries.set(
      key,
      this.clock.setTimeout(() => {
        this.expiries.delete(key);
        if (this.moments.get(key)?.request === request) this.drop(key);
      }, ms),
    );
  }

  private cancelGesture(key: string): void {
    const d = this.drags.get(key);
    if (d?.timer != null) this.clock.clearTimeout(d.timer);
    this.drags.delete(key);
    const s = this.steps.get(key);
    if (s !== undefined) this.clock.clearTimeout(s);
    this.steps.delete(key);
  }

  private recent(device: string): number[] {
    const now = this.clock.now();
    const list = (this.sentAt.get(device) ?? []).filter((t) => now - t < CONTROL_WINDOW_MS);
    this.sentAt.set(device, list);
    return list;
  }

  private deliver(target: HomeControlTarget, value: HomeControlValue): void {
    const recent = this.recent(target.device);
    if (recent.length < CONTROL_PER_DEVICE && !this.deviceTimers.has(target.device)) {
      recent.push(this.clock.now());
      void this.send(target, value, newControlRequest(), true);
      return;
    }
    // Past the limit: the newest value of each value waits for the device's next free turn.
    const key = controlKey(target);
    this.waiting.set(key, { target, value });
    this.unexpire(key);
    this.set(key, { request: '', want: value, phase: 'held' });
    if (this.deviceTimers.has(target.device)) return;
    const oldest = recent[0] ?? this.clock.now();
    const wait = Math.max(0, CONTROL_WINDOW_MS - (this.clock.now() - oldest));
    this.deviceTimers.set(
      target.device,
      this.clock.setTimeout(() => {
        this.deviceTimers.delete(target.device);
        const ready = [...this.waiting.entries()].filter(([, w]) => w.target.device === target.device);
        for (const [k] of ready) this.waiting.delete(k);
        for (const [, w] of ready) this.deliver(w.target, w.value);
      }, wait),
    );
  }

  private async send(
    target: HomeControlTarget,
    value: HomeControlValue,
    request: string,
    first: boolean,
  ): Promise<void> {
    const key = controlKey(target);
    const current = () => this.moments.get(key)?.request === request;
    if (first) {
      this.unexpire(key);
      this.set(key, { request, want: value, phase: 'sent' });
    }
    let answer: ScreenControlAnswer;
    try {
      answer = await this.hooks.send({ device: target.device, control: target.control, value, request });
    } catch {
      if (!current()) return;
      // The answer was lost: once more with the same request id, which the Home box answers without sending again.
      if (first) {
        this.clock.setTimeout(() => {
          if (current()) void this.send(target, value, request, false);
        }, RESEND_AFTER_MS);
        return;
      }
      answer = { ok: false, error: { code: 'failed' } };
    }
    if (!current()) return;
    this.hooks.onAnswer?.();
    if (answer.ok) {
      const reported = answer.outcome === 'confirmed' ? (readingValue(answer.reading) ?? value) : undefined;
      this.set(key, { request, want: value, phase: answer.outcome, reported });
      this.expire(key, request, answer.outcome === 'confirmed' ? CONFIRMED_SHOWN_MS : ON_ITS_WAY_AT_MOST_MS);
      return;
    }
    const refusal = refusalOf(answer.error);
    this.set(key, { request, want: value, phase: 'refused', refusal });
    this.expire(key, request, REFUSAL_SHOWN_MS);
    if (refusal === 'unlock') this.hooks.onUnlock?.();
  }
}
