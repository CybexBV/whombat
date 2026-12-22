import { describe, expect, it } from 'vitest';
import { createFakeWeatherSetup } from './fakeWeatherSetup';
import {
  compassPoint,
  solarText,
  type WeatherStatus,
  weatherAddPanels,
  weatherAreaText,
  weatherForm,
  weatherSensorChoices,
  weatherSettingsOf,
  weatherSquareText,
  weatherWords,
} from './weatherSetup';

const read = createFakeWeatherSetup(
  () => new Date('2026-12-10T19:00:00Z'),
  () => {},
  { start: 'on' },
).answer({ action: 'status' }, 'hp_owner');
if (read.status !== 'status') throw new Error('no weather');
const status: WeatherStatus = read.weather;
const w = weatherWords('en');

describe('the Weather form', () => {
  it('sends back exactly what it read, in either language', () => {
    for (const lang of ['en', 'nl'])
      expect(weatherSettingsOf(weatherForm(status.settings, lang))).toEqual({ settings: status.settings });
  });

  it('takes a comma or a point, and says which panels are wrong', () => {
    const form = weatherForm(status.settings, 'nl');
    expect(form.panels[0]?.kWp).toBe('4,2');
    const [first, second] = form.panels;
    if (!first || !second) throw new Error('no panels');
    expect(weatherSettingsOf({ ...form, panels: [first, { ...second, kWp: '1,' }] })).toEqual({
      problem: 'badPanel',
      panel: second.key,
    });
    expect(weatherSettingsOf({ ...form, inverterKw: 'five' })).toEqual({ problem: 'badInverter' });
    expect(weatherSettingsOf({ ...form, inverterKw: '' })).toMatchObject({ settings: { inverterKw: null } });
  });

  it('starts new panels facing the noon sun, and stops at eight', () => {
    let form = weatherForm(status.settings);
    expect(weatherAddPanels(form).panels.at(-1)?.direction).toBe(180);
    expect(weatherAddPanels(form, 'en', true).panels.at(-1)?.direction).toBe(0);
    for (let i = 0; i < 12; i++) form = weatherAddPanels(form);
    expect(form.panels).toHaveLength(8);
    expect(new Set(form.panels.map((p) => p.key)).size).toBe(8);
  });
});

describe('what the page says', () => {
  it('names the square on both halves of the globe', () => {
    expect(weatherSquareText({ south: -5, north: 0, west: -75, east: -70 }, w)).toBe(
      '5° south to 0° north, 75° west to 70° west',
    );
  });

  it('asks for attention only where something is wrong', () => {
    const at = (state: WeatherStatus['area']['state']) => weatherAreaText({ ...status.area, state }, w, {});
    expect(at('off')).toEqual({ text: null, attention: false });
    expect(at('waiting').attention).toBe(false);
    expect(at('no_position')).toEqual({ text: w.place, attention: true });
    expect(at('old').attention).toBe(true);
  });

  it('leaves tomorrow out when there is no tomorrow yet', () => {
    const solar = { today: 3.21, tomorrow: null, hours: [], learned: null };
    expect(solarText(solar, w, 'en')).toEqual({ expect: 'Today 3.2 kWh', learned: null });
    expect(solarText(null, w)).toBeNull();
  });

  it('reads the nearest compass point', () => {
    expect([0, 22, 23, 170, 350].map((d) => compassPoint(d, w))).toEqual([
      'North',
      'North',
      'Northeast',
      'South',
      'North',
    ]);
  });

  it('keeps a chosen sensor that isn’t there now', () => {
    const gone = { ...status, candidates: [] };
    expect(weatherSensorChoices(gone, 'temperature')).toMatchObject([{ value: 'garden-sensor.temperature' }]);
    expect(weatherSensorChoices(gone, 'wind')).toEqual([]);
  });
});
