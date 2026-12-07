import { DESK_WIDGET_REF_RE, REALTIME_EVENT_TOPICS, RealtimeEvent, TOPIC_KINDS } from '@whombat/core';
import { HomeBoxCallInput, HomeBoxCallOutput, OPERATION_SAFETY } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { CALL_EXAMPLES, DEVICE_UNREACHABLE, ERROR_EXAMPLES, LIVE_EXAMPLES } from '../src/examples.js';
import {
  BOX_ASKS,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_ERROR_CODES,
  HOME_IN_WHOMBAT,
  HOME_LIVE_TOPIC,
  HOME_WIDGET_VIEWS,
  HomeError,
  HomeLiveMessage,
  HomeWidgetView,
  LinkFrame,
  PairFrame,
} from '../src/index.js';

type Def = { type: string; [k: string]: unknown };
const defOf = (s: unknown): Def => (s as { _zod: { def: Def } })._zod.def;

/** Every key, literal and enum word a schema can carry, however deep. */
function words(schema: z.ZodType, seen = new Set<unknown>()): string[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const def = defOf(schema);
  const out: string[] = [];
  const inner = (s: unknown) => out.push(...words(s as z.ZodType, seen));
  switch (def.type) {
    case 'object':
      for (const [key, value] of Object.entries(def.shape as Record<string, unknown>)) {
        out.push(key);
        inner(value);
      }
      break;
    case 'union':
      for (const option of def.options as unknown[]) inner(option);
      break;
    case 'array':
      inner(def.element);
      break;
    case 'enum':
      out.push(...Object.keys(def.entries as Record<string, unknown>));
      break;
    case 'literal':
      out.push(...(def.values as unknown[]).map(String));
      break;
    case 'nullable':
    case 'optional':
    case 'default':
    case 'prefault':
    case 'readonly':
      inner(def.innerType);
      break;
    case 'pipe':
      inner(def.in);
      inner(def.out);
      break;
    case 'record':
      inner(def.keyType);
      inner(def.valueType);
      break;
  }
  return out;
}

describe('names', () => {
  const schemas: z.ZodType[] = [
    ...HOME_CALL_NAMES.flatMap((n) => [HOME_CALLS[n].input, HOME_CALLS[n].output]),
    ...Object.values(BOX_ASKS).flatMap((a) => [a.input, a.output]),
    HomeError,
    HomeLiveMessage,
    LinkFrame,
    PairFrame,
    HomeWidgetView,
  ];
  const all = [
    ...HOME_CALL_NAMES,
    ...HOME_ERROR_CODES,
    ...Object.keys(HOME_LIVE_TOPIC),
    ...HOME_WIDGET_VIEWS,
    ...Object.keys(BOX_ASKS),
    ...Object.values(HOME_IN_WHOMBAT),
    ...schemas.flatMap((s) => words(s)),
  ];

  it('walks the schemas deep enough to see their keys', () => {
    expect(all).toContain('homeWasRight');
    expect(all).toContain('stands_out');
    expect(all).toContain('sends');
  });

  it('uses the word “house” nowhere', () => {
    expect(all.filter((w) => /house/i.test(w))).toEqual([]);
  });

  it('uses distinct names in Whombat that never clash with retired house or assistant home.', () => {
    // Whombat's topic kinds and desk widget ref kinds: `house` stays retired, `homebox` is Whombat Home's topic.
    expect(TOPIC_KINDS).toContain('house');
    expect(TOPIC_KINDS).toContain(HOME_IN_WHOMBAT.topicKind);
    expect(DESK_WIDGET_REF_RE.test('house:x')).toBe(true);
    // The one session operation (`homeBox.call`) and realtime event (`homeBox.message`) are distinct from `home.*`.
    expect(Object.keys(OPERATION_SAFETY)).toContain('home.overview');
    expect(Object.keys(OPERATION_SAFETY)).toContain(HOME_IN_WHOMBAT.op);
    expect(Object.keys(REALTIME_EVENT_TOPICS)).toContain('home.changed');
    expect(Object.keys(REALTIME_EVENT_TOPICS)).toContain(HOME_IN_WHOMBAT.event);
    expect(HOME_IN_WHOMBAT.op.startsWith('home.')).toBe(false);
    expect(HOME_IN_WHOMBAT.event.startsWith('home.')).toBe(false);
    expect(HOME_IN_WHOMBAT.placePath).not.toBe('/house');
  });

  it('keeps protocol HomeBoxCall and core homeBox.message shapes in sync with @whombat/home-api', () => {
    for (const [call, example] of Object.entries(CALL_EXAMPLES)) {
      expect(
        HomeBoxCallInput.safeParse({ api: HOME_API, lang: 'en', call, input: example.input }).success,
        call,
      ).toBe(true);
      expect(
        HomeBoxCallOutput.safeParse({ ok: true, api: HOME_API, output: example.output }).success,
        call,
      ).toBe(true);
    }
    for (const [code, error] of Object.entries(ERROR_EXAMPLES)) {
      expect(HomeBoxCallOutput.safeParse({ ok: false, api: HOME_API, error }).success, code).toBe(true);
    }
    // A device that doesn't answer keeps its device through Whombat's session, which drops fields it doesn't know.
    const unreachable = HomeBoxCallOutput.parse({ ok: false, api: HOME_API, error: DEVICE_UNREACHABLE });
    expect(unreachable).toEqual({ ok: false, api: HOME_API, error: DEVICE_UNREACHABLE });
    // The session refuses a range the Home API refuses.
    for (const range of [
      { kind: 'number', min: 30, max: 5, step: 0.5, unit: '°C' },
      { kind: 'number', min: 0, max: 1, step: 2, unit: '%' },
    ]) {
      const error = { code: 'out_of_range', value: 'kitchen-thermostat.set-to', range };
      expect(HomeError.safeParse(error).success).toBe(false);
      expect(HomeBoxCallOutput.safeParse({ ok: false, api: HOME_API, error }).success).toBe(false);
    }
    for (const [kind, message] of Object.entries(LIVE_EXAMPLES)) {
      expect(RealtimeEvent.safeParse({ type: 'homeBox.message', api: HOME_API, message }).success, kind).toBe(
        true,
      );
    }
  });
});
