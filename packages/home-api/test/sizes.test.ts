import { SESSION_MAX_RESULT_BYTES } from '@whombat/protocol';
import { MAX_MESSAGE_BYTES } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/examples.js';
import {
  HISTORY_POINTS_MAX,
  History,
  HOME_API,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_LIVE_VALUES_MAX,
  HOME_MESSAGE_MAX_BYTES,
  type HomeLiveChange,
  HomeLiveMessage,
  homeJsonBytes,
  LinkFrame,
  splitLiveValues,
} from '../src/index.js';

const AT = '2026-12-12T14:32:00+01:00';
// The longest ids the definition allows, so the sizes below are the worst a message carries.
const id = (c: string) => c.repeat(64);

describe('sizes', () => {
  it('takes its ceilings from the secure channel and the session', () => {
    expect(HOME_LINK_FRAME_MAX_BYTES).toBe(MAX_MESSAGE_BYTES);
    expect(HOME_MESSAGE_MAX_BYTES).toBeLessThan(HOME_LINK_FRAME_MAX_BYTES);
    expect(HOME_MESSAGE_MAX_BYTES).toBeLessThan(SESSION_MAX_RESULT_BYTES);
  });

  it('counts UTF-8 bytes, not characters', () => {
    for (const text of ['°C', 'Küche', '🏠', '\ud800', 'a\udc00b'])
      expect(homeJsonBytes(text)).toBe(new TextEncoder().encode(JSON.stringify(text)).length);
  });

  it('leaves room around the largest answer for the link frame that carries it', () => {
    const output = 'x'.repeat(
      HOME_MESSAGE_MAX_BYTES - homeJsonBytes({ ok: true, api: HOME_API, output: '' }),
    );
    const answer = { ok: true, api: HOME_API, output };
    expect(homeJsonBytes(answer)).toBe(HOME_MESSAGE_MAX_BYTES);
    const frame = { t: 'answer', id: id('a'), result: { ok: true, output } };
    expect(LinkFrame.safeParse(frame).success).toBe(true);
    expect(homeJsonBytes(frame)).toBeLessThan(HOME_LINK_FRAME_MAX_BYTES);
  });

  it('splits live values by count and by size, in order', () => {
    const change = (n: number): HomeLiveChange => ({
      value: `${id('d').slice(0, 60)}${String(n).padStart(4, '0')}.${'v'.repeat(40)}`,
      device: id('d'),
      reading: { kind: 'state', state: `a${'b'.repeat(39)}` },
      compare: 'differs',
    });
    const many = Array.from({ length: 1001 }, (_, n) => change(n));
    const parts = splitLiveValues(AT, many);
    expect(parts.flatMap((p) => p.changes)).toEqual(many);
    for (const part of parts) {
      expect(HomeLiveMessage.safeParse(part).success).toBe(true);
      expect(part.changes.length).toBeLessThanOrEqual(HOME_LIVE_VALUES_MAX);
      const event = { type: 'homeBox.message', api: HOME_API, message: part };
      expect(homeJsonBytes(event)).toBeLessThanOrEqual(HOME_MESSAGE_MAX_BYTES);
    }
    expect(splitLiveValues(AT, [])).toEqual([]);
  });

  it('fits a day of four series with Home Assistant’s beside them, on the day the clocks go back', () => {
    const points = Array.from({ length: HISTORY_POINTS_MAX }, (_, n) => -1234.567 - n / 1000);
    const series = Array.from({ length: 4 }, (_, n) => ({
      value: `${id('d')}.${String(n).padStart(40, 'v')}`,
      unit: 'kWh',
      home: points,
      homeAssistant: points,
    }));
    const history = History.parse({
      day: '2026-10-25',
      start: '2026-10-25T00:00:00+02:00',
      step: 300,
      series,
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: history })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });

  it('answers every example call well inside the limit', () => {
    for (const example of Object.values(CALL_EXAMPLES))
      expect(homeJsonBytes({ ok: true, api: HOME_API, output: example.output })).toBeLessThan(
        HOME_MESSAGE_MAX_BYTES,
      );
  });
});
