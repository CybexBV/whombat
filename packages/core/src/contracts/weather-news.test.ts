import { describe, expect, it } from 'vitest';
import { DeskWidgetView } from '../domain/desk-screens.js';
import { WEATHER_CREDIT } from '../domain/weather.js';
import { MCP_TOOLS } from './mcp.js';
import { NewsHeadlinesInput } from './mcp-news.js';
import { WeatherForecastInput } from './mcp-weather.js';

const weatherView = {
  kind: 'weather',
  id: 'w_weather',
  title: 'Weather',
  at: '2026-11-26T08:00:00Z',
  place: 'Amsterdam',
  unit: 'C',
  now: { temp: 3, symbol: 'partlycloudy_day', text: 'Partly cloudy', wind: '4 m/s SW', feels: 0 },
  today: { high: 5, low: -1, rainMm: 0.4, rainChance: 20 },
  hours: [
    { at: '2026-11-26T09:00:00Z', temp: 3, symbol: 'partlycloudy_day' },
    { at: '2026-11-26T10:00:00Z', temp: 4, symbol: 'lightrain', rainMm: 0.2 },
  ],
  days: [
    { date: '2026-11-26', high: 5, low: -1, symbol: 'lightrain', rainMm: 0.4 },
    { date: '2026-11-27', high: 7, low: 2, symbol: 'cloudy' },
  ],
  sun: { rise: '2026-11-26T07:20:00Z', set: '2026-11-26T15:35:00Z' },
  credit: WEATHER_CREDIT,
} as const;

describe('the weather and news widgets', () => {
  it('keep a forecast within its hours and days', () => {
    const hours = Array.from({ length: 25 }, () => weatherView.hours[0]);
    expect(DeskWidgetView.safeParse({ ...weatherView, hours }).success).toBe(false);
    expect(
      DeskWidgetView.safeParse({ ...weatherView, days: [{ ...weatherView.days[0], date: '26-11' }] }).success,
    ).toBe(false);
    expect(DeskWidgetView.safeParse({ ...weatherView, now: { ...weatherView.now, temp: 3.5 } }).success).toBe(
      false,
    );
  });
});

describe('the assistant’s weather and news tools', () => {
  it('are read-only and need no key', () => {
    for (const name of ['weather_forecast', 'news_headlines'] as const)
      expect(MCP_TOOLS[name]).toMatchObject({ name, readOnly: true, requiredKey: null });
  });

  it('take their inputs within bounds', () => {
    expect(WeatherForecastInput.safeParse({}).success).toBe(true);
    expect(WeatherForecastInput.safeParse({ place: 'Lisbon', days: 7 }).success).toBe(true);
    expect(WeatherForecastInput.safeParse({ days: 8 }).success).toBe(false);
    expect(NewsHeadlinesInput.safeParse({ limit: 30, query: 'strike' }).success).toBe(true);
    expect(NewsHeadlinesInput.safeParse({ limit: 31 }).success).toBe(false);
  });
});
