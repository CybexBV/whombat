import { RealtimeEvent } from '@whombat/core';
import { HomeBoxCallInput, HomeBoxCallOutput } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  APP_EXAMPLES,
  CALL_EXAMPLES,
  CLAIM_RUN,
  ERROR_EXAMPLES,
  JOIN_REFUSALS,
  JOIN_RUN,
  LINK_EXAMPLES,
  LIVE_EXAMPLES,
  OTHER_JOINS,
  REFUSED,
} from '../src/v2/examples.js';
import {
  AppFrame,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_ERROR_CODES,
  HOME_IN_WHOMBAT,
  HOME_LIVE_ROUTE,
  HomeAnswer,
  HomeBoxMessageEvent,
  HomeCall,
  HomeError,
  HomeLiveMessage,
  JoinFrame,
  LinkFrame,
  readCall,
  readHomeLive,
} from '../src/v2/index.js';

/** A value goes out as JSON and comes back the same, and the schema reads both alike. */
function roundTrips(schema: z.ZodType, value: unknown) {
  const sent = schema.parse(value);
  const received = schema.parse(JSON.parse(JSON.stringify(sent)));
  expect(received).toEqual(sent);
  expect(JSON.parse(JSON.stringify(received))).toEqual(JSON.parse(JSON.stringify(value)));
}

const kinds = (union: { options: readonly unknown[] }): string[] =>
  (union.options as { shape?: { t?: { value: string } }; options?: unknown[] }[]).flatMap((o) =>
    o.shape?.t ? [o.shape.t.value] : kinds(o as { options: unknown[] }),
  );

describe('Home API 2 round trips', () => {
  it('has an example of every call, and each goes there and back', () => {
    expect(Object.keys(CALL_EXAMPLES).sort()).toEqual([...HOME_CALL_NAMES].sort());
    for (const name of HOME_CALL_NAMES) {
      const { input, output } = CALL_EXAMPLES[name];
      roundTrips(HOME_CALLS[name].input, input);
      roundTrips(HOME_CALLS[name].output, output);
      roundTrips(HomeCall, { api: HOME_API, lang: 'nl', call: name, input });
      roundTrips(HomeAnswer, { ok: true, api: HOME_API, output });
    }
  });

  it('has an example of every error, and each goes there and back', () => {
    expect(Object.keys(ERROR_EXAMPLES).sort()).toEqual([...HOME_ERROR_CODES].sort());
    const codes = HomeError.options.map((o) => o.shape.code.value).sort();
    expect([...HOME_ERROR_CODES].sort()).toEqual(codes);
    for (const error of Object.values(ERROR_EXAMPLES)) {
      roundTrips(HomeError, error);
      roundTrips(HomeAnswer, { ok: false, api: HOME_API, error });
    }
  });

  it('has an example of every live message, and each goes there and back as Whombat’s event', () => {
    expect(Object.keys(LIVE_EXAMPLES).sort()).toEqual(Object.keys(HOME_LIVE_ROUTE).sort());
    for (const message of Object.values(LIVE_EXAMPLES)) {
      roundTrips(HomeLiveMessage, message);
      roundTrips(HomeBoxMessageEvent, { type: HOME_IN_WHOMBAT.event, api: HOME_API, message });
      expect(readHomeLive(message)).toEqual(HomeLiveMessage.parse(message));
    }
    expect(readHomeLive({ kind: 'lights_switched' })).toBeNull();
  });

  it('has an example of every link frame, app frame and letters frame, and each goes there and back', () => {
    expect([...new Set(LINK_EXAMPLES.map((f) => f.t))].sort()).toEqual([...new Set(kinds(LinkFrame))].sort());
    expect([...new Set(APP_EXAMPLES.map((f) => f.t))].sort()).toEqual([...new Set(kinds(AppFrame))].sort());
    const letters = [
      ...CLAIM_RUN.frames.map((f) => f.frame),
      ...JOIN_RUN.frames.map((f) => f.frame),
      ...JOIN_REFUSALS,
      ...OTHER_JOINS,
    ];
    expect([...new Set(letters.map((f) => f.t))].sort()).toEqual([...new Set(kinds(JoinFrame))].sort());
    for (const frame of LINK_EXAMPLES) roundTrips(LinkFrame, frame);
    for (const frame of APP_EXAMPLES) roundTrips(AppFrame, frame);
    for (const frame of letters) roundTrips(JoinFrame, frame);
  });

  it.each(REFUSED)('refuses $call: $why', ({ call, input }) => {
    const side = HOME_CALLS[call].answeredBy;
    const read = readCall(side, call, input, HOME_API.minor, HOME_API.minor);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('invalid_input');
  });

  it('reads each call only on the side that answers it', () => {
    expect(readCall('home_box', 'tunnel.open', CALL_EXAMPLES['tunnel.open'].input, 0, 0)).toEqual({
      ok: false,
      error: { code: 'unknown_call', call: 'tunnel.open' },
    });
    expect(readCall('whombat', 'people', {}, 0, 0)).toEqual({
      ok: false,
      error: { code: 'unknown_call', call: 'people' },
    });
    expect(readCall('home_box', 'people', {}, 0, 0).ok).toBe(true);
    // 1.x's pairing calls are gone in 2.
    expect(readCall('whombat', 'pair.prove', {}, 0, 0).ok).toBe(false);
  });

  it('keeps Whombat’s session request able to carry 2.1’s error words, which a screen’s scene can hear', () => {
    for (const error of [
      { code: 'not_found', what: 'scene' },
      { code: 'not_found', what: 'rule' },
      { code: 'not_found', what: 'draft' },
      { code: 'full', what: 'rules' },
      { code: 'home_assistant', problem: 'not_found' },
    ]) {
      roundTrips(HomeError, error);
      roundTrips(HomeBoxCallOutput, { ok: false, api: HOME_API, error });
    }
  });

  it('keeps Whombat’s session request and realtime event able to carry every 2.x call, answer, error and message', () => {
    for (const [call, { input, output }] of Object.entries(CALL_EXAMPLES)) {
      roundTrips(HomeBoxCallInput, { api: HOME_API, lang: 'en', call, input });
      roundTrips(HomeBoxCallOutput, { ok: true, api: HOME_API, output });
    }
    for (const error of Object.values(ERROR_EXAMPLES))
      roundTrips(HomeBoxCallOutput, { ok: false, api: HOME_API, error });
    for (const message of Object.values(LIVE_EXAMPLES))
      expect(RealtimeEvent.safeParse({ type: HOME_IN_WHOMBAT.event, api: HOME_API, message }).success).toBe(
        true,
      );
  });
});
