/**
 * A made-up page of a dashboard whose devices have several channels, for the tests of how the apps draw and control
 * them: a two-channel dimmer that also reports a battery, a double blind with a Stop per channel, and a screen that only
 * moves up and down. As a Home box at 2.16 answers it, each light a row naming its switch and level, and as one at 2.15
 * did, each light as two values beside each other.
 */
import { type DashboardPage, DashboardView } from '@whombat/home-api/v2';
import { DASHBOARD_WHOLE_VIEW } from '@whombat/home-api/v2/examples';

const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
const moves = { kind: 'state', states: ['up', 'down', 'stop'] } as const;

const value = (
  id: string,
  deviceName: string,
  name: string,
  deviceKind: 'light' | 'blind',
  reading: unknown,
  control: unknown,
) => ({ value: id, deviceName, name, deviceKind, room: 'hall', reading, control });

const page: DashboardPage = {
  key: 'hall',
  title: 'Hall',
  icon: 'home',
  accent: 'amber',
  room: 'hall',
  bar: true,
  sections: [
    { kind: 'lights', title: 'Lights', lights: ['hall-dimmer.on', 'hall-dimmer.level-2'], all: true },
    { kind: 'blinds', blinds: ['hall-blinds.position', 'hall-blinds.position-2', 'porch-screen.move'] },
  ],
};

/**
 * The hall's page from a Home box at 2.15: the left light on at 60 %, the right one off; the left blind 20 % closed, the
 * right one closed.
 */
export const FAKE_TWO_CHANNEL_DASHBOARD_2_15: DashboardView = DashboardView.parse({
  dashboard: { ...DASHBOARD_WHOLE_VIEW.dashboard, pages: [page] },
  mine: true,
  page: 'hall',
  values: [
    value(
      'hall-dimmer.on',
      'Hall dimmer',
      'Left',
      'light',
      { kind: 'on', on: true },
      { word: 'on', range: { kind: 'on' } },
    ),
    value(
      'hall-dimmer.level',
      'Hall dimmer',
      'Left brightness',
      'light',
      { kind: 'number', value: 60, unit: '%' },
      { word: 'level', range: percent },
    ),
    value(
      'hall-dimmer.on-2',
      'Hall dimmer',
      'Right',
      'light',
      { kind: 'on', on: false },
      { word: 'on-2', range: { kind: 'on' } },
    ),
    value(
      'hall-dimmer.level-2',
      'Hall dimmer',
      'Right brightness',
      'light',
      { kind: 'number', value: 0, unit: '%' },
      { word: 'level-2', range: percent },
    ),
    value(
      'hall-dimmer.battery',
      'Hall dimmer',
      'Battery',
      'light',
      { kind: 'number', value: 85, unit: '%' },
      null,
    ),
    value(
      'hall-blinds.position',
      'Hall blinds',
      'Left',
      'blind',
      { kind: 'number', value: 20, unit: '%' },
      { word: 'position', range: percent },
    ),
    value('hall-blinds.move', 'Hall blinds', 'Left moves', 'blind', null, { word: 'move', range: moves }),
    value(
      'hall-blinds.position-2',
      'Hall blinds',
      'Right',
      'blind',
      { kind: 'number', value: 100, unit: '%' },
      { word: 'position-2', range: percent },
    ),
    value('hall-blinds.move-2', 'Hall blinds', 'Right moves', 'blind', null, {
      word: 'move-2',
      range: moves,
    }),
    value('porch-screen.move', 'Porch screen', 'Moves', 'blind', null, { word: 'move', range: moves }),
  ],
  rooms: [{ room: 'hall', name: 'Hall', floor: 'Ground floor', lightsOn: 1, lightsTotal: 2 }],
  lights: [
    { value: 'hall-dimmer.on', name: 'Hall left', room: 'hall', on: true },
    { value: 'hall-dimmer.on-2', name: 'Hall right', room: 'hall', on: false },
  ],
  scenes: [],
  missing: [],
});

/**
 * The same page from a Home box at 2.16: each light a row with its switch and its level, and among the values only what
 * the page names outside its lights section.
 */
export const FAKE_TWO_CHANNEL_DASHBOARD: DashboardView = DashboardView.parse({
  ...FAKE_TWO_CHANNEL_DASHBOARD_2_15,
  values: FAKE_TWO_CHANNEL_DASHBOARD_2_15.values.filter((v) => v.deviceKind !== 'light'),
  lights: [
    {
      value: 'hall-dimmer.on',
      name: 'Hall left',
      room: 'hall',
      on: true,
      control: true,
      level: { value: 'hall-dimmer.level', percent: 60, control: true },
    },
    {
      value: 'hall-dimmer.on-2',
      name: 'Hall right',
      room: 'hall',
      on: false,
      control: true,
      level: { value: 'hall-dimmer.level-2', percent: 0, control: true },
    },
  ],
  floors: [],
});
