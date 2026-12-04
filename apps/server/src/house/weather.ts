/**
 * Outside weather for the House status line: uses Whombat's own weather for the box's place when the
 * owner set one, and falls back to Home Assistant's `weather.*` entity when no place is set.
 */
import {
  type HouseSummaryLine,
  type PlaceInput,
  temperatureIn,
  weatherUnitsFor,
  windMsToBeaufort,
} from '@whombat/core';
import { placeOfBurrow } from '../place/store';
import type { Services } from '../services';
import { stepNow, stepSymbol } from '../weather/forecast';
import { weatherFor } from '../weather/service';

export async function outsideWeatherForHouse(
  services: Services,
  burrow: { place: PlaceInput | null; timeZone: string },
  haFallback: () => HouseSummaryLine['outsideWeather'],
): Promise<HouseSummaryLine['outsideWeather']> {
  // Prefer Whombat's own weather when the box has a configured place.
  if (burrow.place) {
    const place = placeOfBurrow(burrow);
    if (place) {
      try {
        const forecast = await weatherFor(services).forecast(place.lat, place.lon);
        if (forecast) {
          const now = services.clock().getTime();
          const step = stepNow(forecast, now);
          if (step) {
            const units = weatherUnitsFor(place.country);
            const value = Math.round(temperatureIn(units.temperature, step.temp) * 10) / 10;
            const symbol = stepSymbol(step);
            const condition = symbol ?? 'unknown';
            return {
              temp: value,
              unit: units.temperature,
              condition: condition.slice(0, 80),
              source: 'whombat',
              windBft: windMsToBeaufort(step.wind),
            };
          }
        }
      } catch {
        // Fall through to HA fallback if MET cannot be reached.
      }
    }
  }
  return haFallback();
}
