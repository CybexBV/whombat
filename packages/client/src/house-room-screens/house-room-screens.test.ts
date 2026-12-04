import { HOUSE_WALL_SCREENS_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../session/managed-ops';
import {
  createHouseRoomScreensFake,
  createRoomScreenDeviceFake,
  FAKE_ROOM_SCREEN_CALENDARS,
  FAKE_ROOM_SCREEN_WRONG_LETTERS,
} from './fake';
import {
  formatRoomScreenLine,
  houseRoomScreenPicksAvailable,
  roomScreenCalendarDays,
  roomScreenCalendarListed,
  roomScreenErrorCode,
  roomScreenErrorText,
  roomScreenLettersComplete,
  roomScreenLettersInput,
  roomScreenLettersProblem,
  roomScreenName,
  roomScreenRemoveBody,
  roomScreenTriesLeft,
} from './index';

const keuken = {
  name: 'Keuken',
  roomId: 'hrm_keuken',
  roomName: 'Keuken',
  cameraName: 'Driveway',
  online: true,
  lastSeenAt: '2026-12-03T18:31:00.000Z',
};

describe('room screen line', () => {
  it('says what it shows, as the House reference writes it', () => {
    expect(formatRoomScreenLine(keuken, 'en')).toBe('Lights, blinds, scenes and the driveway still');
    expect(formatRoomScreenLine({ ...keuken, cameraName: null }, 'nl')).toBe('Lampen, zonwering en scènes');
  });

  it('names its room when the screen is called otherwise, or that it has none', () => {
    expect(formatRoomScreenLine({ ...keuken, name: 'Tablet', cameraName: null }, 'en')).toBe(
      'Keuken · Lights, blinds and scenes',
    );
    expect(formatRoomScreenLine({ ...keuken, roomId: null, roomName: null, cameraName: null }, 'en')).toBe(
      'No room yet · Lights, blinds and scenes',
    );
  });

  it('says when it was last seen once it isn’t connected', () => {
    const line = formatRoomScreenLine({ ...keuken, cameraName: null, online: false }, 'en', {
      timeZone: 'Europe/Amsterdam',
    });
    expect(line).toContain('Last seen');
    expect(line).toContain('19:31');
    expect(formatRoomScreenLine({ ...keuken, online: false, lastSeenAt: null }, 'en')).toContain(
      'Not connected yet',
    );
  });
});

describe('adding a room screen', () => {
  it('takes six letters without I or O, upper case', () => {
    expect(roomScreenLettersInput('ab-cd io ef gh')).toBe('ABCDEF');
    expect(roomScreenLettersComplete('ABCDEF')).toBe(true);
    expect(roomScreenLettersComplete('ABCDE')).toBe(false);
    expect(roomScreenName('  Kitchen   tablet ')).toBe('Kitchen tablet');
  });

  it('words the letters’ refusals under the letters and House’s for the form', () => {
    const wrong = new OperationError('house.roomScreens.add', 400, 'bad_request', 'Wrong letters.', {
      code: 'wrong_code',
      triesLeft: 2,
    });
    expect(roomScreenErrorCode(wrong)).toBe('wrong_code');
    expect(roomScreenLettersProblem(wrong)).toBe(true);
    const full = new OperationError('house.roomScreens.add', 409, 'conflict', 'Full.', {
      code: 'room_screens_full',
    });
    expect(roomScreenLettersProblem(full)).toBe(false);
    expect(roomScreenErrorText(full, 'en')).toContain('Remove one first');
    expect(roomScreenErrorText(new Error('network'), 'nl')).toBe('Dat lukte niet. Probeer het zo nog eens.');
  });

  it('says to wait ten minutes once the letters have no tries left', () => {
    const locked = new OperationError('house.roomScreens.add', 429, 'rate_limited', 'Too many.', {
      code: 'wrong_code',
      triesLeft: 0,
    });
    expect(roomScreenTriesLeft(locked)).toBe(0);
    expect(roomScreenLettersProblem(locked)).toBe(true);
    expect(roomScreenErrorText(locked, 'en')).toMatch(/ten minutes/);
    expect(roomScreenErrorText(locked, 'nl')).toMatch(/tien minuten/);
    const wrong = new OperationError('house.roomScreens.add', 400, 'bad_request', 'Wrong.', {
      code: 'wrong_code',
      triesLeft: 2,
    });
    expect(roomScreenErrorText(wrong, 'en')).not.toMatch(/ten minutes/);
  });

  it('leaves the room out of the remove question when the screen is named after it', () => {
    expect(roomScreenRemoveBody('Keuken', 'Keuken', 'en')).not.toContain('Keuken stops showing Keuken');
    expect(roomScreenRemoveBody('Keuken', 'Keuken', 'en')).toContain('its room');
    expect(roomScreenRemoveBody('Hall tablet', 'Buiten', 'en')).toContain('Buiten');
    expect(roomScreenRemoveBody('Hall tablet', null, 'nl')).toContain('de kamer');
  });
});

describe('room screens fake', () => {
  const rooms = [
    { id: 'hrm_keuken', name: 'Keuken' },
    { id: 'hrm_buiten', name: 'Buiten' },
  ];
  const make = () =>
    createHouseRoomScreensFake({
      seeded: true,
      houseId: 'hse_fixture',
      rooms: () => rooms,
      cameras: [{ deviceId: 'hdv_cam', name: 'Driveway', roomId: 'hrm_buiten', roomName: 'Buiten' }],
    });

  it('lists the seeded Keuken screen, adds, changes and removes one', () => {
    const fake = make();
    const list = () =>
      (fake.call('house.roomScreens.list', {})?.body as { screens: { id: string }[] } | undefined)?.screens ??
      [];
    expect(list().map((s) => s.id)).toEqual(['hrs_fixture_keuken']);
    const added = fake.call('house.roomScreens.add', {
      code: 'ABCDEF',
      name: 'Tablet',
      roomId: 'hrm_buiten',
    });
    expect(added?.status).toBe(200);
    const id = (added?.body as { id: string } | undefined)?.id;
    const changed = fake.call('house.roomScreens.update', {
      screenId: id,
      roomId: 'hrm_keuken',
      cameraDeviceId: 'hdv_cam',
    });
    expect(changed?.body).toMatchObject({ roomName: 'Keuken', cameraName: 'Driveway' });
    fake.call('house.roomScreens.remove', { screenId: id });
    expect(list()).toHaveLength(1);
  });

  it('turns wrong letters away with the tries left', () => {
    const answer = make().call('house.roomScreens.add', {
      code: FAKE_ROOM_SCREEN_WRONG_LETTERS,
      name: 'Tablet',
      roomId: 'hrm_keuken',
    });
    expect(answer?.status).toBe(400);
    expect(answer?.body).toMatchObject({ error: { details: { code: 'wrong_code', triesLeft: 4 } } });
  });

  it('plays a room screen: a light toggles, a blind closes, a screen without a room refuses', () => {
    const device = createRoomScreenDeviceFake();
    device.call('screen.house.act', {
      kind: 'capability',
      deviceId: 'hdv_klight02',
      capabilityId: 'hcp_klight02',
      action: { kind: 'toggle' },
    });
    device.call('screen.house.act', {
      kind: 'capability',
      deviceId: 'hdv_kblind01',
      capabilityId: 'hcp_kblind01',
      action: { kind: 'set_cover', command: 'close' },
    });
    const state = device.call('screen.house.state', {})?.body as {
      devices: { capabilities: { id: string; state: { on?: boolean; coverState?: string } }[] }[];
    };
    const caps = state.devices.flatMap((d) => d.capabilities);
    expect(caps.find((c) => c.id === 'hcp_klight02')?.state.on).toBe(true);
    expect(caps.find((c) => c.id === 'hcp_kblind01')?.state.coverState).toBe('closed');
    const none = createRoomScreenDeviceFake({ unassigned: true });
    expect(none.call('screen.house.act', { kind: 'scene', sceneId: 'hsc_cooking01' })?.status).toBe(409);
  });
});

describe('a wall screen’s picks', () => {
  const make = () =>
    createHouseRoomScreensFake({
      seeded: true,
      houseId: 'hse_fixture',
      rooms: () => [{ id: 'hrm_keuken', name: 'Keuken' }],
      cameras: [],
      doors: [{ deviceId: 'hdv_gate', name: 'Gate', roomName: 'Garden' }],
      scenes: [{ sceneId: 'hsc_evening', name: 'Good evening', roomName: null }],
      calendars: FAKE_ROOM_SCREEN_CALENDARS,
    });

  it('are offered only on a box that has them', () => {
    expect(houseRoomScreenPicksAvailable({ major: 5, minor: HOUSE_WALL_SCREENS_MINOR - 1 })).toBe(false);
    expect(houseRoomScreenPicksAvailable({ major: 5, minor: HOUSE_WALL_SCREENS_MINOR })).toBe(true);
    expect(houseRoomScreenPicksAvailable(null)).toBe(false);
  });

  it('saves a door, a scene and a calendar the owner may pick, and refuses others', () => {
    const fake = make();
    const saved = fake.call('house.roomScreens.update', {
      screenId: 'hrs_fixture_keuken',
      doorDeviceIds: ['hdv_gate'],
      sceneIds: ['hsc_evening'],
      calendar: { connectionId: 'con_fixture_google', calendarId: 'family' },
    });
    expect(saved?.body).toMatchObject({
      doorDeviceIds: ['hdv_gate'],
      sceneIds: ['hsc_evening'],
      calendar: { calendarId: 'family', name: 'Family' },
    });
    const code = (input: Record<string, unknown>) =>
      (
        fake.call('house.roomScreens.update', { screenId: 'hrs_fixture_keuken', ...input })?.body as {
          error?: { details?: { code?: string } };
        }
      )?.error?.details?.code;
    expect(code({ doorDeviceIds: ['hdv_other'] })).toBe('door_invalid');
    expect(code({ sceneIds: ['hsc_other'] })).toBe('scene_invalid');
    expect(code({ calendar: { connectionId: 'con_fixture_google', calendarId: 'work' } })).toBe(
      'calendar_invalid',
    );
  });

  it('opens a picked gate only after the screen asked, and closes it straight away', () => {
    const device = createRoomScreenDeviceFake();
    const state = () =>
      device.call('screen.house.state', {})?.body as { doors: { deviceId: string; open: boolean | null }[] };
    const gate = state().doors[0];
    if (!gate) throw new Error('the fixture screen has no door');
    const door = (command: string, confirmed?: boolean) =>
      device.call('screen.house.door', {
        deviceId: gate.deviceId,
        capabilityId: (gate as { capabilityId?: string }).capabilityId,
        command,
        ...(confirmed === undefined ? {} : { confirmed }),
      });
    expect(door('open')?.body).toMatchObject({ error: { details: { code: 'confirm_first' } } });
    expect(door('open', true)?.status).toBe(200);
    expect(state().doors[0]?.open).toBe(true);
    expect(door('close')?.status).toBe(200);
    expect(state().doors[0]?.open).toBe(false);
    expect(door('unlock', true)?.body).toMatchObject({ error: { details: { code: 'not_allowed' } } });
  });
});

describe('a room screen’s calendar', () => {
  it('keeps the saved calendar a choice of its own until its account lists it', () => {
    const saved = { connectionId: 'con_google', calendarId: 'family' };
    const account = (ids: string[]) => ({ connectionId: 'con_google', calendars: ids.map((id) => ({ id })) });
    expect(roomScreenCalendarListed([account(['primary', 'family'])], saved)).toBe(true);
    // Still loading, its account lists none, or the calendar is gone: not listed, so it stays.
    expect(roomScreenCalendarListed(null, saved)).toBe(false);
    expect(roomScreenCalendarListed([account([])], saved)).toBe(false);
    expect(roomScreenCalendarListed([account(['primary'])], saved)).toBe(false);
    // The same calendar id on another account isn't it.
    expect(
      roomScreenCalendarListed([{ connectionId: 'con_other', calendars: [{ id: 'family' }] }], saved),
    ).toBe(false);
  });

  const events = [
    {
      title: 'Put the bins out',
      start: '2026-10-21T18:30:00.000Z',
      end: '2026-10-21T18:45:00.000Z',
      allDay: false,
    },
    { title: 'Mara’s birthday', start: '2026-10-22', end: '2026-10-23', allDay: true },
    {
      title: 'Swimming lesson',
      start: '2026-10-22T15:00:00.000Z',
      end: '2026-10-22T16:00:00.000Z',
      allDay: false,
    },
    { title: 'Next week', start: '2026-10-29T15:00:00.000Z', end: '2026-10-29T16:00:00.000Z', allDay: false },
  ];

  it('puts each event under today or tomorrow in the house’s time, and leaves later days out', () => {
    const days = roomScreenCalendarDays({ events }, '2026-10-21T09:00:00.000Z', 'Europe/Amsterdam', 'en');
    expect(days.map((d) => [d.label, d.events.map((e) => [e.time, e.title])])).toEqual([
      ['Today', [['20:30', 'Put the bins out']]],
      [
        'Tomorrow',
        [
          ['All day', 'Mara’s birthday'],
          ['17:00', 'Swimming lesson'],
        ],
      ],
    ]);
  });

  it('leaves out a day without events, in Dutch too', () => {
    const days = roomScreenCalendarDays(
      { events: events.slice(1, 2) },
      '2026-10-21T09:00:00.000Z',
      'Europe/Amsterdam',
      'nl',
    );
    expect(days.map((d) => d.label)).toEqual(['Morgen']);
  });
});
