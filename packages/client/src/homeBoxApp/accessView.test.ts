import { describe, expect, it } from 'vitest';
import {
  createFakeAccess,
  FAKE_ACCESS_STORIES,
  FAKE_GARAGE,
  FAKE_GATE,
  FAKE_LOCK,
  type FakeAccessSetup,
} from '../homeBox/fakeAccess';
import {
  ACCESS_STATE_OLD_MS,
  type AccessAnswer,
  type AccessCardView,
  type AccessContext,
  type AccessPoint,
  accessCard,
  accessConfirmHolds,
  accessConfirmView,
  accessHistoryView,
  accessPick,
  homeAccessWords,
} from './accessView';

const NOW = new Date('2026-12-10T18:30:00Z');
const PEOPLE = [
  { person: 'hp_maraokaforaaaaaa', name: 'Mara', role: 'owner' as const },
  { person: 'hp_teolindqvistaaaa', name: 'Teo', role: 'member' as const },
];
const en = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };
const nl = { ...en, locale: 'nl' };
const w = homeAccessWords('en');

function read(setup: FakeAccessSetup, as = 0): AccessAnswer {
  const fake = createFakeAccess({ now: () => NOW, setup, here: true, people: () => PEOPLE });
  const who = { ...(PEOPLE[as] as (typeof PEOPLE)[number]), route: 'home_network' as const };
  const a = fake.answer('access', {}, who);
  if (!a?.ok) throw new Error('refused');
  return a.output as AccessAnswer;
}
const pointOf = (a: AccessAnswer, device: string) => a.points.find((p) => p.device === device) as AccessPoint;
function card(
  setup: FakeAccessSetup,
  device: string,
  over: Partial<AccessContext> = {},
  as = 0,
): AccessCardView {
  const a = read(setup, as);
  return accessCard(pointOf(a, device), a, { ...en, elapsedMs: 0, connected: true, ...over });
}

describe('what a door says', () => {
  it('says closed and locked calmly, and offers to open with a confirmation', () => {
    const gate = card({}, FAKE_GATE);
    expect(gate).toMatchObject({ word: 'Closed', tone: 'calm', open: 0, icon: 'gate' });
    expect(gate.buttons).toMatchObject([
      { action: 'open', confirm: true, hold: false, primary: true, why: null },
    ]);
    expect(card({}, FAKE_LOCK)).toMatchObject({ word: 'Locked', tone: 'calm', icon: 'lock' });
  });

  it('never makes unknown look closed', () => {
    const gate = card({ story: 'noContact' }, FAKE_GATE);
    expect(gate).toMatchObject({ word: 'Unknown', tone: 'unknown', open: null });
    expect(gate.buttons.map((b) => [b.action, b.confirm])).toEqual([['press', true]]);
  });

  it.each([
    ['an old answer', { elapsedMs: ACCESS_STATE_OLD_MS + 1 }],
    ['a saved answer', { elapsedMs: Number.POSITIVE_INFINITY }],
    ['no session', { connected: false }],
  ])('says unknown for %s, with what was last known in words and nothing to press', (_, over) => {
    const gate = card({}, FAKE_GATE, over);
    expect(gate).toMatchObject({
      state: 'unknown',
      word: 'Unknown',
      tone: 'unknown',
      open: null,
      buttons: [],
    });
    expect(gate.line?.text).toContain('Closed');
  });

  it('keeps an opening back once the answer is older than half a minute, but not a closing', () => {
    expect(card({}, FAKE_GATE, { elapsedMs: 31_000 }).buttons).toEqual([]);
    expect(
      card({ story: 'openLong' }, FAKE_GARAGE, { elapsedMs: 31_000 }).buttons.map((b) => b.action),
    ).toEqual(['close']);
  });

  it('offers no opening after a press nobody heard back from, until something was read', () => {
    expect(card({}, FAKE_GATE, { unsure: true }).buttons).toEqual([]);
  });

  it('has an opening held only where Home asks nothing', () => {
    expect(card({ hold: true }, FAKE_GATE).buttons[0]).toMatchObject({ hold: true, label: w.act.holdOpen });
    expect(card({ hold: true }, FAKE_LOCK).buttons[0]?.label).toBe(w.act.holdUnlock);
    // From outside Home asks after all.
    expect(card({ hold: true, away: true }, FAKE_GATE).buttons[0]).toMatchObject({
      hold: false,
      confirm: true,
    });
  });

  it('says why a button is grey, and shows Close to someone who may not open', () => {
    const gate = card({ story: 'noRight' }, FAKE_GATE);
    expect(gate.buttons[0]).toMatchObject({ action: 'open', primary: false, why: w.why.no_right });
    expect(gate.whys).toEqual([w.why.no_right]);
    expect(card({ story: 'openLong' }, FAKE_GARAGE, {}, 1).buttons).toMatchObject([
      { action: 'close', why: null },
    ]);
  });

  it('shows only what works while it moves, and has no close for one button nothing proves open', () => {
    expect(card({ story: 'moving' }, FAKE_GATE).buttons.map((b) => b.action)).toEqual(['press']);
    expect(card({ story: 'bare' }, FAKE_GATE).buttons).toMatchObject([
      { action: 'press', opens: true, confirm: true, why: null },
    ]);
  });

  it('says to someone who is away why it only closes at home', () => {
    const garage = card({ story: 'bare', away: true }, FAKE_GARAGE);
    expect(garage.buttons).toMatchObject([{ action: 'close', primary: false }]);
    expect(garage.whys).toEqual([w.why.beam_silent]);
  });

  it('says plainly that this version of Home doesn’t move it yet', () => {
    const gate = card({ story: 'rehearsal' }, FAKE_GATE);
    expect(gate.standing).toBe(w.line.rehearsal);
    expect(gate.buttons).toHaveLength(1);
  });

  it('asks the owner to test it, and tells others that it waits for that', () => {
    expect(card({ story: 'untested' }, FAKE_GATE, { owner: true }).standing).toBe(w.line.testOwner);
    const other = card({ story: 'untested' }, FAKE_GATE, { owner: false }, 1);
    expect(other.standing).toBe(w.line.test);
    expect(other.buttons.every((b) => b.why !== null)).toBe(true);
  });

  it('names who moves it, what stands in the way and when it closes by itself', () => {
    expect(card({ story: 'moving' }, FAKE_GATE)).toMatchObject({ word: 'Opening…', moving: true });
    expect(card({ story: 'moving' }, FAKE_GATE).line?.text).toBe('Asked by Teo');
    expect(card({ story: 'moving' }, FAKE_GATE, {}, 1).line?.text).toBe('Asked by you');
    expect(card({ story: 'beamBlocked' }, FAKE_GATE).line).toEqual({
      text: w.line.beamBlocked,
      tone: 'warn',
    });
    expect(card({ story: 'didNotClose' }, FAKE_GATE)).toMatchObject({ tone: 'bad', line: { tone: 'bad' } });
    expect(card({ story: 'stopped' }, FAKE_GARAGE).line?.text).toContain('40 % open');
  });

  it('is amber for a locked door that stands open', () => {
    expect(card({ story: 'doorOpen' }, FAKE_LOCK)).toMatchObject({ tone: 'open', icon: 'lockOpen' });
    const a = read({});
    const p = { ...pointOf(a, FAKE_LOCK), door: 'open' as const };
    expect(accessCard(p, a, { ...en, elapsedMs: 0, connected: true }).tone).toBe('open');
  });

  it('says every story in both languages without a hole left open', () => {
    for (const story of FAKE_ACCESS_STORIES)
      for (const o of [en, nl]) {
        const a = read({ story });
        for (const p of a.points) {
          const c = accessCard(p, a, { ...o, elapsedMs: 0, connected: true });
          expect(JSON.stringify(c)).not.toMatch(/\{\w+\}/);
        }
      }
  });
});

describe('the confirmation', () => {
  const answer = {
    status: 'confirm' as const,
    request: 'press-1111111111',
    point: pointOf(read({}), FAKE_GATE),
    review: '2b1d7a0e-52a4-4c0a-8a0b-6b3f6f1f7a10',
    next: 'home-9d2e7710',
    at: '2026-12-10T18:30:00Z',
    expires: '2026-12-10T18:30:30Z',
    warnings: ['either_way' as const, 'opens' as const],
  };

  it('says the state now and one line for each warning, the way in first', () => {
    const view = accessConfirmView(answer.point, 'open', answer, en);
    expect(view.title).toBe('Open Driveway gate?');
    expect(view.rows[0]?.[1]).toContain('Closed');
    expect(view.warnings).toEqual([w.confirm.opens, w.confirm.either_way]);
  });

  it('says that anyone can come in when the app asks by itself', () => {
    expect(accessConfirmView(answer.point, 'open', null, en).warnings).toEqual([w.confirm.opens]);
  });

  it('ends on Home’s clock', () => {
    expect(accessConfirmHolds(answer, 29_000)).toBe(true);
    expect(accessConfirmHolds(answer, 30_000)).toBe(false);
  });
});

describe('what happened', () => {
  it('names what, who and when, with why a try was refused', () => {
    const fake = createFakeAccess({ now: () => NOW, setup: {}, here: true, people: () => PEOPLE });
    const who = { ...(PEOPLE[0] as (typeof PEOPLE)[number]), route: 'home_network' as const };
    const a = fake.answer('access.history', { device: FAKE_GATE }, who);
    if (!a?.ok) throw new Error('refused');
    const rows = accessHistoryView((a.output as { events: never[] }).events, en);
    expect(rows[1]?.text).toBe('Opened by Teo');
    expect(rows.find((r) => r.why)).toMatchObject({ why: w.history.noRight, tone: 'warn' });
  });
});

it('shows the doors picked in the order picked, or a room’s', () => {
  const { points } = read({});
  expect(accessPick(points, { devices: [FAKE_LOCK, 'gone', FAKE_GATE] }).map((p) => p.device)).toEqual([
    FAKE_LOCK,
    FAKE_GATE,
  ]);
  expect(accessPick(points, { room: 'garage' }).map((p) => p.device)).toEqual([FAKE_GARAGE]);
  expect(accessPick(points, {})).toHaveLength(3);
});
