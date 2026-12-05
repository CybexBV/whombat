/** The desk screen in the demo world (desk-display-android.md AP-3061): every state reads as `desk.get` answers it. */
import { DeskScreen, deskErrorCode, deskUnlockRequest } from '@whombat/client/desk';
import { describe, expect, it } from 'vitest';
import { createDemoDesk, DESK_DEMO_STATES, type DeskDemoState, deskDemoSetup } from './desk';

const me = { id: 'prn_mara', name: 'Mara' };
const NOW = Date.parse('2026-09-23T12:05:00Z');

function world(state: DeskDemoState = 'unpaired') {
  let now = NOW;
  const timers: { fn: () => void; at: number }[] = [];
  const demo = createDemoDesk({
    now: () => now,
    me,
    state,
    unlockAfterPairMs: 5_000,
    setTimer: (fn, ms) => {
      const t = { fn, at: now + ms };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      const i = timers.indexOf(t as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now)) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
  };
  return { demo, advance, now: () => now };
}

describe('the demo desk’s states', () => {
  it.each(DESK_DEMO_STATES)('%s answers desk.get in the contract’s shape', async (state) => {
    const { demo } = world(state);
    const screen = await demo.api.get();
    expect(DeskScreen.safeParse(screen).success).toBe(true);
  });

  it('turns a virtual machine’s screen on (paired with you, no PIN) and asks to unlock once', async () => {
    const { demo, advance, now } = world('vm');
    const on = await demo.api.setScreen(true);
    expect(on.paired).toMatchObject({ personId: me.id, hasPin: false });
    advance(5_000);
    expect(deskUnlockRequest(await demo.api.get(), now())).not.toBeNull();
    const off = await demo.api.setScreen(false);
    expect(off).toMatchObject({ on: false, paired: null });
    expect(deskDemoSetup('vm', { me, now: NOW }).power).toBeNull();
  });
});

describe('pairing the demo desk', () => {
  it('refuses an easy PIN, takes the letters the screen shows, then asks to unlock once', async () => {
    const { demo, advance, now } = world();
    let changes = 0;
    demo.onChange(() => changes++);
    await demo.api.startPairing();
    const letters = demo.screen().letters();
    expect(letters).toMatch(/^[A-Z]{4}$/);
    // A PIN that is too easy is refused before the letters are tried.
    const easy = await demo.api.pair({ code: 'ABCD', pin: '1111' }).catch((error: unknown) => error);
    expect(deskErrorCode(easy)).toBe('easy_pin');
    const wrong = await demo.api.pair({ code: 'ABCD', pin: '2580' }).catch((error: unknown) => error);
    expect(deskErrorCode(wrong)).toBe('wrong_code');
    expect(wrong).toMatchObject({ details: { triesLeft: 4 } });
    const paired = await demo.api.pair({ code: letters ?? '', pin: '2580' });
    expect(paired.paired?.personId).toBe(me.id);
    expect(changes).toBeGreaterThan(0);
    advance(5_000);
    const request = deskUnlockRequest(await demo.api.get(), now());
    expect(request?.secondsLeft).toBe(120);
    await demo.api.answerUnlock({ id: request?.id ?? '', unlock: true });
    expect((await demo.api.get()).unlockRequest).toBeNull();
    // Once: unpairing and pairing again asks nothing.
    await demo.api.unpair();
    await demo.api.startPairing();
    await demo.api.pair({ code: demo.screen().letters() ?? '', pin: '2580' });
    advance(5_000);
    expect((await demo.api.get()).unlockRequest).toBeNull();
  });
});
