/**
 * The made-up doors refuse and ask what a Home box does: nobody closes one unseen without a sensor that says clear, one
 * button without a contact at its open end has no close, and a yes counts only for what was asked.
 */
import type { AccessActOutput, AccessPoint, HomeCallOutput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp, FAKE_GARAGE, FAKE_GATE } from '../homeBoxApp/fake';
import { createFakeAccess, type FakeAccessSetup } from './fakeAccess';

const NOW = new Date('2026-12-10T18:30:00Z');
const MARA = { person: 'hp_maraokaforaaaaaa', name: 'Mara', role: 'owner' } as const;
type Route = 'home_network' | 'whombat';

function doors(setup: FakeAccessSetup) {
  let now = NOW.getTime();
  const access = createFakeAccess({
    now: () => new Date(now),
    setup,
    here: true,
    people: () => [MARA],
  });
  let n = 0;
  const point = (device: string, route: Route = 'home_network'): AccessPoint => {
    const a = access.answer('access', { device }, { ...MARA, route });
    if (!a?.ok) throw new Error('no answer');
    const p = (a.output as HomeCallOutput<'access'>).points[0];
    if (!p) throw new Error('no door');
    return p;
  };
  const ask = (device: string, action: string, more: object = {}, route: Route = 'home_network') => {
    const seen = point(device, route).state;
    const a = access.answer(
      'access.act',
      { request: `app-${String(++n).padStart(12, '0')}`, device, action, seen, ...more } as never,
      { ...MARA, route },
    );
    if (!a?.ok) throw new Error('no answer');
    return a.output as AccessActOutput;
  };
  const offered = (device: string, route?: Route) =>
    Object.fromEntries(point(device, route).actions.map((x) => [x.action, x.blocked]));
  return { access, point, ask, offered, later: (ms: number) => (now += ms) };
}
const asked = (a: AccessActOutput) => {
  if (a.status !== 'confirm') throw new Error(`${a.status}, not a question`);
  return a;
};

describe('closing a gate unseen', () => {
  it('needs a sensor that says clear; at home it closes without one', () => {
    const d = doors({ story: 'bare' });
    expect(d.offered(FAKE_GARAGE, 'whombat').close).toBe('beam_silent');
    expect(d.ask(FAKE_GARAGE, 'close', {}, 'whombat')).toMatchObject({
      status: 'refused',
      why: 'beam_silent',
    });
    expect(d.ask(FAKE_GARAGE, 'close')).toMatchObject({ status: 'sent' });
  });

  it('is refused away while the sensor says nothing, and asks at home', () => {
    const d = doors({ story: 'openLong' });
    d.access.set(FAKE_GARAGE, { beam: 'silent' });
    expect(d.ask(FAKE_GARAGE, 'close', {}, 'whombat')).toMatchObject({ why: 'beam_silent' });
    expect(asked(d.ask(FAKE_GARAGE, 'close')).warnings).toEqual(['no_beam']);
    d.access.set(FAKE_GARAGE, { beam: 'clear' });
    expect(asked(d.ask(FAKE_GARAGE, 'close', {}, 'whombat')).warnings).toEqual(['away']);
  });
});

describe('one button without a contact at the open end', () => {
  it('has no close: a press there is an opening that asks both', () => {
    const d = doors({ story: 'bare' });
    expect(d.offered(FAKE_GATE)).toEqual({ press: null });
    expect(d.ask(FAKE_GATE, 'close')).toMatchObject({ status: 'refused', why: 'unknown_state' });
    expect(asked(d.ask(FAKE_GATE, 'press')).warnings).toEqual(['either_way', 'opens']);
    expect(d.ask(FAKE_GATE, 'press', {}, 'whombat')).toMatchObject({ why: 'beam_silent' });
  });

  it('closes from an open end that a contact proves', () => {
    const d = doors({ story: 'beamBlocked' });
    expect(d.offered(FAKE_GATE)).toEqual({ close: 'obstructed' });
    d.access.set(FAKE_GATE, { beam: 'clear' });
    expect(d.ask(FAKE_GATE, 'close')).toMatchObject({ status: 'sent' });
  });
});

describe('a yes', () => {
  it('counts for the question that was asked', () => {
    const d = doors({ story: 'closed' });
    const q = asked(d.ask(FAKE_GATE, 'open'));
    expect(d.ask(FAKE_GATE, 'open', { review: q.review, request: q.next })).toMatchObject({ status: 'sent' });
  });

  it('is void once there is something else to say, or it comes in another way', () => {
    const d = doors({ story: 'openLong' });
    const q = asked(d.ask(FAKE_GARAGE, 'close', {}, 'whombat'));
    expect(d.ask(FAKE_GARAGE, 'close', { review: q.review, request: q.next })).toMatchObject({
      why: 'changed',
    });
    d.access.set(FAKE_GARAGE, { beam: 'silent' });
    const again = asked(d.ask(FAKE_GARAGE, 'close'));
    d.access.set(FAKE_GARAGE, { beam: 'clear' });
    expect(d.ask(FAKE_GARAGE, 'close', { review: again.review, request: again.next })).toMatchObject({
      why: 'changed',
    });
    // Once: the next one is asked anew.
    expect(d.ask(FAKE_GARAGE, 'close', { review: again.review, request: again.next }).status).toBe('refused');
  });
});

it('notes what the owner left out, and takes no sensor that can be switched', async () => {
  const { session } = createFakeHomeApp({ now: () => NOW, access: { story: 'bare' } });
  const read = await session.call('access.setup', {});
  if (read.status !== 'setup') throw new Error('no setup');
  const gate = read.points.find((p) => p.device === FAKE_GATE);
  if (!gate) throw new Error('no gate');
  const check = (setup: typeof gate.setup) =>
    session.call('access.setup.save', {
      revision: read.revision,
      device: FAKE_GATE,
      setup,
      check: true,
    } as never);
  expect(await check(gate.setup)).toMatchObject({ notes: ['no_beam', 'no_direction'], issues: [] });
  expect(await check({ ...gate.setup, beam: { value: 'side-relay.on', when: true } })).toMatchObject({
    issues: [{ at: 'beam', code: 'wrong_reading' }],
  });
});

it('takes no closing step on who is home, nor for a door no automation could close', async () => {
  const draft = async (story: 'bare' | 'closed', when: object) => {
    const { session } = createFakeHomeApp({ now: () => NOW, access: { story } });
    const step = { do: 'access', device: FAKE_GATE, action: 'close' };
    const body = { kind: 'steps', when: [when], onlyIf: [], do: [step], until: null };
    return session.call('rules.draft', { name: 'Close up', body, takesOver: [] } as never);
  };
  const night = { on: 'time', at: '22:00' };
  await expect(draft('closed', night)).resolves.toBeTruthy();
  await expect(draft('closed', { on: 'presence', who: 'everyone', change: 'leaves' })).rejects.toBeTruthy();
  await expect(draft('bare', night)).rejects.toBeTruthy();
});
