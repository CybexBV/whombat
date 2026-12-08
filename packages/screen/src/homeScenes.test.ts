/**
 * A room's scenes on a screen (docs/design-handoff/home-automations/ decision 16): how many buttons fit a size, and what
 * a press sends and shows between the touch and a few seconds after the Home box's answer.
 */
import { describe, expect, it } from 'vitest';
import type { ControlClock } from './homeControl';
import { RESEND_AFTER_MS } from './homeControl';
import {
  HomeSceneStore,
  SCENE_SHOWN_MS,
  type ScreenSceneAnswer,
  type ScreenSceneRequest,
  scenesThatFit,
} from './homeScenes';

/** A clock the test turns by hand. */
function manualClock() {
  let t = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: ControlClock = {
    now: () => t,
    setTimeout: (fn, ms) => {
      timers.set(++id, { at: t + ms, fn });
      return id;
    },
    clearTimeout: (h) => {
      timers.delete(h as number);
    },
  };
  const advance = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]);
      t = next[1].at;
      next[1].fn();
      await flush();
    }
    t = end;
    await flush();
  };
  return { clock, advance };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** A store whose sends the test answers one by one. */
function storeWith() {
  const sent: ScreenSceneRequest[] = [];
  const answers: Array<(a: ScreenSceneAnswer | Error) => void> = [];
  const { clock, advance } = manualClock();
  const store = new HomeSceneStore(
    {
      send: (request) => {
        sent.push(request);
        return new Promise((resolve, reject) => {
          answers.push((a) => (a instanceof Error ? reject(a) : resolve(a)));
        });
      },
    },
    clock,
  );
  const answer = async (a: ScreenSceneAnswer | Error) => {
    answers.shift()?.(a);
    await flush();
  };
  return { store, sent, answer, advance };
}

const DINNER = 'hs_kitchendinneraaa';

describe('scenesThatFit', () => {
  it('shows 2 on Small, 4 on Normal and 8 on Wide and Tall', () => {
    expect(scenesThatFit(2, 1).count).toBe(2);
    expect(scenesThatFit(3, 2).count).toBe(4);
    expect(scenesThatFit(6, 2)).toEqual({ count: 8, columns: 4 });
    expect(scenesThatFit(3, 4)).toEqual({ count: 8, columns: 2 });
  });
});

describe('HomeSceneStore', () => {
  it('sends a press once with a request id of its own and ticks for three seconds', async () => {
    const { store, sent, answer, advance } = storeWith();
    store.press(DINNER);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.scene).toBe(DINNER);
    expect(sent[0]?.request).toEqual(expect.any(String));
    expect(store.moment(DINNER)?.phase).toBe('sent');
    // A second touch while it waits sends nothing more.
    store.press(DINNER);
    expect(sent).toHaveLength(1);
    await answer({ ok: true, outcome: 'on_its_way' });
    expect(store.moment(DINNER)?.phase).toBe('done');
    await advance(SCENE_SHOWN_MS - 1);
    expect(store.moment(DINNER)?.phase).toBe('done');
    await advance(1);
    expect(store.moment(DINNER)).toBeUndefined();
    // A new press is a new request.
    store.press(DINNER);
    expect(sent[1]?.request).not.toBe(sent[0]?.request);
  });

  it('asks again once with the same id when the answer is lost', async () => {
    const { store, sent, answer, advance } = storeWith();
    store.press(DINNER);
    await answer(new Error('lost'));
    expect(store.moment(DINNER)?.phase).toBe('sent');
    await advance(RESEND_AFTER_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.request).toBe(sent[0]?.request);
    await answer(new Error('lost again'));
    expect(sent).toHaveLength(2);
    expect(store.moment(DINNER)?.phase).toBe('partly');
  });

  it('warns when part of the scene didn’t report back, and shows nothing for a pause', async () => {
    const { store, answer } = storeWith();
    store.press(DINNER);
    await answer({ ok: true, outcome: 'partly' });
    expect(store.moment(DINNER)?.phase).toBe('partly');
    const paused = storeWith();
    paused.store.press(DINNER);
    await paused.answer({ ok: false, error: { code: 'paused' } });
    expect(paused.store.moment(DINNER)).toBeUndefined();
  });
});
