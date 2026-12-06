import { DESK_WIDGET_REF_RE, REALTIME_EVENT_TOPICS, TOPIC_KINDS } from '@whombat/core';
import { OPERATION_SAFETY } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  BOX_ASKS,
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

  it('adds to Whombat only names Whombat has no use for', () => {
    // Whombat's topic kinds and desk widget ref kinds, `house` among them as retired names that stay taken.
    expect(TOPIC_KINDS).toContain('house');
    expect(TOPIC_KINDS).not.toContain(HOME_IN_WHOMBAT.topicKind);
    expect(DESK_WIDGET_REF_RE.test('house:x')).toBe(true);
    expect(DESK_WIDGET_REF_RE.test(`${HOME_IN_WHOMBAT.widgetRefKind}:x`)).toBe(false);
    // Every session operation (each has its safety row) and realtime event: none taken, and none under `home.`, which the assistant's own Home
    // screen uses (`home.overview`, the `home.changed` event).
    expect(Object.keys(OPERATION_SAFETY)).toContain('home.overview');
    expect(Object.keys(OPERATION_SAFETY)).not.toContain(HOME_IN_WHOMBAT.op);
    expect(Object.keys(REALTIME_EVENT_TOPICS)).toContain('home.changed');
    expect(Object.keys(REALTIME_EVENT_TOPICS)).not.toContain(HOME_IN_WHOMBAT.event);
    expect(HOME_IN_WHOMBAT.op.startsWith('home.')).toBe(false);
    expect(HOME_IN_WHOMBAT.event.startsWith('home.')).toBe(false);
    expect(HOME_IN_WHOMBAT.placePath).not.toBe('/house');
  });
});
