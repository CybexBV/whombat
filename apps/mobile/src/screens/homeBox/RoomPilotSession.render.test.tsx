/**
 * The pilot room on the phone across a change of session: what one session said or asked never shows in the next, not
 * even the same person's after a reconnect, and nothing is sent again by itself. The room is the made-up living room
 * (`createFakeHomeApp`); its words come from the shared catalog, so these check facts, not sentences.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { type HomeAppSession, HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { type HomeAppApi, homeAppApi, homeRoomWords } from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeRoomScenario } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient, type RoomPilotHere } from '@whombat/client/home-box-app/react';
import { describe, expect, it } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { RoomPilotHost, RoomPilotSection } from './RoomPilot';

const NOW = Date.parse('2026-12-12T21:01:30Z');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' } as const;
const w = homeRoomWords('en');

/**
 * The made-up living room for a member, in a sealed session that can be replaced as a reconnect does. `hold(call)` lets
 * Home take that call at once and keeps its answer back until `release`.
 */
function world(scenario: FakeRoomScenario) {
  const fake = createFakeHomeApp({ as: 'member', room: scenario, now: () => new Date(NOW) });
  let current: HomeAppSession | null = fake.session;
  const sealed = homeAppApi(() => current);
  const calls: string[] = [];
  const denied = new Set<string>();
  const gates = new Map<string, { gate: Promise<void>; asked: () => void }>();
  const app: HomeAppApi = {
    reviewSession: () => sealed.reviewSession?.() ?? null,
    call: ((name: string, input: unknown) => {
      calls.push(name);
      const answer: Promise<unknown> = denied.has(name)
        ? Promise.reject(new HomeBoxV2Error({ code: 'not_allowed', need: 'member' }))
        : sealed.call(name as never, input as never);
      const settled = answer.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      const held = gates.get(name);
      gates.delete(name);
      held?.asked();
      return (held?.gate ?? Promise.resolve())
        .then(() => settled)
        .then((out) => ('error' in out ? Promise.reject(out.error) : out.value));
    }) as HomeAppApi['call'],
  };
  const here: RoomPilotHere = { app, connection: fake.connection, minor: 46 };
  const qc = makeHomeBoxQueryClient();
  // A new element each time, as the app's own page draws when its connection changes.
  const page = () => (
    <QueryClientProvider client={qc}>
      <RoomPilotHost here={here} room="living-room" roomName="Living room" o={O}>
        {(pilot) => <RoomPilotSection pilot={pilot} roomName="Living room" floor={null} locale="en" />}
      </RoomPilotHost>
    </QueryClientProvider>
  );
  return {
    page,
    denied,
    sent: () => calls.filter((c) => c === 'targets.choose' || c === 'lights.off'),
    hold(name: string) {
      let release = () => {};
      let reached = () => {};
      const asked = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      gates.set(name, { gate, asked: reached });
      return { asked, release: () => release() };
    },
    /** The same person again, in a new session. */
    replace() {
      current = { ...fake.session };
    },
  };
}

async function open(room: ReturnType<typeof world>) {
  const screen = await renderOnPhone(room.page());
  const settled = async () => {
    for (let i = 0; i < 20 && !screen.texts().includes('Reading lamp'); i++) await screen.settle();
  };
  await settled();
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  return {
    ...screen,
    button,
    /** The room drawn again after a session change, as the app's connection state does. */
    redraw: () => screen.rerender(room.page()),
  };
}

describe('the pilot room on the phone across a change of session', () => {
  it('drops the last session’s notice once the same person reconnects, and keeps the room', async () => {
    const room = world('wall');
    room.denied.add('targets.review');
    const screen = await open(room);
    await screen.button(`${w.act.turnOff} · Reading lamp`)?.press();
    await screen.settle();
    expect(screen.texts()).toContain(w.notice.notAllowed);
    // Drawn again in the same session, it stays.
    await screen.redraw();
    expect(screen.texts()).toContain(w.notice.notAllowed);
    room.replace();
    await screen.redraw();
    expect(screen.texts()).not.toContain(w.notice.notAllowed);
    expect(screen.texts()).toContain('Reading lamp');
    expect(room.sent()).toEqual([]);
  });

  it('shows nothing in the next session of a review the last one asked', async () => {
    const room = world('wall');
    const screen = await open(room);
    const answer = room.hold('targets.review');
    await screen.button(`${w.act.turnOff} · Reading lamp`)?.press();
    await answer.asked;
    room.replace();
    await screen.redraw();
    answer.release();
    await screen.settle();
    expect(screen.texts()).not.toContain(w.notice.changed);
    expect(screen.all('Modal')).toHaveLength(0);
    expect(screen.button(`${w.act.turnOff} · Reading lamp`)?.disabled).toBe(false);
    expect(room.sent()).toEqual([]);
  });

  it('closes a Good night preview on reconnect without pressing it', async () => {
    const room = world('ready');
    const screen = await open(room);
    await screen.button(w.night.title)?.press();
    await screen.settle();
    expect(screen.button(w.night.start)).toBeTruthy();
    room.replace();
    await screen.redraw();
    expect(screen.all('Modal')).toHaveLength(0);
    expect(room.sent()).toEqual([]);
  });

  it('shows no Good night in the next session for a press the last one sent, and never presses again', async () => {
    const room = world('ready');
    const screen = await open(room);
    await screen.button(w.night.title)?.press();
    const answer = room.hold('lights.off');
    await screen.button(w.night.start)?.press();
    await answer.asked;
    room.replace();
    await screen.redraw();
    answer.release();
    await screen.settle();
    expect(screen.all('Modal')).toHaveLength(0);
    expect(screen.texts()).not.toContain(w.notice.lostNight);
    // Not this session's press: Good night offers its preview again.
    expect(screen.button(w.night.title)).toBeTruthy();
    expect(room.sent()).toEqual(['lights.off']);
  });
});
