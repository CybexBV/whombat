/**
 * Every state of a run has a way out and says what is so: a try that is called off, an offer that is old, a clock that is off,
 * a yes that ended, a box that is busy, and somebody else signing in.
 */
import { PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { bringAlongWords } from './bringAlong';
import { FAKE_BRING_CONNECTIONS as HAS } from './fakeBringAlong';
import { type BringBetween, bringWorld } from './fakeBringWorld';

const _away = () => new HomeBoxV2Error({ code: 'unreachable', since: '2026-12-23T09:00:00Z' });
const setup = (ask: { call: string; action: string | undefined }, action: string) =>
  ask.call === 'connections.setup' && ask.action === action;
const _w = bringAlongWords('en');
const tick = (ms = 5) => new Promise((done) => setTimeout(done, ms));
/** Holds the first call it is about until it is let go. */
function hold(which: (ask: Parameters<BringBetween>[0]) => boolean) {
  let letGo = () => {};
  let held = false;
  const between: BringBetween = async (ask) => {
    if (!held && which(ask)) {
      held = true;
      await new Promise<void>((done) => {
        letGo = done;
      });
    }
    return ask.go();
  };
  return { between, go: () => letGo(), isHeld: () => held };
}

describe('somebody else on the same connection', () => {
  it('sees nothing of the one before, and what they switch is theirs', async () => {
    const at = bringWorld({ has: [HAS.victron, HAS.protect] });
    await at.choose({ on: true, handled: [] });
    await at.run.start({ whombat: at.whombat, items: (await at.read()).slice(0, 1) });
    at.run.use({ homeName: 'Linden Lane', passkeys: { platform: null } });
    expect(at.run.state().rows).toHaveLength(1);
    // The connection drops for a moment: that is still the same person.
    at.signIn(null);
    expect(at.run.state().rows).toHaveLength(1);
    at.signIn(PEOPLE.ines.person);
    expect(at.run.state()).toEqual({ phase: 'idle', prompt: false, problem: null, rows: [], offer: null });
    expect(await at.run.undo('con_victron')).toBe(false);
    expect(await at.has()).toEqual(['c-victron']);
    await at.run.remember(at.whombat, { on: false });
    expect((await at.remembered())?.on).toBe(false);
    at.signIn(PEOPLE.mara.person);
    expect(at.run.state().rows).toEqual([]);
  });

  it('isn’t who a run of the one before goes on for', async () => {
    const stuck = hold((ask) => setup(ask, 'begin'));
    const at = bringWorld({ has: [HAS.protect], between: stuck.between });
    const run = at.start();
    while (!stuck.isHeld()) await tick();
    at.signIn(PEOPLE.ines.person);
    expect(at.run.state().phase).toBe('idle');
    at.signIn(PEOPLE.mara.person);
    // Mara is back, but what she began before somebody else was here isn't.
    expect(at.run.state().phase).toBe('idle');
    stuck.go();
    await run;
    expect(at.calls('whombat')).toEqual(['bring.begin']);
    expect(await at.has()).toEqual([]);
    expect(at.run.state().rows).toEqual([]);
  });
});
