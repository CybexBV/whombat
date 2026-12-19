/**
 * The made-up Home box's held controls (`./fakeHeldControl`, Home API 2.46) keep to the contract the apps read: `held`,
 * the review and the choice parse as Home's own answers, only a confirmed choice sends the control, once, and the clock
 * story says `untrusted` everywhere Home says it. The apps' review itself is tested in `./heldReview.test.ts`.
 */
import { ControlOutput } from '@whombat/home-api';
import {
  ConfirmControlError,
  confirmControlInput,
  HeldError,
  heldNeedsReview,
  heldReviewRequest,
  TargetChoiceResult,
  TargetReview,
  TargetsPage,
} from '@whombat/home-api/v2';
import { describe, expect, it, vi } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { createFakeHomeApp, FAKE_HELD_TARGETS, FAKE_PILOT_ROOM } from './fake';

// The room design's evening: 22:01:30 in Amsterdam. The other choice ends at 22:15, Home proposes 22:31.
const NOW = new Date('2026-12-12T21:01:30Z');
const OTHER_END = '2026-12-12T21:15:00.000Z';
const PROPOSED_END = '2026-12-12T21:31:00.000Z';

type App = ReturnType<typeof createFakeHomeApp>;

const call = (app: App, name: string, input: Record<string, unknown>) =>
  app.session.call(name as never, input as never) as Promise<unknown>;

/** The `held` a control answers, parsed as the contract has it. */
async function heldOf(app: App, input: Record<string, unknown>): Promise<HeldError> {
  const refused = await call(app, 'control', input).then(
    () => null,
    (e: unknown) => e,
  );
  expect(refused).toBeInstanceOf(HomeBoxV2Error);
  return HeldError.parse((refused as HomeBoxV2Error).error);
}

async function ceilingOn(app: App): Promise<boolean | undefined> {
  const page = (await call(app, 'room', { room: 'kitchen' })) as {
    groups: { devices: { id: string; main?: { reading?: { kind: string; on?: boolean } } }[] }[];
  };
  const ceiling = page.groups.flatMap((g) => g.devices).find((d) => d.id === 'kitchen-ceiling');
  return ceiling?.main?.reading?.on;
}

describe('the made-up Home box’s held controls (Home API 2.46)', () => {
  it('requires the latest exact thermostat review and gives the same answer on a repeated confirmation', async () => {
    let now = NOW.getTime();
    const app = createFakeHomeApp({ as: 'member', now: () => new Date(now), held: 'ask' });
    const press = { device: 'kitchen-thermostat', control: 'set-to', value: 22 };
    const value = 'kitchen-thermostat.set-to';
    async function ask(request: string) {
      const error = await call(app, 'control', { ...press, request }).catch((e: HomeBoxV2Error) => e.error);
      const review = ConfirmControlError.parse(error);
      expect(review).toMatchObject({
        name: 'Thermostat',
        setting: 'Set to',
        set: press.value,
        request,
        value,
      });
      const next = confirmControlInput(review, { value, request, set: press.value });
      if (!next) throw new Error('Review did not match the press');
      return next;
    }
    const expired = { error: { code: 'expired' } };
    const first = await ask('first-thermostat');
    const second = await ask('second-thermostat');
    await expect(call(app, 'control', first)).rejects.toMatchObject(expired);
    await expect(call(app, 'control', { ...second, value: 23 })).rejects.toMatchObject(expired);
    const late = await ask('late-thermostat');
    now += 30_000;
    await expect(call(app, 'control', late)).rejects.toMatchObject(expired);
    const current = await ask('current-thermostat');
    expect(ControlOutput.parse(await call(app, 'control', current))).toMatchObject({
      value,
      request: current.request,
      again: false,
    });
    expect(ControlOutput.parse(await call(app, 'control', current))).toMatchObject({
      value,
      request: current.request,
      again: true,
    });
  });

  it('holds a control on another’s choice, and sends it only when the person confirms, once', async () => {
    const app = createFakeHomeApp({ as: 'member', now: () => NOW, held: 'another' });
    expect(await ceilingOn(app)).toBe(true);
    const tap = { device: 'kitchen-ceiling', control: 'on', value: false, request: 'tap-ceiling-0001' };
    const held = await heldOf(app, tap);
    expect(heldNeedsReview(held)).toBe(true);
    expect(held).toMatchObject({
      value: 'kitchen-ceiling.on',
      request: tap.request,
      target: FAKE_HELD_TARGETS[0].target,
      name: 'Ceiling',
      intent: { action: 'power', value: false },
      clock: 'trusted',
    });

    // Home's review of the same change: the other choice's end and Home's proposal.
    const asked = heldReviewRequest(held, 'review-ceiling-0001');
    const review = TargetReview.parse(await call(app, 'targets.review', asked));
    expect(review).toMatchObject({
      status: 'review',
      request: asked,
      current: { kind: 'timer', at: OTHER_END },
      proposed: { kind: 'timer', at: PROPOSED_END },
      confirm: true,
    });
    if (review.status !== 'review') throw new Error('no review');

    // Not confirmed: refused, nothing sent, and the next tap is held again.
    const unconfirmed = { review: review.review, request: asked.request, confirmed: false };
    expect(TargetChoiceResult.parse(await call(app, 'targets.choose', unconfirmed))).toEqual({
      status: 'refused',
      problem: 'confirmation_required',
    });
    const again = await heldOf(app, { ...tap, request: 'tap-ceiling-0002' });
    expect(again.revision).toBe(held.revision);

    const second = heldReviewRequest(again, 'review-ceiling-0002');
    const reviewed = TargetReview.parse(await call(app, 'targets.review', second));
    if (reviewed.status !== 'review') throw new Error('no review');
    const choice = { review: reviewed.review, request: second.request, confirmed: true };
    const accepted = TargetChoiceResult.parse(await call(app, 'targets.choose', choice));
    expect(accepted).toMatchObject({
      status: 'accepted',
      request: second.request,
      revision: held.revision + 1,
      decision: { request: second.request, requested: { action: 'power', value: false } },
      hold: { origin: 'yours', end: { kind: 'timer', at: PROPOSED_END } },
    });
    // The same choice again answers as before and sends nothing more.
    expect(await call(app, 'targets.choose', choice)).toEqual(accepted);
    await vi.waitFor(async () => expect(await ceilingOn(app)).toBe(false), { timeout: 3000 });

    // The person's own choice stands now: their next control goes straight through.
    await expect(
      call(app, 'control', { ...tap, value: true, request: 'tap-ceiling-0003' }),
    ).resolves.toBeTruthy();
  });

  it('holds a blind’s slider and Stop, not its up and down, and an older Home box holds nothing', async () => {
    const app = createFakeHomeApp({ as: 'member', now: () => NOW, held: 'another' });
    const stop = await heldOf(app, {
      device: 'kitchen-blind',
      control: 'move',
      value: 'stop',
      request: 'stop-blind-0001',
    });
    expect(stop).toMatchObject({ name: 'Garden blind', intent: { action: 'stop', value: 'stop' } });
    const moved = await heldOf(app, {
      device: 'living-blind',
      control: 'position',
      value: 80,
      request: 'move-blind-0001',
    });
    expect(moved).toMatchObject({ name: 'Front blind', intent: { action: 'position', value: 80 } });
    await expect(
      call(app, 'control', {
        device: 'kitchen-blind',
        control: 'move',
        value: 'up',
        request: 'up-blind-0001',
      }),
    ).resolves.toBeTruthy();

    const older = createFakeHomeApp({ as: 'member', now: () => NOW, held: 'another', minor: 44 });
    await expect(
      call(older, 'control', {
        device: 'kitchen-ceiling',
        control: 'on',
        value: false,
        request: 'tap-older-0001',
      }),
    ).resolves.toBeTruthy();
  });

  it('while Home’s clock isn’t set, the held answer and the room’s pages say so', async () => {
    const app = createFakeHomeApp({
      as: 'member',
      now: () => NOW,
      held: 'another',
      clock: 'untrusted',
      room: 'wall',
    });
    const held = await heldOf(app, {
      device: 'kitchen-ceiling',
      control: 'on',
      value: false,
      request: 'tap-clock-0001',
    });
    expect(held.clock).toBe('untrusted');
    const page = TargetsPage.parse(await call(app, 'targets', { room: FAKE_PILOT_ROOM }));
    expect(page.clock).toBe('untrusted');

    const set = createFakeHomeApp({ as: 'member', now: () => NOW, room: 'wall' });
    const before = TargetsPage.parse(await call(set, 'targets', { room: FAKE_PILOT_ROOM }));
    expect(before.clock).toBeUndefined();
  });
});
