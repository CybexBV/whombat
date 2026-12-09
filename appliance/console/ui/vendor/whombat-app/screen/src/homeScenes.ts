/**
 * Pressing a room's scene on a screen (docs/design-handoff/home-automations/ decisions 13 and 16): a Scenes widget's
 * button sends the scene as the screen itself, with a request id of its own, and shows how it went for a few seconds.
 * This is the screen's side of it, pure so it is tested once; the host sends it (`screen.scene`).
 */
import { type ControlClock, newControlRequest, RESEND_AFTER_MS } from './homeControl';

/** What `screen.scene` takes: the Home box's scene id and the press's request id. */
export interface ScreenSceneRequest {
  scene: string;
  request: string;
}

/** What `screen.scene` answered: set, on its way or partly set, or a Home box refusal (its `code`). */
export type ScreenSceneAnswer =
  | { ok: true; outcome: 'confirmed' | 'on_its_way' | 'partly' }
  | { ok: false; error: { code: string } };

/**
 * A press's moment: `sent` until the answer; `done` (a tick) when everything was set or is on its way; `partly` when
 * something didn't report back, or the press didn't go for another reason than the pause.
 */
export interface HomeSceneMoment {
  request: string;
  phase: 'sent' | 'done' | 'partly';
}

/** How long a pressed button shows how it went: a wall screen is shared, so it mustn't linger for the next person. */
export const SCENE_SHOWN_MS = 3000;

const realClock: ControlClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface HomeSceneHooks {
  /** Sends one press as this screen. */
  send(request: ScreenSceneRequest): Promise<ScreenSceneAnswer>;
}

/**
 * A screen's scene presses, one moment per scene. A press while the same scene still waits for its answer sends nothing
 * more; a lost answer is asked again once, with the same request id, which the Home box answers without setting the
 * scene twice. A press the pause refused shows nothing: the screen's next read greys the buttons and says Paused.
 */
export class HomeSceneStore {
  private readonly moments = new Map<string, HomeSceneMoment>();
  private readonly expiries = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly hooks: HomeSceneHooks,
    private readonly clock: ControlClock = realClock,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The scene's moment now (the same object until it changes). */
  moment(scene: string): HomeSceneMoment | undefined {
    return this.moments.get(scene);
  }

  /** A press on a scene's button. */
  press(scene: string): void {
    if (this.moments.get(scene)?.phase === 'sent') return;
    void this.send(scene, newControlRequest(), true);
  }

  /** Lets go of every timer and moment (the screen is drawn no more); answers still on their way are then ignored. */
  dispose(): void {
    for (const t of this.expiries.values()) this.clock.clearTimeout(t);
    this.expiries.clear();
    this.moments.clear();
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  private set(scene: string, m: HomeSceneMoment): void {
    this.unexpire(scene);
    this.moments.set(scene, m);
    this.notify();
  }

  private drop(scene: string): void {
    this.unexpire(scene);
    if (this.moments.delete(scene)) this.notify();
  }

  private unexpire(scene: string): void {
    const t = this.expiries.get(scene);
    if (t !== undefined) this.clock.clearTimeout(t);
    this.expiries.delete(scene);
  }

  private async send(scene: string, request: string, first: boolean): Promise<void> {
    const current = () => this.moments.get(scene)?.request === request;
    if (first) this.set(scene, { request, phase: 'sent' });
    let answer: ScreenSceneAnswer;
    try {
      answer = await this.hooks.send({ scene, request });
    } catch {
      if (!current()) return;
      // The answer was lost: once more with the same request id, so the scene isn't set twice.
      if (first) {
        this.clock.setTimeout(() => {
          if (current()) void this.send(scene, request, false);
        }, RESEND_AFTER_MS);
        return;
      }
      answer = { ok: false, error: { code: 'failed' } };
    }
    if (!current()) return;
    if (!answer.ok && answer.error.code === 'paused') {
      this.drop(scene);
      return;
    }
    const phase = answer.ok && answer.outcome !== 'partly' ? 'done' : 'partly';
    this.set(scene, { request, phase });
    this.expiries.set(
      scene,
      this.clock.setTimeout(() => {
        this.expiries.delete(scene);
        if (this.moments.get(scene)?.request === request) this.drop(scene);
      }, SCENE_SHOWN_MS),
    );
  }
}

/**
 * How many of a room's scenes a Scenes widget shows at its size, and in how many columns: two side by side, four in a
 * widget six cells wide; a row per cell high, at most four. Small (2 × 1) shows two, Normal (3 × 2) four, Wide (6 × 2)
 * and Tall (3 × 4) eight; more scenes than fit show the first that fit.
 */
export function scenesThatFit(w: number, h: number): { count: number; columns: number } {
  const columns = w >= 5 ? 4 : 2;
  return { count: columns * Math.max(1, Math.min(4, h)), columns };
}
