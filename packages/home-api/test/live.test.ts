import { describe, expect, it } from 'vitest';
import { CONTROL_LIVE_EXAMPLE, LIVE_EXAMPLES } from '../src/examples.js';
import {
  HOME_IN_WHOMBAT,
  HOME_LIVE_TOPIC,
  HOME_LIVE_VALUES_MAX,
  HomeBoxMessageEvent,
  HomeLiveMessage,
  liveForMinor,
  readHomeLive,
} from '../src/index.js';

describe('the live message', () => {
  it.each(LIVE_EXAMPLES)('$kind fits and goes on its topic', (example) => {
    expect(HomeLiveMessage.safeParse(example).success).toBe(true);
    const event = HomeBoxMessageEvent.parse({
      type: HOME_IN_WHOMBAT.event,
      api: { major: 1, minor: 0 },
      message: example,
    });
    expect(readHomeLive(event.message)).toEqual(example);
    expect(HOME_LIVE_TOPIC[example.kind]).toMatch(/^(burrow|homebox)$/);
  });

  it('has an example of every kind', () => {
    expect(LIVE_EXAMPLES.map((e) => e.kind).sort()).toEqual(Object.keys(HOME_LIVE_TOPIC).sort());
  });

  it('tells everyone about pairing and the link, and only Home’s apps the rest', () => {
    const onBurrow = Object.entries(HOME_LIVE_TOPIC)
      .filter(([, topic]) => topic === 'burrow')
      .map(([kind]) => kind);
    expect(onBurrow.sort()).toEqual(['link', 'pairing']);
  });

  it('carries a newer kind through Whombat, and an app skips it', () => {
    const newer = { kind: 'door_opened', door: 'gate' };
    const event = HomeBoxMessageEvent.parse({
      type: 'homeBox.message',
      api: { major: 1, minor: 4 },
      message: newer,
    });
    expect(readHomeLive(event.message)).toBeNull();
  });

  it('refuses a known kind that does not fit', () => {
    expect(() => readHomeLive({ kind: 'link', state: 'maybe' } as { kind: string })).toThrow();
  });

  it('gathers at most so many values in one message', () => {
    const change = {
      value: 'kitchen-thermostat.temperature',
      device: 'kitchen-thermostat',
      reading: { kind: 'number', value: 21.8, unit: '°C' },
      compare: 'matches',
    };
    const many = (n: number) => ({
      kind: 'values',
      at: '2026-12-12T14:32:00+01:00',
      changes: Array(n).fill(change),
    });
    expect(HomeLiveMessage.safeParse(many(HOME_LIVE_VALUES_MAX)).success).toBe(true);
    expect(HomeLiveMessage.safeParse(many(HOME_LIVE_VALUES_MAX + 1)).success).toBe(false);
    expect(HomeLiveMessage.safeParse(many(0)).success).toBe(false);
  });

  it('says which request a value confirms, and when something else overrode what Whombat set (1.2)', () => {
    const message = HomeLiveMessage.parse(CONTROL_LIVE_EXAMPLE);
    if (message.kind !== 'values') throw new Error('values');
    expect(message.changes.map((c) => [c.request ?? null, c.confirmed ?? null])).toEqual([
      ['tap-7Qm2xK9a', true],
      ['slide-4Hc8LpQz', false],
      [null, null],
    ]);
    expect(message.changes[2]?.overridden).toMatchObject({ by: { who: 'screen' }, wanted: { value: 21.5 } });
  });

  it('sends a link at 1.1 no word of control', () => {
    const message = HomeLiveMessage.parse(CONTROL_LIVE_EXAMPLE);
    const at11 = liveForMinor(message, 1);
    expect(JSON.stringify(at11)).not.toMatch(/request|confirmed|overridden/);
    expect(at11 && at11.kind === 'values' && at11.changes.length).toBe(3);
    expect(liveForMinor(message, 2)).toBe(message);
    const pause = HomeLiveMessage.parse(LIVE_EXAMPLES.find((e) => e.kind === 'control'));
    expect(liveForMinor(pause, 1)).toBeNull();
    expect(liveForMinor(pause, 2)).toEqual(pause);
    const box = HomeLiveMessage.parse(LIVE_EXAMPLES.find((e) => e.kind === 'box'));
    expect(liveForMinor(box, 0)).toBe(box);
  });

  it('tells Home’s apps when control is paused', () => {
    expect(HOME_LIVE_TOPIC.control).toBe('homebox');
  });
});
