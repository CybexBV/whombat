/**
 * The apps' helpers for House history and energy (`@whombat/client/house-history`): what an import shows, the energy
 * chart's stack, axis ticks, period stepping and House's refusal codes.
 */
import type {
  HouseCapabilityHistoryResponse,
  HouseEnergyResponse,
  HouseHistoryImportJobView,
} from '@whombat/core';
import { HOUSE_HISTORY_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import {
  buildCapabilityChartModel,
  buildEnergyChartModel,
  formatHistoryCount,
  formatHistoryValue,
  formatImportedAt,
  houseDeviceFromHomeAssistant,
  houseHistoryAvailable,
  houseHistoryImportStatus,
  houseHistoryImportsSummary,
  houseHistoryRefusal,
  houseReadingHasHistory,
  niceHistoryAxis,
  readWholeHistoryRange,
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
    // Whombat already had every hour: up to date, not a failure.
    expect(houseHistoryImportStatus(job({ state: 'done', skippedOverlapHours: 240 }))).toEqual({
      kind: 'upToDate',
    });
    // No hour at all, and no sensor said why: nothing found.
    expect(houseHistoryImportStatus(job({ state: 'done' }))).toEqual({
      kind: 'failed',
      reason: 'nothing_to_import',
    });
    // Some sensors brought nothing while others did: partial.
    expect(
      houseHistoryImportStatus(
        job({
          state: 'done',
          importedHours: 120,
          sensorCount: 4,
          sensorErrors: [
            { capabilityId: 'hcp_a', error: 'not_found' },
            { capabilityId: 'hcp_b', error: 'incompatible_kind' },
          ],
        }),
      ),
    ).toEqual({ kind: 'partial', importedHours: 120, missedSensors: 2 });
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
    // At noon the sun made 2 kWh and 9 went back to the grid: none of the sun's energy was used by the home then, so
    // the 1 kWh from the grid sets the scale, not the 2 made nor the 9 sent back.
    expect(model.max).toBeGreaterThanOrEqual(1);
    expect(model.max).toBeLessThan(2);
    expect(model.gridIn).toEqual([0.5, 1, null]);
    expect(model.solarUsed).toEqual([0, 0, null]);
    expect(model.timeTicks.map((tick) => tick.label)).toEqual(['00:00', '12:00', '13:00']);
  });

  it('puts the times under an energy chart on whole steps of the clock and the calendar', () => {
    const bucket = (labelKey: string, gridIn: number) => ({
      start: '2026-12-01T00:00:00.000Z',
      end: '2026-12-01T01:00:00.000Z',
      labelKey,
      gridInKwh: gridIn,
      gridOutKwh: 0,
      solarKwh: 0,
      batteryInKwh: null,
      batteryOutKwh: null,
    });
    const base = {
      houseId: 'hse_example',
      timeZone: 'UTC',
      rangeStart: '2026-12-01T00:00:00.000Z',
      rangeEnd: '2026-12-02T00:00:00.000Z',
      hasHouseFlow: true,
      totals: {
        gridInKwh: 1,
        gridOutKwh: 0,
        solarKwh: 0,
        batteryInKwh: null,
        batteryOutKwh: null,
        homeKwh: 1,
        selfSufficiencyPct: null,
      },
      devices: [],
      totalDevices: 0,
      nextCursor: null,
    };
    const hours = Array.from({ length: 24 }, (_, h) =>
      bucket(`2026-12-01T${String(h).padStart(2, '0')}`, 0.1),
    );
    const day = buildEnergyChartModel(
      {
        ...base,
        period: 'day',
        date: '2026-12-01',
        bucketResolution: 'hour',
        buckets: hours,
      } as HouseEnergyResponse,
      'en-GB',
    );
    expect(day.timeTicks.map((t) => t.label)).toEqual(['00:00', '06:00', '12:00', '18:00']);
    const months = Array.from({ length: 12 }, (_, m) => bucket(`2026-${String(m + 1).padStart(2, '0')}`, 1));
    const year = buildEnergyChartModel(
      {
        ...base,
        period: 'year',
        date: '2026-01-01',
        bucketResolution: 'month',
        buckets: months,
      } as HouseEnergyResponse,
      'en-GB',
    );
    expect(year.timeTicks.map((t) => t.index)).toEqual([0, 2, 4, 6, 8, 10]);
  });

  it('stacks only the sun’s energy the home used itself', () => {
    const energy: HouseEnergyResponse = {
      houseId: 'hse_example',
      period: 'day',
      date: '2026-12-01',
      timeZone: 'UTC',
      rangeStart: '2026-12-01T00:00:00.000Z',
      rangeEnd: '2026-12-02T00:00:00.000Z',
      bucketResolution: 'hour',
      hasHouseFlow: true,
      totals: {
        gridInKwh: 0.2,
        gridOutKwh: 1,
        solarKwh: 3,
        batteryInKwh: 0.5,
        batteryOutKwh: 0,
        homeKwh: 1.7,
        selfSufficiencyPct: null,
      },
      buckets: [
        {
          start: '2026-12-01T12:00:00.000Z',
          end: '2026-12-01T13:00:00.000Z',
          labelKey: '2026-12-01T12',
          gridInKwh: 0.2,
          gridOutKwh: 1,
          solarKwh: 3,
          batteryInKwh: 0.5,
          batteryOutKwh: 0,
        },
      ],
      devices: [],
      totalDevices: 0,
      nextCursor: null,
    };
    const model = buildEnergyChartModel(energy, 'en-GB');
    // 3 made, 1 to the grid and 0.5 into the battery: 1.5 used, and 0.2 from the grid on top makes 1.7.
    expect(model.solarUsed).toEqual([1.5]);
    expect(model.max).toBeGreaterThanOrEqual(1.7);
    expect(model.max).toBeLessThan(3);
  });

  it('reads every page of a range, so the chart ends at now', async () => {
    const now = Date.UTC(2026, 11, 4, 12);
    const hour = 3_600_000;
    // Thirty days of hours: 720 points, two pages of 400.
    const all = Array.from({ length: 720 }, (_, i) => ({
      start: new Date(now - (720 - i) * hour).toISOString(),
      end: new Date(now - (719 - i) * hour).toISOString(),
      mean: i,
      min: i,
      max: i,
      sum: null,
      state: null,
      change: null,
      samples: 1,
      origin: 'whombat' as const,
    }));
    const page = (cursor: string | undefined): HouseCapabilityHistoryResponse => {
      const offset = cursor ? Number(cursor) : 0;
      const points = all.slice(offset, offset + 400);
      return {
        houseId: 'hse_example',
        deviceId: 'hdv_example',
        capabilityId: 'hcp_example',
        name: 'Living room',
        statKind: 'measurement',
        unit: '°C',
        resolution: '1h',
        rangeStart: all[0]?.start ?? '',
        rangeEnd: new Date(now).toISOString(),
        summary: { mean: 359.5, min: 0, max: 719, totalChange: null, latestState: null, pointCount: 720 },
        points,
        nextCursor: offset + 400 < all.length ? String(offset + 400) : null,
      };
    };
    const cursors: (string | undefined)[] = [];
    const whole = await readWholeHistoryRange(async (cursor) => {
      cursors.push(cursor);
      return page(cursor);
    });
    expect(cursors).toEqual([undefined, '400']);
    expect(whole.points).toHaveLength(720);
    expect(whole.points.at(-1)?.end).toBe(new Date(now).toISOString());
    expect(whole.summary.max).toBe(719);
    expect(whole.nextCursor).toBeNull();

    // A range that never ends stops after the most pages a card reads.
    let reads = 0;
    await readWholeHistoryRange(async () => {
      reads += 1;
      return { ...page(undefined), nextCursor: 'again' };
    }, 3);
    expect(reads).toBe(3);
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

  it('places history by time across the range, with gaps as gaps and labels on even times', () => {
    const point = (start: string, mean: number) => ({
      start,
      end: start,
      mean,
      min: mean,
      max: mean,
      sum: null,
      state: mean,
      change: null,
      samples: 1,
      origin: 'whombat' as const,
    });
    const day: HouseCapabilityHistoryResponse = {
      houseId: 'hse_example',
      deviceId: 'hdv_example',
      capabilityId: 'hcp_example',
      name: 'Supply temperature',
      statKind: 'measurement',
      unit: '°C',
      resolution: '5m',
      rangeStart: '2026-12-03T11:22:00.000Z',
      rangeEnd: '2026-12-04T11:22:00.000Z',
      summary: { mean: 21, min: 20, max: 22, totalChange: null, latestState: 22, pointCount: 3 },
      // Two hours of data, then nothing, then the last five minutes.
      points: [
        point('2026-12-04T08:00:00.000Z', 20),
        point('2026-12-04T08:05:00.000Z', 21),
        point('2026-12-04T11:20:00.000Z', 22),
      ],
      nextCursor: null,
    } as HouseCapabilityHistoryResponse;
    const model = buildCapabilityChartModel(day, 'en-GB', 'Europe/Amsterdam');
    expect(model.values).toHaveLength(289);
    expect(model.values.filter((v) => v !== null)).toEqual([20, 21, 22]);
    // The first hours have nothing: the short stretch fills only its own part, and the gap between stays empty.
    expect(model.values.slice(0, 200).every((v) => v === null)).toBe(true);
    expect(model.values[model.values.length - 1]).toBe(22);
    expect(model.lastIndex).toBe(model.values.length - 1);
    // Whole hours six apart, in the house's time zone.
    expect(model.timeTicks.map((t) => t.label)).toEqual(['18:00', '00:00', '06:00', '12:00']);
    expect(buildCapabilityChartModel(day, 'en-GB', 'UTC').timeTicks.map((t) => t.label)).toEqual([
      '12:00',
      '18:00',
      '00:00',
      '06:00',
    ]);

    const year = buildCapabilityChartModel(
      {
        ...day,
        resolution: '1d',
        rangeStart: '2025-12-04T11:22:00.000Z',
        rangeEnd: '2026-12-04T11:22:00.000Z',
        points: [point('2026-06-30T22:00:00.000Z', 18)],
      },
      'en-GB',
      'Europe/Amsterdam',
    );
    expect(year.values.length).toBeGreaterThanOrEqual(365);
    expect(year.values.filter((v) => v !== null)).toEqual([18]);
    expect(year.pointLabels[year.values.indexOf(18)]).toBe('1 Jul 2026');
    expect(year.timeTicks.map((t) => t.label)).toEqual(['Jan 2026', 'Apr', 'Jul', 'Oct']);
  });

  it('steps energy periods across months and years', () => {
    expect(shiftEnergyDate('day', '2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftEnergyDate('week', '2026-12-28', -1)).toBe('2026-12-21');
    expect(shiftEnergyDate('month', '2026-03-31', -1)).toBe('2026-02-01');
    expect(shiftEnergyDate('year', '2026-06-15', 1)).toBe('2027-01-01');
    expect(shiftEnergyDate('day', 'not-a-date', 1)).toBe('not-a-date');
  });

  it('formats values with their unit in the person’s language', () => {
    expect(formatHistoryValue(21.456, '°C', 'en-GB')).toBe('21.5°C');
    expect(formatHistoryValue(1234.5, 'kWh', 'nl-NL')).toBe('1.235 kWh');
    expect(formatHistoryValue(48, '%', 'en-GB')).toBe('48%');
    expect(formatHistoryValue(null, 'W', 'en-GB')).toBe('—');
  });
});

describe('which readings have a history page', () => {
  const cap = (kind: string, meta: Record<string, unknown>, state: Record<string, unknown>) =>
    ({
      id: 'hcp_example',
      kind,
      name: 'Example',
      available: true,
      readOnly: true,
      canAct: false,
      meta: { deviceClass: null, unit: null, min: null, max: null, step: null, ...meta },
      state: { available: true, stale: false, lastChanged: null, ...state },
    }) as unknown as Parameters<typeof houseReadingHasHistory>[0];

  it('takes a number with a unit, a thermostat and a power reading', () => {
    expect(houseReadingHasHistory(cap('sensor', { unit: '°C' }, { value: 21.4 }))).toBe(true);
    expect(houseReadingHasHistory(cap('sensor', { unit: 'kWh' }, { value: 1204 }))).toBe(true);
    expect(houseReadingHasHistory(cap('climate', {}, { temperature: 20.6 }))).toBe(true);
    expect(houseReadingHasHistory(cap('energy', { deviceClass: 'power' }, { powerW: 7400 }))).toBe(true);
  });

  it('leaves out words, numbers without a unit and controls', () => {
    expect(houseReadingHasHistory(cap('sensor', {}, { value: 'Heating' }))).toBe(false);
    expect(houseReadingHasHistory(cap('sensor', {}, { value: 4.3 }))).toBe(false);
    expect(houseReadingHasHistory(cap('light', { unit: '%' }, { value: 40 }))).toBe(false);
  });

  it('offers the import only for a device bridged from Home Assistant', () => {
    expect(houseDeviceFromHomeAssistant([cap('sensor', { haDomain: 'sensor' }, { value: 1 })])).toBe(true);
    expect(houseDeviceFromHomeAssistant([cap('sensor', {}, { value: 1 })])).toBe(false);
  });
});

describe('a source’s imports in one line', () => {
  it('says how far a running import is, else the newest refusal, else all hours brought over', () => {
    const done = job({
      state: 'done',
      importedHours: 8760,
      sensorCount: 2,
      sensorsDone: 2,
      completedAt: '2026-12-01T10:00:00.000Z',
    });
    const running = job({ id: 'hhi_example2', state: 'running', sensorCount: 6, sensorsDone: 2 });
    expect(houseHistoryImportsSummary([running, done], 'hsr_example')).toEqual({
      kind: 'running',
      sensorsDone: 2,
      sensorCount: 6,
    });
    expect(houseHistoryImportsSummary([done, done], 'hsr_example')).toMatchObject({
      kind: 'done',
      importedHours: 17520,
    });
    expect(
      houseHistoryImportsSummary([job({ state: 'failed', errorCode: 'access_denied' }), done], 'hsr_example'),
    ).toEqual({ kind: 'failed', reason: 'access_denied' });
    expect(houseHistoryImportsSummary([done], 'hsr_other')).toBeNull();
  });

  it('says when sensors couldn’t come over, and when nothing did', () => {
    const partial = job({
      state: 'done',
      importedHours: 100,
      completedAt: '2026-12-02T10:00:00.000Z',
      sensorErrors: [{ capabilityId: 'hcp_a', error: 'not_found' }],
    });
    const older = job({
      id: 'hhi_older',
      state: 'done',
      importedHours: 50,
      sensorErrors: [{ capabilityId: 'hcp_b', error: 'not_found' }],
    });
    // The device's newest import says what is missing now; its older one counts only for hours.
    expect(houseHistoryImportsSummary([partial, older], 'hsr_example')).toEqual({
      kind: 'partial',
      importedHours: 150,
      at: '2026-12-02T10:00:00.000Z',
      missedSensors: 1,
    });
    expect(houseHistoryImportsSummary([job({ state: 'done' })], 'hsr_example')).toMatchObject({
      kind: 'nothing',
    });
    expect(
      houseHistoryImportsSummary([job({ state: 'done', skippedOverlapHours: 24 })], 'hsr_example'),
    ).toMatchObject({ kind: 'upToDate' });
  });

  it('marks thousands and says when an import finished', () => {
    expect(formatHistoryCount(52560, 'en')).toBe('52,560');
    expect(formatHistoryCount(52560, 'nl')).toBe('52.560');
    // English with Dutch numbers: grouped as the region writes them, like the decimals beside it.
    expect(formatHistoryCount(52560, 'en-NL')).toBe('52.560');
    const now = Date.parse('2026-12-04T15:00:00.000Z');
    expect(formatImportedAt('2026-12-04T09:05:00.000Z', 'en', { timeZone: 'UTC', now })).toBe('09:05');
    expect(formatImportedAt('2026-12-01T09:05:00.000Z', 'en', { timeZone: 'UTC', now })).toBe('1 Dec');
    expect(formatImportedAt('2026-12-01T09:05:00.000Z', 'nl', { timeZone: 'UTC', now })).toMatch(/^1 dec/);
  });
});
