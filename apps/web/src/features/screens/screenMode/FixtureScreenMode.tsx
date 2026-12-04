/**
 * The screen page in fixture mode (desk-display-web.md AP-5966): `/use-as-screen` plays a device on the page's fake box
 * (`VITE_FIXTURE_DESK=screens`) — a new one that shows its six letters (`window.__WHOMBAT_DESK__.displayLetters`), or
 * with `?as=kitchen` / `?as=office` the seeded tablet or monitor drawing its screen. `?as=room` is a House room screen
 * showing its kitchen, `?as=noroom` one whose room was deleted.
 */
import { fakeScreenDevice } from '@whombat/client/desk/fake';
import { createFakeSession } from '@whombat/client/fake';
import { createRoomScreenDeviceFake } from '@whombat/client/house-room-screens/fake';
import { RoomScreenController } from '@whombat/client/session';
import { useMemo } from 'react';
import { deskFixture } from '../../../app/deskFixtures';
import { screenDeviceLabel } from './model';
import { type ScreenModeDeps, ScreenModePage, type ScreenRecord } from './ScreenMode';

const SEEDED: Record<string, { endpoint: string; screen: ScreenRecord }> = {
  kitchen: { endpoint: 'end_kitchen', screen: { id: 'scr_kitchen1', name: 'Kitchen tablet' } },
  office: { endpoint: 'end_office', screen: { id: 'scr_office01', name: 'Office monitor' } },
};

const ROOM: Record<string, { unassigned: boolean }> = {
  room: { unassigned: false },
  noroom: { unassigned: true },
};

/** A room screen on a fake box of its own: the room's state and taps answered by the room screen fake. */
function roomScreenDeps(unassigned: boolean): ScreenModeDeps {
  const device = createRoomScreenDeviceFake({ unassigned });
  const record: ScreenRecord = { id: 'hrs_kitchen01', name: 'Kitchen tablet', kind: 'room' };
  return {
    enrol: () => {
      throw new Error('A room screen fixture is added already.');
    },
    screen: () => {
      throw new Error('A room screen has no desk.');
    },
    roomScreen: () => {
      const { session } = createFakeSession({
        handle: async (op, input) =>
          device.call(op, input) ?? { status: 404, body: { error: { code: 'unknown_op', message: op } } },
      });
      session.connect();
      const controller = new RoomScreenController(session);
      return {
        controller,
        close: () => {
          controller.close();
          session.close();
        },
      };
    },
    load: () => record,
    save: () => {},
    label: screenDeviceLabel(navigator.userAgent, navigator.maxTouchPoints > 1),
    onLeave: () => window.history.back(),
    timeZone: 'Europe/Amsterdam',
  };
}

export function FixtureScreenMode({ as }: { as?: string | undefined }) {
  const deps = useMemo<ScreenModeDeps | null>(() => {
    const room = as ? ROOM[as] : undefined;
    if (room) return roomScreenDeps(room.unassigned);
    const fx = deskFixture();
    if (!fx) return null;
    const seeded = as ? SEEDED[as] : undefined;
    const device = fakeScreenDevice(fx.desk, seeded?.endpoint ?? 'end_this_browser');
    let record: ScreenRecord | null = seeded?.screen ?? null;
    return {
      enrol: () => ({ api: device.enrol, close() {} }),
      screen: () => ({ api: device.screen, close() {} }),
      load: () => record,
      save: (next) => {
        record = next;
      },
      label: screenDeviceLabel(navigator.userAgent, navigator.maxTouchPoints > 1),
      onLeave: () => window.history.back(),
      timeZone: 'Europe/Amsterdam',
    };
  }, [as]);
  if (!deps) return null;
  return <ScreenModePage deps={deps} />;
}
