import { describe, expect, it } from 'vitest';
import { LIVE_EXAMPLES } from '../src/examples.js';
import {
  HOME_IN_WHOMBAT,
  HOME_LIVE_TOPIC,
  HOME_LIVE_VALUES_MAX,
  HomeBoxMessageEvent,
  HomeLiveMessage,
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
});
