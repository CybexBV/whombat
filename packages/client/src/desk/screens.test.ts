/**
 * The fake box's screens (3.6, DK-126…DK-149): what Settings → Screens and the editor read and change, and a device
 * becoming a screen and drawing its own state.
 */
import { DeskGrid, DeskLayout } from '@whombat/core/domain';
import { DeskScreenViews, ScreenState } from '@whombat/protocol/session';
import { screenGrid, shapeKey, sizeOf } from '@whombat/screen';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DESK_SETTINGS, deskLayoutProblem, deskLayoutWidgets } from './contract';
import { createFakeDesk, type FakeDeskPerson, fakeDeskApi, fakeScreenDevice } from './fake';
import {
  fakeBoxLayout,
  fakeKitchenLayout,
  fakeKitchenWallLayout,
  fakeOfficeLayout,
  fakeViews,
} from './fakeScreens';
import { defaultFakeDeskWorld } from './fakeWorld';

const MARA: FakeDeskPerson = { personId: 'per_mara', name: 'Mara' };
const T0 = Date.parse('2026-10-27T13:34:00Z');

function world(clock = { t: T0 }) {
  const desk = createFakeDesk({
    now: () => clock.t,
    screens: true,
    initial: {
      paired: { personId: MARA.personId, name: MARA.name, pairedAt: '2026-10-25T09:00:00Z', pin: '2580' },
      settings: DEFAULT_DESK_SETTINGS,
    },
  });
  return { desk, api: fakeDeskApi(desk, MARA), clock };
}

describe('the fake screens', () => {
  it('every seeded layout is one the runtime keeps, each widget within its sizes, at its screen’s shape', () => {
    for (const [layout, w, h] of [
      [fakeBoxLayout(), 1280, 800],
      [fakeOfficeLayout(), 1920, 1080],
      [fakeKitchenLayout(), 820, 1180],
      [fakeKitchenWallLayout(), 1280, 752],
    ] as const) {
      expect(DeskLayout.safeParse(layout).success).toBe(true);
      expect(deskLayoutProblem(layout)).toBeNull();
      const shape = shapeKey(screenGrid(w, h));
      const views = fakeViews({ ...defaultFakeDeskWorld(), home: true }, deskLayoutWidgets(layout));
      for (const page of layout.pages) {
        expect(Object.keys(page.layouts)).toEqual([shape]);
        for (const widget of page.layouts[shape] ?? []) {
          const size = sizeOf(widget, views.find((v) => v.id === widget.id)?.kind);
          expect(widget.w, widget.id).toBeGreaterThanOrEqual(size.min[0]);
          expect(widget.w, widget.id).toBeLessThanOrEqual(size.max[0]);
          expect(widget.h, widget.id).toBeGreaterThanOrEqual(size.min[1]);
          expect(widget.h, widget.id).toBeLessThanOrEqual(size.max[1]);
        }
      }
    }
  });

  it('lists the box first, reads one screen, and answers views the contract takes', async () => {
    const { api } = world();
    const list = await api.screens();
    expect(list.screens.map((s) => s.id)).toEqual(['box', 'scr_office01', 'scr_kitchen1']);
    expect(list.canAdd).toBe(true);
    const box = await api.screen('box');
    expect(box.layout.pages.map((p) => p.name)).toEqual(['Overview', 'Media', 'House']);
    const views = await api.screenViews({ screen: 'box', widgets: deskLayoutWidgets(box.layout) });
    expect(DeskScreenViews.safeParse(views).success).toBe(true);
    expect(views.views.map((v) => v.kind)).toContain('posters');
    await expect(api.screen('scr_gone0000')).rejects.toMatchObject({ details: { code: 'unknown_screen' } });
  });

  it('a device shows six letters, becomes a screen when they’re typed, draws its state, and ends when removed', async () => {
    const { desk, api, clock } = world();
    const device = fakeScreenDevice(desk, 'end_new');
    const asked = await device.enrol.request({ label: 'iPad · Safari', platform: 'web' });
    expect(asked.code).toMatch(/^[A-HJ-NP-Z]{6}$/);
    expect(desk.displayLetters('end_new')).toBe(asked.code);
    expect((await device.enrol.status(asked.requestId)).state).toBe('waiting');
    await expect(
      api.addScreen({ code: 'ZZZZZZ', name: 'Hall', popups: 'problems', start: 'copy' }),
    ).rejects.toMatchObject({ details: { code: 'wrong_code' } });
    const added = await api.addScreen({ code: asked.code, name: 'Hall', popups: 'problems', start: 'empty' });
    expect(added.layout.pages).toHaveLength(1);
    expect(await device.enrol.status(asked.requestId)).toMatchObject({
      state: 'added',
      screen: { id: added.id },
    });

    const state = await device.screen.state({ size: { width: 820, height: 1180 } });
    const parsed = ScreenState.parse(state);
    expect(parsed.lock.state).toBe('locked');
    expect(parsed.grid && DeskGrid.safeParse(parsed.grid).success).toBe(true);
    expect(await device.screen.state({ size: { width: 820, height: 1180 }, known: parsed.etag })).toEqual({
      same: true,
      etag: parsed.etag,
    });
    expect((await api.screen(added.id)).size).toEqual({ width: 820, height: 1180 });

    expect((await device.screen.unlock('1111')).triesLeft).toBe(4);
    const unlocked = await device.screen.unlock('2580');
    expect(unlocked.state).toBe('unlocked');
    clock.t += 3 * 60_000;
    expect((await device.screen.lock()).state).toBe('locked');

    await api.removeScreen(added.id);
    await expect(device.screen.state({ size: { width: 820, height: 1180 } })).rejects.toMatchObject({
      code: 'revoked',
    });
  });

  it('the kitchen wall simulator switches a light in another room, moves a blind, and keeps a door locked until unlocked', async () => {
    const desk = createFakeDesk({
      now: () => T0,
      screens: true,
      world: { ...defaultFakeDeskWorld(), home: true },
      initial: {
        paired: { personId: MARA.personId, name: MARA.name, pairedAt: '2026-10-25T09:00:00Z', pin: '2580' },
        settings: DEFAULT_DESK_SETTINGS,
      },
    });
    const wall = fakeScreenDevice(desk, 'end_kitchenwall');
    const size = { width: 1280, height: 752 };

    const initial = ScreenState.parse(await wall.screen.state({ size }));
    expect(initial.screen.id).toBe('scr_kitchenwall');
    expect(initial.lock.state).toBe('locked');
    expect(initial.grid && DeskGrid.safeParse(initial.grid).success).toBe(true);
    const roomView = initial.grid?.views.find((v) => v.kind === 'homebox' && v.show === 'room');
    const doorView = initial.grid?.views.find((v) => v.kind === 'homebox' && v.show === 'door');
    expect(roomView?.kind === 'homebox' && roomView.rows?.[0]).toMatchObject({
      device: 'kitchen-ceiling',
      controls: { on: 'on', level: 'brightness' },
    });
    expect(roomView?.kind === 'homebox' && roomView.setpoint).toMatchObject({
      device: 'kitchen-thermostat',
      control: 'set-to',
      value: 21.5,
    });
    expect(doorView?.kind === 'homebox' && doorView.door).toEqual({
      device: 'garden-gate',
      open: 'open',
      isOpen: false,
    });

    // While locked: switches a light in another room (the living room's, which the wall shows) and moves its blind.
    expect(
      await wall.screen.control?.({
        device: 'living-room-ceiling',
        control: 'on',
        value: true,
        request: 'req_sim_01',
      }),
    ).toMatchObject({ ok: true, outcome: 'confirmed' });
    expect(
      await wall.screen.control?.({
        device: 'living-room-blind-left',
        control: 'closed',
        value: 70,
        request: 'req_sim_02',
      }),
    ).toMatchObject({ ok: true, outcome: 'on_its_way' });

    // A blind on a floor this screen does not show is refused.
    expect(
      await wall.screen.control?.({
        device: 'office-blind-main',
        control: 'closed',
        value: 20,
        request: 'req_sim_03',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_controllable', why: 'not_on_this_screen' } });

    // A door stays locked until the screen is unlocked with PIN.
    expect(
      await wall.screen.control?.({
        device: 'garden-gate',
        control: 'open',
        value: true,
        request: 'req_sim_04',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_controllable', why: 'unlock_first' } });

    expect((await wall.screen.unlock('2580')).state).toBe('unlocked');
    expect(
      await wall.screen.control?.({
        device: 'garden-gate',
        control: 'open',
        value: true,
        request: 'req_sim_05',
      }),
    ).toMatchObject({ ok: true, outcome: 'confirmed' });

    // A door NOT shown on this screen stays refused even when unlocked.
    expect(
      await wall.screen.control?.({
        device: 'front-door',
        control: 'open',
        value: true,
        request: 'req_sim_06',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_controllable', why: 'not_on_this_screen' } });

    // Next state reflects updated lights, blind average, and open gate.
    const next = ScreenState.parse(await wall.screen.state({ size }));
    const nextDoor = next.grid?.views.find((v) => v.kind === 'homebox' && v.show === 'door');
    expect(nextDoor?.kind === 'homebox' && nextDoor.door?.isOpen).toBe(true);
    expect(nextDoor?.kind === 'homebox' && nextDoor.big?.value).toBe('Open');

    // Locking re-locks the door.
    await wall.screen.lock();
    expect(
      await wall.screen.control?.({
        device: 'garden-gate',
        control: 'open',
        value: false,
        request: 'req_sim_07',
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_controllable', why: 'unlock_first' } });
  });

  it('the kitchen wall sets its kitchen’s scenes, locked or not, and no scene of a room whose Room widget it lacks', async () => {
    const desk = createFakeDesk({
      now: () => T0,
      screens: true,
      world: { ...defaultFakeDeskWorld(), home: true },
      initial: {
        paired: { personId: MARA.personId, name: MARA.name, pairedAt: '2026-10-25T09:00:00Z', pin: '2580' },
        settings: DEFAULT_DESK_SETTINGS,
      },
    });
    const wall = fakeScreenDevice(desk, 'end_kitchenwall');
    const size = { width: 1280, height: 752 };
    const state = ScreenState.parse(await wall.screen.state({ size }));
    const scenes = state.grid?.views.find((v) => v.kind === 'homebox' && v.part === 'scenes');
    expect(scenes?.kind === 'homebox' && scenes.scenes?.map((s) => s.name)).toEqual([
      'Dinner',
      'Cooking',
      'Breakfast',
      'Everything off',
    ]);
    // Its Room widget itself carries no scenes.
    const room = state.grid?.views.find((v) => v.kind === 'homebox' && v.show === 'room' && !v.part);
    expect(room?.kind === 'homebox' && room.scenes).toBeUndefined();

    const dinner = { scene: 'hs_kitchendinneraaa', request: 'req_scene_01' };
    expect(await wall.screen.scene?.(dinner)).toMatchObject({ ok: true, outcome: 'confirmed', again: false });
    // The same press again is answered as before, not set twice.
    expect(await wall.screen.scene?.(dinner)).toMatchObject({ ok: true, again: true });
    // The living room's lights and blinds are on the wall, its Room widget isn't: its scenes aren't the wall's.
    expect(
      await wall.screen.scene?.({ scene: 'hs_livingmovieaaaaa', request: 'req_scene_02' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'not_found', what: 'scene' },
    });
    desk.pauseHomebox(true, 'Mara Okafor');
    expect(
      await wall.screen.scene?.({ scene: 'hs_kitchencookingaa', request: 'req_scene_03' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'paused' },
    });
  });
});
