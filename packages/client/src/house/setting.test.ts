import type { ProjectedHouseCapability } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../http/errors';
import { houseAnswerLost } from './index';
import {
  checkHouseSettingNumber,
  formatHouseSettingRange,
  formatHouseSettingValue,
  houseSetting,
  houseSettingAction,
  houseSettingDraft,
  houseSettingMatches,
  houseSettingNeedsMinus,
  houseSettingWithValue,
  isHouseSetting,
} from './setting';

function cap(
  meta: Partial<ProjectedHouseCapability['meta']>,
  state: Partial<ProjectedHouseCapability['state']> = {},
): Pick<ProjectedHouseCapability, 'kind' | 'meta' | 'state'> {
  return {
    kind: 'button',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null, ...meta },
    state: { available: true, stale: false, lastChanged: null, ...state },
  };
}

describe('houseSetting', () => {
  it('reads a choice with its options and the option it is on', () => {
    const s = houseSetting(cap({ haDomain: 'select', options: ['Away', 'Low', 'Boost'] }, { value: 'Low' }));
    expect(s).toEqual({ kind: 'select', options: ['Away', 'Low', 'Boost'], value: 'Low' });
  });

  it('reads a number with its range, step and unit', () => {
    const s = houseSetting(cap({ haDomain: 'number', min: 40, max: 60, step: 1, unit: '°C' }, { value: 50 }));
    expect(s).toEqual({ kind: 'number', value: 50, min: 40, max: 60, step: 1, unit: '°C' });
    expect(houseSetting(cap({ haDomain: 'input_number' }, { value: '12.5' }))).toMatchObject({ value: 12.5 });
  });

  it('leaves press-only buttons, choices without options and plain readings alone', () => {
    expect(houseSetting(cap({ haDomain: 'button' }))).toBeNull();
    expect(houseSetting(cap({}))).toBeNull();
    expect(houseSetting(cap({ haDomain: 'select', options: [] }))).toBeNull();
    expect(isHouseSetting(cap({ haDomain: 'input_select', options: ['A'] }))).toBe(true);
  });
});

describe('setting words', () => {
  const number = { kind: 'number', value: 21.5, min: 16, max: 28, step: 0.5, unit: '°C' } as const;

  it('says the value in the setting’s own unit, or that it isn’t known yet', () => {
    expect(formatHouseSettingValue(number, 'en')).toBe('21.5°C');
    expect(formatHouseSettingValue({ ...number, value: -2, unit: 'h' }, 'en')).toBe('−2.0 h');
    expect(formatHouseSettingValue(number, 'nl')).toBe('21,5°C');
    expect(formatHouseSettingValue({ kind: 'select', options: ['A'], value: null }, 'nl')).toBe(
      'Nog niet bekend',
    );
  });

  it('says the range, with the unit once', () => {
    expect(formatHouseSettingRange(number, 'en')).toBe('16 to 28°C');
    expect(formatHouseSettingRange({ min: 0, max: 100, step: 1, unit: '%' }, 'nl')).toBe('0 tot 100%');
    expect(formatHouseSettingRange({ min: null, max: null, step: null, unit: null }, 'en')).toBeNull();
  });
});

describe('checkHouseSettingNumber', () => {
  const s = { min: 40, max: 60, step: 5, unit: '°C' };

  it('puts a typed number on the device’s step, a comma working as the decimal mark', () => {
    expect(checkHouseSettingNumber('52', s, 'en')).toEqual({ ok: true, value: 50 });
    expect(checkHouseSettingNumber('0,25', { min: 0, max: 1, step: 0.25, unit: null }, 'nl')).toEqual({
      ok: true,
      value: 0.25,
    });
  });

  it('says what to type when it isn’t a number or falls outside the range', () => {
    expect(checkHouseSettingNumber('warm', s, 'en')).toEqual({ ok: false, problem: 'Type a number.' });
    expect(checkHouseSettingNumber('70', s, 'en')).toEqual({
      ok: false,
      problem: 'Pick a number from 40 to 60.',
    });
    expect(checkHouseSettingNumber('-1', { min: 0, max: null, step: null, unit: null }, 'nl')).toEqual({
      ok: false,
      problem: 'Kies 0 of meer.',
    });
  });

  it('changes a setting with set_value and starts the field at the value it has', () => {
    expect(houseSettingAction('Boost')).toEqual({ kind: 'set_value', value: 'Boost' });
    expect(
      houseSettingDraft({ kind: 'number', value: 0.1 + 0.2, min: null, max: null, step: null, unit: null }),
    ).toBe('0.3');
    expect(
      houseSettingDraft({ kind: 'number', value: 21.5, min: null, max: null, step: null, unit: null }, 'nl'),
    ).toBe('21,5');
  });
});

describe('a setting on its way', () => {
  const number = { kind: 'number' as const, value: 50, min: 40, max: 60, step: 0.5, unit: '°C' };

  it('knows when the device has the value sent, within half a step', () => {
    expect(houseSettingMatches(number, 50)).toBe(true);
    expect(houseSettingMatches({ ...number, value: 50.2 }, 50)).toBe(true);
    expect(houseSettingMatches(number, 55)).toBe(false);
    expect(houseSettingMatches({ ...number, value: null }, 50)).toBe(false);
    const choice = { kind: 'select' as const, options: ['Low', 'Boost'], value: 'Low' };
    expect(houseSettingMatches(choice, 'Low')).toBe(true);
    expect(houseSettingMatches(choice, 'Boost')).toBe(false);
    expect(formatHouseSettingValue(houseSettingWithValue(number, 55), 'en')).toBe('55.0°C');
  });

  it('asks for a keyboard with a minus only when the range goes below zero', () => {
    expect(houseSettingNeedsMinus({ min: -5 })).toBe(true);
    expect(houseSettingNeedsMinus({ min: null })).toBe(true);
    expect(houseSettingNeedsMinus({ min: 0 })).toBe(false);
    expect(houseSettingNeedsMinus({ min: 40 })).toBe(false);
  });

  it('tells an answer that never came from the box refusing', () => {
    expect(houseAnswerLost(new TypeError('Failed to fetch'))).toBe(true);
    expect(
      houseAnswerLost(new ApiError(503, 'unavailable', 'x', null, 'house.act', {}, { code: 'unavailable' })),
    ).toBe(true);
    expect(houseAnswerLost(new ApiError(409, 'conflict', 'x', null, 'house.act', {}, { code: 'busy' }))).toBe(
      false,
    );
    expect(
      houseAnswerLost(
        new ApiError(503, 'unavailable', 'x', null, 'house.act', {}, { code: 'source_unavailable' }),
      ),
    ).toBe(false);
  });
});
