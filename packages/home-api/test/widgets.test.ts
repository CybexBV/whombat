import { describe, expect, it } from 'vitest';
import { SCREEN_ASKER, SWITCHING_EXAMPLES, WIDGET_EXAMPLES } from '../src/examples.js';
import {
  type ControlTarget,
  HOME_IN_WHOMBAT,
  HOME_WIDGET_SCOPE,
  HOME_WIDGET_VIEWS,
  HomeWidgetRef,
  HomeWidgetView,
  homeWidgetRef,
  parseHomeWidgetRef,
  SCREEN_CONTROLS,
  screenMayControl,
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

  it('shows doors and gates as they are, with no control to an asker below 1.2', () => {
    expect(HOME_WIDGET_SCOPE.door).toBe('device');
    const door = WIDGET_EXAMPLES.find((e) => e.view.view === 'door')?.view;
    expect(door && Object.keys(door).sort()).toEqual(
      ['at', 'compare', 'device', 'name', 'open', 'roomName', 'since', 'view'].sort(),
    );
  });

  it('carries its controls and whether control is paused from 1.2', () => {
    const views = SWITCHING_EXAMPLES.flatMap((e) =>
      e.call === 'widget' ? [HomeWidgetView.parse(e.output)] : [],
    );
    expect(views.map((v) => v.view).sort()).toEqual(['blinds', 'door', 'room']);
    const room = views.find((v) => v.view === 'room');
    expect(room?.view === 'room' && room.setpoint).toMatchObject({
      device: 'kitchen-thermostat',
      control: 'set-to',
    });
    expect(room?.view === 'room' && room.lights.rows.map((r) => r.controls?.level ?? null)).toEqual([
      'brightness',
      null,
    ]);
  });

  describe('what a screen may control', () => {
    const at = (kind: ControlTarget['kind'], room: string | null, floor: string | null, device = 'x') => ({
      device,
      kind,
      room,
      floor,
    });
    const shows = SCREEN_ASKER.shows;

    it('controls what it shows, in any room it shows, not only its own', () => {
      expect(screenMayControl(shows, at('light', 'kitchen', 'ground-floor'), true)).toBe('yes');
      expect(screenMayControl(shows, at('valve', 'kitchen', 'ground-floor'), true)).toBe('yes');
      // Blinds on the whole ground floor, from a widget for that floor.
      expect(screenMayControl(shows, at('blind', 'living-room', 'ground-floor'), true)).toBe('yes');
      // The Victron from Energy now, which shows the whole home.
      expect(screenMayControl(shows, at('energy', null, null), true)).toBe('yes');
    });

    it('controls nothing it doesn’t show', () => {
      expect(screenMayControl(shows, at('light', 'living-room', 'ground-floor'), false)).toBe('no');
      expect(screenMayControl(shows, at('blind', 'bedroom', 'first-floor'), false)).toBe('no');
      expect(screenMayControl(shows, at('charger', null, null), false)).toBe('no');
      expect(screenMayControl([], at('light', 'kitchen', 'ground-floor'), false)).toBe('no');
      expect(screenMayControl(['not a ref'], at('light', 'kitchen', 'ground-floor'), false)).toBe('no');
    });

    it('takes a Room or Climate widget for its room only, never a whole floor', () => {
      const onFloor = at('light', 'living-room', 'ground-floor');
      expect(screenMayControl(['homebox:room:ground-floor'], onFloor, false)).toBe('no');
      expect(
        screenMayControl(['homebox:climate:ground-floor'], at('valve', 'kitchen', 'ground-floor'), false),
      ).toBe('no');
      expect(screenMayControl(['homebox:lights:ground-floor'], onFloor, false)).toBe('yes');
      expect(screenMayControl(['homebox:lights:living-room'], onFloor, false)).toBe('yes');
      expect(screenMayControl(['homebox:room:living-room'], onFloor, false)).toBe('yes');
      // A device in no room is never taken in by a room's widget.
      expect(screenMayControl(['homebox:room:kitchen'], at('light', null, null), false)).toBe('no');
    });

    it('opens a door or gate only once the screen is unlocked', () => {
      const gate = at('contact', 'garden', 'outside', 'garden-gate');
      expect(screenMayControl(shows, gate, true)).toBe('unlock_first');
      expect(screenMayControl(shows, gate, false)).toBe('yes');
      expect(screenMayControl(shows, { ...gate, device: 'front-door' }, false)).toBe('no');
    });

    it('names what each view controls', () => {
      expect(Object.keys(SCREEN_CONTROLS).sort()).toEqual([...HOME_WIDGET_VIEWS].sort());
      expect(SCREEN_CONTROLS.blinds).not.toContain('valve');
    });
  });
});
