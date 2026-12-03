/**
 * The apps' helpers for House history and energy (`@whombat/client/house-history`): what an import shows, the energy
 * chart's stack, axis ticks, period stepping and House's refusal codes.
 */
import type { HouseEnergyResponse, HouseHistoryImportJobView } from '@whombat/core';
import { HOUSE_HISTORY_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import {
  buildEnergyChartModel,
  formatHistoryValue,
  houseHistoryAvailable,
  houseHistoryImportStatus,
  houseHistoryRefusal,
  niceHistoryAxis,
  shiftEnergyDate,
} from './index';

function job(patch: Partial<HouseHistoryImportJobView>): HouseHistoryImportJobView {
  return {
    id: 'hhi_example',
    houseId: 'hse_example',
    sourceId: 'hsr_example',
    deviceId: 'hdv_example',
    state: 'pending',
    sensorCount: 2,
    sensorsDone: 0,
    importedHours: 0,
    skippedOverlapHours: 0,
    errorCode: null,
    sensorErrors: [],
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...patch,
  };
}

function refusal(code: string): ApiError {
  return new ApiError(400, 'bad_request', 'Nothing to import', {}, 'house.history.import', {}, { code });
}

describe('house history helpers', () => {
  it('knows which boxes have history', () => {
    expect(houseHistoryAvailable({ major: SESSION_PROTOCOL.major, minor: HOUSE_HISTORY_MINOR })).toBe(true);
    expect(houseHistoryAvailable({ major: SESSION_PROTOCOL.major, minor: HOUSE_HISTORY_MINOR - 1 })).toBe(
      false,
    );
    expect(houseHistoryAvailable(null)).toBe(false);
  });

  it('says what an import is doing, and why one brought nothing', () => {
    expect(houseHistoryImportStatus(null)).toEqual({ kind: 'idle' });
    expect(houseHistoryImportStatus(job({ state: 'pending' }))).toEqual({ kind: 'running' });
    expect(houseHistoryImportStatus(job({ state: 'running', importedHours: 100 }))).toEqual({
      kind: 'running',
    });
    expect(houseHistoryImportStatus(job({ state: 'done', importedHours: 240 }))).toEqual({
      kind: 'done',
      importedHours: 240,
    });
    expect(houseHistoryImportStatus(job({ state: 'failed', errorCode: 'source_unavailable' }))).toEqual({
      kind: 'failed',
      reason: 'source_unavailable',
    });
    expect(houseHistoryImportStatus(job({ state: 'failed', errorCode: 'access_denied' }))).toEqual({
      kind: 'failed',
      reason: 'access_denied',
    });
    // Home Assistant knew none of the device's sensors.
    expect(
      houseHistoryImportStatus(
        job({
          state: 'done',
          sensorErrors: [
            { capabilityId: 'hcp_a', error: 'not_found' },
            { capabilityId: 'hcp_b', error: 'incompatible_unit' },
          ],
        }),
      ),
    ).toEqual({ kind: 'failed', reason: 'nothing_to_import' });
    // Whombat already had every hour: an import of nothing, not a failure.
    expect(houseHistoryImportStatus(job({ state: 'done', skippedOverlapHours: 240 }))).toEqual({
      kind: 'done',
      importedHours: 0,
    });
    // The request itself was refused.
    expect(houseHistoryImportStatus(null, refusal('no_matching_sensors'))).toEqual({
      kind: 'failed',
      reason: 'nothing_to_import',
    });
    expect(houseHistoryImportStatus(job({ state: 'done' }), new Error('offline'))).toEqual({
      kind: 'failed',
      reason: null,
    });
  });

  it('reads House refusal codes from errors', () => {
    expect(houseHistoryRefusal(refusal('invalid_range'))).toBe('invalid_range');
    expect(houseHistoryRefusal(refusal('something_else'))).toBeNull();
    expect(houseHistoryRefusal(new Error('plain'))).toBeNull();
  });

  it('stacks what the home used and leaves the export out of the chart', () => {
    const bucket = (
      labelKey: string,
      gridIn: number | null,
      solar: number | null,
      gridOut: number | null,
    ) => ({
      start: '2026-12-01T00:00:00.000Z',
      end: '2026-12-01T01:00:00.000Z',
      labelKey,
      gridInKwh: gridIn,
      gridOutKwh: gridOut,
      solarKwh: solar,
      batteryInKwh: null,
      batteryOutKwh: null,
    });
    const energy: HouseEnergyResponse = {
      houseId: 'hse_example',
      period: 'day',
      date: '2026-12-01',
      timeZone: 'Europe/Amsterdam',
      rangeStart: '2026-11-30T23:00:00.000Z',
      rangeEnd: '2026-12-01T23:00:00.000Z',
      bucketResolution: 'hour',
      hasHouseFlow: true,
      totals: {
        gridInKwh: 1.5,
        gridOutKwh: 9,
        solarKwh: 2,
        batteryInKwh: null,
        batteryOutKwh: null,
        homeKwh: 0,
        selfSufficiencyPct: null,
      },
      buckets: [
        bucket('2026-12-01T00', 0.5, 0, 0),
        bucket('2026-12-01T12', 1, 2, 9),
        bucket('2026-12-01T13', null, null, null),
      ],
      devices: [],
      totalDevices: 0,
      nextCursor: null,
    };
    const model = buildEnergyChartModel(energy, 'en-GB');
    expect(model.empty).toBe(false);
    // Three kilowatt-hours used at noon set the scale, not the nine sent back.
    expect(model.max).toBeGreaterThanOrEqual(3);
    expect(model.max).toBeLessThan(9);
    expect(model.gridIn).toEqual([0.5, 1, null]);
    expect(model.timeTicks.map((tick) => tick.label)).toEqual(['00:00', '12:00', '13:00']);
  });

  it('draws clean axes', () => {
    expect(niceHistoryAxis([])).toEqual({ min: 0, max: 1, ticks: [0, 0.5, 1] });
    const temp = niceHistoryAxis([19.2, 21.7, null]);
    expect(temp.min).toBeLessThanOrEqual(19.2);
    expect(temp.max).toBeGreaterThanOrEqual(21.7);
    expect(temp.ticks.length).toBeGreaterThanOrEqual(2);
    const energy = niceHistoryAxis([0.3, 1.2], { zeroBaseline: true });
    expect(energy.min).toBe(0);
    expect(energy.ticks[0]).toBe(0);
  });

  it('steps energy periods across months and years', () => {
    expect(shiftEnergyDate('day', '2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftEnergyDate('week', '2026-12-28', -1)).toBe('2026-12-21');
    expect(shiftEnergyDate('month', '2026-03-31', -1)).toBe('2026-02-01');
    expect(shiftEnergyDate('year', '2026-06-15', 1)).toBe('2027-01-01');
    expect(shiftEnergyDate('day', 'not-a-date', 1)).toBe('not-a-date');
  });

  it('formats values with their unit in the person’s language', () => {
    expect(formatHistoryValue(21.456, '°C', 'en-GB')).toBe('21.5 °C');
    expect(formatHistoryValue(1234.5, 'kWh', 'nl-NL')).toBe('1.235 kWh');
    expect(formatHistoryValue(48, '%', 'en-GB')).toBe('48%');
    expect(formatHistoryValue(null, 'W', 'en-GB')).toBe('—');
  });
});
