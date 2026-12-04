import { describe, expect, it } from 'vitest';
import {
  formatHouseEnergy,
  formatHouseNumber,
  formatHouseOwnName,
  formatHousePower,
  formatHouseStatus,
  formatHouseSummaryParts,
  formatHouseTemp,
} from './format';

describe('House numbers in the person’s language', () => {
  it('writes a decimal comma in Dutch and a point in English', () => {
    expect(formatHouseTemp(21.4, 'C', { decimals: 1, locale: 'nl-NL' })).toBe('21,4°');
    expect(formatHouseTemp(21.4, 'C', { decimals: 1, locale: 'en' })).toBe('21.4°');
    expect(formatHousePower(7400, { locale: 'nl' })).toBe('7,4 kW');
    expect(formatHousePower(7400)).toBe('7.4 kW');
    expect(formatHousePower(400, { kwOnly: true, locale: 'nl-NL' })).toBe('0,4 kW');
    expect(formatHouseEnergy(9.64, 'nl-NL')).toBe('9,6 kWh');
  });

  it('keeps the typographic minus and no grouping', () => {
    expect(formatHouseTemp(-8, 'C', { locale: 'nl-NL' })).toBe('−8°');
    expect(formatHousePower(-1200, { locale: 'nl-NL' })).toBe('−1,2 kW');
    expect(formatHouseNumber(-0.04, 1, 'en')).toBe('0.0');
    expect(formatHouseEnergy(1234.5, 'en')).toBe('1234.5 kWh');
  });

  it('says the summary line and a reading in Dutch numbers', () => {
    const parts = formatHouseSummaryParts(
      {
        lightsOn: 11,
        lightsTotal: 20,
        insideTemp: { value: 21.4, unit: 'C' },
        gridPower: { watts: 1200, direction: 'import' },
      } as Parameters<typeof formatHouseSummaryParts>[0],
      { locale: 'nl-NL' },
    );
    expect(parts.join(' · ')).toContain('21,4°');
    expect(parts.join(' · ')).toContain('1,2');
    expect(formatHouseStatus({ kind: 'reading', value: 3.25, unit: 'bar' }, 'nl-NL')).toBe('3,3 bar');
    expect(formatHouseStatus({ kind: 'reading', value: -2.5, unit: '°C' }, 'nl-NL')).toBe('−2,5°C');
    expect(formatHouseStatus({ kind: 'energy', energyKwh: 12.34 }, 'nl-NL')).toBe('12,3 kWh');
  });
});

describe('a house’s own name', () => {
  it('shows the name setup gave it in the viewer’s language and keeps a name someone gave it', () => {
    expect(formatHouseOwnName('House', 'nl-NL')).toBe('Huis');
    expect(formatHouseOwnName('Huis', 'en')).toBe('House');
    expect(formatHouseOwnName('Zomerhuis', 'en')).toBe('Zomerhuis');
  });
});
