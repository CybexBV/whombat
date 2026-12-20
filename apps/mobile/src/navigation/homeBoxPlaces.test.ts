/**
 * A home's addresses on the hosted app, as the web's Home routes write them: each names the page the Home app opens,
 * the wall screen and pages the app hasn't got stay on the hosted app, and nothing else in an address travels on.
 */
import { describe, expect, it } from 'vitest';
import { type HomeBoxPlace, homeBoxAddressOf, homeBoxPlacePath } from './homeBoxPlaces';

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const DASH = 'hb_abcdefghijklmnop';
const RULE = 'hr_abcdefghijklmnop';
const REF = 'r'.repeat(22);

/** Each address the web's routes have under `/homebox/<key>`, and the page it names. */
const PAGES: readonly [string, string, HomeBoxPlace | null][] = [
  ['', '', null],
  ['', '?page=evening', { at: 'start', page: 'evening' }],
  ['/settings', '', 'settings'],
  ['/settings', '?section=alerts', { at: 'settings', section: 'alerts' }],
  ['/connectors', '', { at: 'settings', section: 'connectors' }],
  ['/people', '', 'people'],
  ['/rooms', '', { at: 'tab', tab: 'rooms' }],
  ['/routines', '', { at: 'tab', tab: 'routines' }],
  ['/activity', '', { at: 'tab', tab: 'activity' }],
  ['/energy', '', { at: 'tab', tab: 'energy' }],
  ['/devices', '', { at: 'tab', tab: 'devices' }],
  ['/automations', '', { at: 'tab', tab: 'automations' }],
  ['/settings/handover', '', { at: 'handover' }],
  ['/assistant', '', { at: 'assistant' }],
  [`/alerts/${REF}`, '', { at: 'alert', ref: REF }],
  ['/workflows', '?kind=water', { at: 'workflows', kind: 'water' }],
  ['/routines/help', '', { at: 'help', start: 'help' }],
  ['/routines/help/routine', '', { at: 'help', start: 'routine' }],
  ['/routines/help/new', '', { at: 'help', start: 'manual' }],
  ['/migrate', '?step=bring_in&status=true', { at: 'migrate', step: 'bring_in', status: true }],
  ['/channels', '?push=true', { at: 'channels', push: true }],
  ['/compare/setup', '', { at: 'compareSetup' }],
  ['/dashboards', '', { at: 'dashboards' }],
  [`/dashboards/${DASH}`, '?page=%222%22', { at: 'dashboard', dashboard: DASH, page: '2' }],
  [`/dashboards/${DASH}/edit`, '?page=lights', { at: 'dashboardEdit', dashboard: DASH, page: 'lights' }],
  ['/rooms/kitchen', '', { at: 'room', room: 'kitchen' }],
  ['/devices/shelly-plug-1', '', { at: 'device', device: 'shelly-plug-1' }],
  [`/automations/${RULE}`, '', { at: 'rule', rule: RULE }],
  [`/automations/${RULE}/edit`, '', { at: 'ruleEdit', rule: RULE }],
  ['/automations/new', '', { at: 'ruleEdit' }],
];

describe('a home’s address', () => {
  it('names the page the web opens at it, and writes it back the same', () => {
    for (const [path, search, place] of PAGES) {
      expect(homeBoxAddressOf(`${BOX}${path}`, search.slice(1)), path).toEqual({ box: BOX, place });
      expect(homeBoxPlacePath(place), path).toBe(`${path}${search}`);
    }
    // A trailing slash is the same page.
    expect(homeBoxAddressOf(`${BOX}/dashboards/`, '')).toEqual({ box: BOX, place: { at: 'dashboards' } });
  });

  it('opens the page an old address leads to', () => {
    for (const path of ['bring-in', 'automations/switch-over'])
      expect(homeBoxAddressOf(`${BOX}/${path}`, '')).toEqual({ box: BOX, place: { at: 'migrate' } });
    expect(homeBoxAddressOf(`${BOX}/dashboards/bring-in`, '')).toEqual({
      box: BOX,
      place: { at: 'dashboards' },
    });
  });

  it('takes Discover and Settings links to the picker without carrying choices', () => {
    for (const [path, search] of [
      ['discover', ''],
      ['connectors', 'setup=1'],
      ['connectors/hue/choice', 'setup=1'],
      ['settings', 'section=connectors&maker=hue'],
    ] as const)
      expect(homeBoxAddressOf(`${BOX}/${path}`, search)).toEqual({
        box: BOX,
        place: { at: 'settings', section: 'connectors' },
      });
  });

  it('keeps the wall screen and newer pages on the hosted app, carrying nothing', () => {
    expect(homeBoxAddressOf(`${BOX}/wall`, 'widget=lights&key=secret')).toEqual({
      box: BOX,
      web: `/homebox/${BOX}/wall`,
    });
    expect(homeBoxAddressOf(`${BOX}/energy/plans/2027`, '')).toEqual({
      box: BOX,
      web: `/homebox/${BOX}/energy/plans/2027`,
    });
  });

  it('reads only the words a page knows from the query, so a widget’s key never travels on', () => {
    const start = homeBoxAddressOf(BOX, 'widget=lights&key=secret&to=on');
    expect(start).toEqual({ box: BOX, place: null });
    expect(homeBoxAddressOf(`${BOX}/migrate`, 'step=take_over&status=false&manual=0')).toEqual({
      box: BOX,
      place: { at: 'migrate' },
    });
    expect(homeBoxAddressOf(`${BOX}/workflows`, 'kind=heating')).toEqual({
      box: BOX,
      place: { at: 'workflows' },
    });
    expect(homeBoxAddressOf(`${BOX}/dashboards/${DASH}`, 'page=..%2Fsettings')).toEqual({
      box: BOX,
      place: { at: 'dashboard', dashboard: DASH },
    });
  });

  it('is nothing when its key or a part isn’t a name', () => {
    for (const rest of [
      '',
      `..%2F${BOX}`,
      `${BOX}/rooms/..%2Fsettings`,
      `${BOX}//settings`,
      `${BOX}/rooms/%E0%A4%A`,
    ])
      expect(homeBoxAddressOf(rest, ''), rest).toBeNull();
  });
});
