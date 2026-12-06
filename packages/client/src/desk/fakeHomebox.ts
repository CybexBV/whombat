/**
 * A paired Home box's widgets in the fake world (Whombat home.md): *Home* in Add a widget and each widget's view as the
 * runtime words them, after the Home design's kitchen wall screen, so fixture mode, the phone's demo and tests show
 * the kitchen wall as the design draws it. Pure data.
 */
import { HOME_WIDGET_VIEWS, type HomeWidgetViewName, parseHomeWidgetRef } from '@whombat/home-api';
import type { DeskCatalogGroup, DeskCatalogItem, DeskHomeboxRow, DeskWidgetView } from './contract';

const AT = '2026-12-12T13:32:00Z';

/** Each view's name and line in Add a widget. */
const VIEWS: Record<HomeWidgetViewName, { name: string; line: string }> = {
  room: { name: 'Room', line: 'Temperature, lights and blinds of one room' },
  lights: { name: 'Lights', line: 'Every light of a floor or a room' },
  blinds: { name: 'Blinds', line: 'Every blind of a floor or a room' },
  climate: { name: 'Climate', line: 'Temperatures and heating, room by room' },
  energy: { name: 'Energy now', line: 'Sun, battery, grid and use' },
  charger: { name: 'Car charger', line: 'Connected, charging, how much' },
  ventilation: { name: 'Ventilation', line: 'How it runs, filters and alarms' },
  door: { name: 'Doors and gates', line: 'What is open or locked' },
};

/** Where each view starts in Add a widget: the kitchen, the whole home, the garden gate (the made-up home's doors). */
const START: Record<HomeWidgetViewName, string> = {
  room: 'homebox:room:kitchen',
  lights: 'homebox:lights',
  blinds: 'homebox:blinds',
  climate: 'homebox:climate:kitchen',
  energy: 'homebox:energy',
  charger: 'homebox:charger',
  ventilation: 'homebox:ventilation',
  door: 'homebox:door:garden-gate',
};

const item = (view: HomeWidgetViewName, ref = START[view]): DeskCatalogItem => ({
  type: 'panel',
  ref,
  opts: {},
  name: VIEWS[view].name,
  line: VIEWS[view].line,
  view: 'homebox',
});

/** *Home*: one row in Add a widget, each of its views starting where the runtime starts it. */
export function fakeHomeboxGroup(): DeskCatalogGroup {
  return { key: 'homebox', label: 'Home', items: HOME_WIDGET_VIEWS.map((view) => item(view)) };
}

const light = (title: string, value: string, lit: boolean): DeskHomeboxRow => ({ title, value, lit });

/** The made-up home's rooms by id (their names). */
const ROOMS: Record<string, string> = {
  kitchen: 'Kitchen',
  'living-room': 'Living room',
  hall: 'Hall',
  office: 'Office',
  'utility-room': 'Utility room',
  garden: 'Garden',
  'ground-floor': 'Ground floor',
};

/** The rooms of the home with how many of their lights are on, as the wall screen's Lights lists them. */
const HOME_LIGHTS: DeskHomeboxRow[] = [
  light('Living room', '2 on', true),
  light('Kitchen', '3 on', true),
  light('Hall', 'On', true),
  light('Office', 'On', true),
  light('Utility room', 'Off', false),
  light('Garden', 'Off', false),
  light('Driveway', 'On', true),
  light('Barn', 'Off', false),
];

const KITCHEN_LIGHTS: DeskHomeboxRow[] = [
  light('Ceiling', 'On · 80 %', true),
  light('Kitchen island', 'On', true),
  light('Under the cupboards', 'On · 60 %', true),
  light('Dining table', 'Off', false),
];

const nameOf = (id: string | null) =>
  id ? (ROOMS[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replaceAll('-', ' ')) : null;

/** A Home widget's view in the fake world; one it doesn't know, or none paired, says why. */
export function fakeHomeboxView(id: string, ref: string, paired: boolean): DeskWidgetView {
  const target = parseHomeWidgetRef(ref);
  const show = target?.view ?? 'room';
  const base = { kind: 'homebox' as const, id, show, at: AT };
  if (!paired || !target)
    return {
      ...base,
      title: VIEWS[show].name,
      tone: 'off',
      problem: { text: paired ? 'This isn’t on the Home box any more.' : 'No Home box is paired.' },
    };
  const place = nameOf(target.id);
  switch (target.view) {
    case 'room':
      return target.id === 'kitchen'
        ? {
            ...base,
            title: 'Kitchen',
            side: 'Someone here',
            big: { value: '21.8', unit: '°C', rest: '49 %' },
            line: 'Set to 21.5 °C · heating 12 %',
            rows: KITCHEN_LIGHTS,
          }
        : {
            ...base,
            title: place ?? 'Room',
            big: { value: '20.4', unit: '°C', rest: '52 %' },
            line: 'Set to 20.0 °C',
            rows: [light('Ceiling', 'Off', false), light('Floor lamp', 'On · 40 %', true)],
          };
    case 'climate':
      return {
        ...base,
        title: place ?? 'Climate',
        side: 'Climate',
        big: { value: '21.8', unit: '°C', rest: '49 %' },
        line: 'Set to 21.5 °C · heating 12 %',
      };
    case 'lights':
      return target.id === null
        ? { ...base, title: 'Lights', side: '8 on', rows: HOME_LIGHTS }
        : target.id === 'kitchen'
          ? { ...base, title: 'Lights', side: 'Kitchen · 3 on', rows: KITCHEN_LIGHTS }
          : { ...base, title: 'Lights', side: `${place} · 5 on`, rows: HOME_LIGHTS.slice(0, 4) };
    case 'blinds':
      return {
        ...base,
        title: 'Blinds',
        ...(place ? { side: place } : {}),
        rows: [
          { title: 'Living room', value: '30 % closed' },
          { title: 'Kitchen', value: 'Open' },
          { title: 'Office', value: '60 % closed' },
        ],
      };
    case 'energy':
      return {
        ...base,
        title: 'Energy now',
        figures: [
          { sign: 'sun', label: 'Sun', value: '0.6 kW' },
          { sign: 'battery', label: 'Battery', value: '64 %' },
          { sign: 'grid', label: 'Grid', value: '1.7 kW' },
          { sign: 'using', label: 'Using', value: '1.9 kW' },
        ],
        share: {
          label: 'Now from',
          parts: [
            { sign: 'sun', label: 'Sun 26 %', pct: 26 },
            { sign: 'grid', label: 'Grid 74 %', pct: 74 },
          ],
        },
      };
    case 'charger':
      return {
        ...base,
        title: 'Car charger',
        big: { value: 'Connected' },
        line: 'Not charging · last 18.2 kWh',
      };
    case 'ventilation':
      return {
        ...base,
        title: 'Ventilation',
        big: { value: 'Normal' },
        line: '21.2 °C · exhaust filter: change soon',
      };
    case 'door':
      return target.id === 'garden-gate'
        ? { ...base, title: 'Gate', side: 'Garden', big: { value: 'Closed' }, line: 'Since 09:14' }
        : { ...base, title: 'Front door', side: 'Hall', big: { value: 'Closed' }, line: 'Since 13:05' };
  }
}
