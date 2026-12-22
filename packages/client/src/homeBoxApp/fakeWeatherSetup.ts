/** The made-up home's weather (Home API 2.60, `weather.setup`): two fixed days, one of sun and one of rain. */
import {
  type HomeLiveMessage,
  type SolarArray,
  type SolarOutlook,
  type WeatherSettings,
  type WeatherSetupInput,
  WeatherSetupOutput,
  type WeatherStatus,
} from '@whombat/home-api/v2';
import { createFakeChanges } from './fakeSourcesChange';

export interface FakeWeatherOptions {
  /** What is set up at the start; `off` for a home that has nothing yet. */
  start?: 'off' | 'on' | undefined;
  /** The home has no place on the map. */
  noPlace?: boolean | undefined;
  /** Feeds of an older file. */
  older?: boolean | undefined;
}
const SQUARE = { south: 50, west: 5, north: 55, east: 10 };
const HOUR = 3_600_000;
const SENSORS: WeatherStatus['candidates'] = [
  { sensor: 'temperature', value: 'garden-sensor.temperature', name: 'Garden sensor' },
  { sensor: 'temperature', value: 'shed-sensor.temperature', name: 'Shed' },
  { sensor: 'humidity', value: 'garden-sensor.humidity', name: 'Garden sensor' },
  { sensor: 'rain', value: 'weather-station.rain', name: 'Weather station' },
  { sensor: 'wind', value: 'weather-station.wind', name: 'Weather station' },
  { sensor: 'light', value: 'weather-station.lux', name: 'Weather station' },
];
const OFF: WeatherSettings = {
  area: false,
  sensors: { temperature: null, humidity: null, rain: null, wind: null, light: null },
  uses: { dashboard: false, energy: false, climate: false, water: false, rules: [] },
  panels: [],
  inverterKw: null,
};
const ON: WeatherSettings = {
  area: true,
  sensors: { ...OFF.sensors, temperature: 'garden-sensor.temperature', rain: 'weather-station.rain' },
  uses: { dashboard: true, energy: true, climate: false, water: true, rules: [] },
  panels: [
    { name: 'South roof', kWp: 4.2, tilt: 35, direction: 170 },
    { name: 'Garage', kWp: 1.6, tilt: 10, direction: 260 },
  ],
  inverterKw: 5,
};

export function createFakeWeatherSetup(
  now: () => Date,
  emit: (message: HomeLiveMessage) => void,
  options: FakeWeatherOptions = {},
) {
  let settings: WeatherSettings = structuredClone(options.start === 'on' ? ON : OFF);
  let older: WeatherStatus['older'] = options.older
    ? [{ feed: 'wf_aaaaaaaaaaaaaaaa', name: 'Old weather feed', what: 'weather', state: 'fresh' }]
    : [];
  const changes = createFakeChanges<
    Extract<WeatherSetupInput, { action: 'preview' }>['change'],
    { weather: WeatherStatus }
  >(now, (change) => {
    const before = { settings, older };
    if (change.kind === 'settings') settings = structuredClone(change.settings);
    else older = older.filter((f) => f.feed !== change.feed);
    emit({ kind: 'changed', what: ['settings', 'dashboards'] });
    return {
      body: { weather: status() },
      back: () => {
        ({ settings, older } = before);
        emit({ kind: 'changed', what: ['settings', 'dashboards'] });
      },
    };
  });
  const hour = (n: number) => new Date(Math.floor(now().getTime() / HOUR) * HOUR + n * HOUR).toISOString();

  /** Enough to follow the form: more panels, a roof nearer the sun or a bigger inverter gives more. */
  function solar(s: WeatherSettings): SolarOutlook | null {
    if (!s.area || !s.panels.length) return null;
    const of = (p: SolarArray) => {
      const away = Math.abs(((p.direction - 180 + 540) % 360) - 180) / 180;
      return p.kWp * (1 - away * (p.tilt / 90) * 0.8) * (1 - Math.abs(p.tilt - 35) / 180);
    };
    const peak = s.panels.reduce((sum, p) => sum + of(p), 0) * 0.55;
    const kWh = (share: number) =>
      Math.round(Math.min(peak * share, s.inverterKw ?? Number.POSITIVE_INFINITY) * 10) / 10;
    const hours = Array.from({ length: 24 }, (_, i) => ({ at: hour(i), kWh: kWh(i % 24 < 6 ? 0.7 : 0.1) }));
    const total = (share: number) => Math.round(peak * share * 10) / 10;
    return { today: total(3.4), tomorrow: total(1.2), hours, learned: 0.94 };
  }
  function status(): WeatherStatus {
    const ready = settings.area && !options.noPlace;
    return {
      revision: changes.revision(),
      settings: structuredClone(settings),
      area: {
        state: !settings.area ? 'off' : options.noPlace ? 'no_position' : 'ready',
        square: options.noPlace ? null : SQUARE,
        made: ready ? hour(-6) : null,
        until: ready ? hour(66) : null,
        credit: {
          text: 'Contains modified ECMWF open data',
          url: 'https://creativecommons.org/licenses/by/4.0/',
        },
      },
      candidates: SENSORS,
      hours: ready
        ? [4.1, 3.8, 3.6].map((temperature, i) => ({
            at: hour(i + 1),
            temperature,
            rain: 20 + i * 15,
            sky: 'cloudy',
          }))
        : [],
      solar: options.noPlace ? null : solar(settings),
      older,
    };
  }

  function answer(input: WeatherSetupInput, person: string): WeatherSetupOutput {
    switch (input.action) {
      case 'status':
        return { status: 'status', weather: status() };
      case 'preview': {
        const { change } = input;
        if (change.kind === 'stopOlder' && !older.some((f) => f.feed === change.feed))
          return changes.refuse('unknown_ref');
        if (change.kind === 'settings') {
          if (change.settings.area && options.noPlace) return changes.refuse('no_position');
          for (const [sensor, value] of Object.entries(change.settings.sensors))
            if (value && !SENSORS.some((s) => s.sensor === sensor && s.value === value))
              return changes.refuse('wrong_value');
        }
        const next = change.kind === 'settings' ? change.settings : settings;
        return changes.preview(person, input.revision, change, {
          fetches: next.area && !settings.area ? SQUARE : null,
          solar: solar(next),
          loses: [],
          losesMore: 0,
        });
      }
      case 'confirm': {
        const out = changes.confirm(person, input);
        if (out.status !== 'saved') return out;
        // Its own status carries the revision here.
        const { revision: _revision, ...saved } = out;
        return saved;
      }
      case 'undo': {
        const out = changes.undo(person, input.undo);
        return out.status === 'undone' ? { status: 'undone', weather: status() } : out;
      }
    }
  }
  return {
    answer: (input: WeatherSetupInput, person: string) => WeatherSetupOutput.parse(answer(input, person)),
  };
}
