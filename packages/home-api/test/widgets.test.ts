import { describe, expect, it } from 'vitest';
import { WIDGET_EXAMPLES } from '../src/examples.js';
import {
  HOME_IN_WHOMBAT,
  HOME_WIDGET_SCOPE,
  HOME_WIDGET_VIEWS,
  HomeWidgetRef,
  HomeWidgetView,
  homeWidgetRef,
  parseHomeWidgetRef,
} from '../src/index.js';

/** Whombat's desk widget ref grammar (`DESK_WIDGET_REF_RE` in `@whombat/core`) with Home's ref kind added. */
const DESK_WIDGET_REF_WITH_HOME =
  /^(server|connection|device|widget|account|house|homebox):[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

describe('Home’s widgets', () => {
  it('names a view, and a room, a floor or a door where the view takes one', () => {
    expect(parseHomeWidgetRef('homebox:room:kitchen')).toEqual({ view: 'room', id: 'kitchen' });
    expect(parseHomeWidgetRef('homebox:lights')).toEqual({ view: 'lights', id: null });
    expect(parseHomeWidgetRef('homebox:lights:kitchen')).toEqual({ view: 'lights', id: 'kitchen' });
    expect(parseHomeWidgetRef('homebox:blinds:ground-floor')).toEqual({ view: 'blinds', id: 'ground-floor' });
    expect(parseHomeWidgetRef('homebox:door:garden-gate')).toEqual({ view: 'door', id: 'garden-gate' });
    expect(parseHomeWidgetRef('homebox:energy')).toEqual({ view: 'energy', id: null });
  });

  it('refuses a ref that names something where it may not, or nothing where it must', () => {
    for (const ref of [
      'homebox:room',
      'homebox:climate',
      'homebox:door',
      'homebox:energy:kitchen',
      'homebox:ventilation:technical-room',
      'homebox:doors',
      'homebox:room:Kitchen',
      'house:kitchen',
    ]) {
      expect(parseHomeWidgetRef(ref), ref).toBeNull();
      expect(HomeWidgetRef.safeParse(ref).success).toBe(false);
    }
  });

  it('writes every view’s ref so it reads back and fits Whombat’s widget grammar', () => {
    for (const view of HOME_WIDGET_VIEWS) {
      const id = HOME_WIDGET_SCOPE[view] === 'none' ? null : 'kitchen';
      const ref = homeWidgetRef({ view, id });
      expect(parseHomeWidgetRef(ref)).toEqual({ view, id });
      expect(ref).toMatch(DESK_WIDGET_REF_WITH_HOME);
      expect(ref.startsWith(`${HOME_IN_WHOMBAT.widgetRefKind}:`)).toBe(true);
    }
    expect(() => homeWidgetRef({ view: 'room', id: null })).toThrow();
  });

  it.each(WIDGET_EXAMPLES)('$ref: its view fits and is the one its ref names', ({ ref, view }) => {
    expect(HomeWidgetView.safeParse(view).success).toBe(true);
    expect(parseHomeWidgetRef(ref)?.view).toBe(view.view);
  });

  it('has an example of every view', () => {
    expect([...new Set(WIDGET_EXAMPLES.map((e) => e.view.view))].sort()).toEqual(
      [...HOME_WIDGET_VIEWS].sort(),
    );
  });

  it('shows a room with its heating and its lights by name', () => {
    const room: Record<string, unknown> = { ...WIDGET_EXAMPLES.find((e) => e.view.view === 'room')?.view };
    expect(room).toMatchObject({ setTo: 21.5, heating: 12, someoneHere: true });
    const { setTo: _, ...withoutHeating } = room;
    expect(HomeWidgetView.safeParse(withoutHeating).success).toBe(false);
  });

  it('shows the lights of a floor or the whole home a row per room, and of a room a row per light', () => {
    const rows = (ref: string) =>
      WIDGET_EXAMPLES.flatMap((e) =>
        e.ref === ref && 'rows' in e.view ? e.view.rows.map((r: { row: string }) => r.row) : [],
      );
    expect(new Set(rows('homebox:lights'))).toEqual(new Set(['room']));
    expect(new Set(rows('homebox:blinds:ground-floor'))).toEqual(new Set(['room']));
    expect(new Set(rows('homebox:blinds:living-room'))).toEqual(new Set(['blind']));
  });

  it('shows doors and gates, but never opens one in this major', () => {
    expect(HOME_WIDGET_SCOPE.door).toBe('device');
    const door = WIDGET_EXAMPLES.find((e) => e.view.view === 'door')?.view;
    expect(door && Object.keys(door).sort()).toEqual(
      ['at', 'compare', 'device', 'name', 'open', 'roomName', 'since', 'view'].sort(),
    );
  });
});
