import { describe, expect, it } from 'vitest';
import { type DashPickValue, dashSectionOf } from './dashboardEdit';
import { dashGreetingValues, dashOutsideRooms } from './dashOutside';

const value = (
  deviceName: string,
  roomName: string | null,
  over: Partial<DashPickValue> & { word?: string; own?: string; unit?: '°C' | 'm/s' } = {},
): DashPickValue => {
  const { word = 'temperature', own = 'Temperature', unit = '°C', ...rest } = over;
  const device = deviceName.toLowerCase().replaceAll(' ', '-');
  return {
    value: `${device}.${word}`,
    name: `${deviceName} · ${own}`,
    device,
    deviceName,
    deviceKind: 'sensor',
    room: roomName?.toLowerCase().replaceAll(' ', '-') ?? null,
    roomName,
    reading: { kind: 'number', value: 7, unit },
    writable: false,
    range: null,
    ...rest,
  };
};
const thermostat = value('Thermostat', 'Living room', { deviceKind: 'climate' });
const station = value('Weather station', 'Garden');
const barn = value('Climate sensor', 'Barn');
const pick = (values: DashPickValue[], outside?: string[]) => {
  const section = dashSectionOf('greeting', { values, outside })?.section;
  return section?.kind === 'greeting' ? section.temperature : 'no line';
};

describe('the outside temperature of a new date line', () => {
  it('leaves it out rather than show an indoor thermostat as outside', () => {
    expect(pick([thermostat], [])).toBeUndefined();
    expect(pick([thermostat])).toBeUndefined();
  });

  it('takes a room the home marks as outside first, whatever it is called', () => {
    const yard = value('Climate sensor', 'Achter');
    const heatPump = value('Heat pump', 'Utility room', {
      own: 'Outside temperature',
      deviceKind: 'climate',
    });
    expect(pick([thermostat, heatPump, yard], ['achter'])).toBe(yard.value);
    expect(pick([thermostat, yard, heatPump], [])).toBe(heatPump.value);
  });

  it('goes by what a device or value says of itself, in both languages', () => {
    for (const name of ['Buitentemperatuur', 'Buitenvoeler', 'Outdoor sensor'])
      expect(pick([thermostat, value(name, 'Hall')], [])).toBe(value(name, 'Hall').value);
    // A weather station's display stands in the living room; one in no room at all is taken at its word.
    expect(pick([value('Weather station', 'Living room')], [])).toBeUndefined();
    expect(pick([value('Weerstation', null)], [])).toBe('weerstation.temperature');
  });

  it('doesn’t count a barn or a technical room marked outside, unless the sensor says outside', () => {
    for (const name of ['Barn', 'Technical room', 'Schuur', 'Techniek', 'Tuinhuis', 'Fietsenschuur']) {
      const room = name.toLowerCase().replaceAll(' ', '-');
      expect(pick([value('Climate sensor', name)], [room]), name).toBeUndefined();
      expect(pick([value('Buitensensor', name)], [room]), name).toBe('buitensensor.temperature');
    }
    expect(pick([barn, station], ['barn', 'garden'])).toBe(station.value);
  });

  it('skips a sensor named after a heated building in the garden, and takes a place beside the house', () => {
    const shed = value('Garden shed', 'Garden');
    expect(pick([shed], ['garden'])).toBeUndefined();
    const back = value('Air', 'Achter het huis');
    expect(pick([shed, back], ['garden', back.room ?? ''])).toBe(back.value);
    expect(pick([value('Buitensensor garage', null)], [])).toBe('buitensensor-garage.temperature');
    for (const name of ['Weather station indoor', 'Weerstation binnen', 'Weather station office'])
      expect(pick([value(name, null)], []), name).toBeUndefined();
  });

  it('never takes a set point, the ground or a device’s own warmth for the air', () => {
    const rest = ['set-to', 'soil-temperature', 'battery-temperature'].map((word) =>
      value('Garden sensor', 'Garden', { word }),
    );
    expect(pick(rest, ['garden'])).toBeUndefined();
    expect(pick([{ ...station, writable: true }], ['garden'])).toBeUndefined();
  });

  it('goes by the rooms’ names until the home’s marks are read', () => {
    expect(pick([thermostat, value('Climate sensor', 'Tuin'), barn])).toBe('climate-sensor.temperature');
    expect(dashOutsideRooms(null)).toBeUndefined();
    const rooms = [
      { id: 'hall', outside: false },
      { id: 'garden', outside: true },
    ];
    expect(dashOutsideRooms({ floors: [{ rooms }] })).toEqual(['garden']);
  });

  it('keeps the wind, and offers no indoor temperature to pick from', () => {
    const wind = value('Weather station', 'Garden', { word: 'wind', own: 'Wind', unit: 'm/s' });
    expect(dashGreetingValues([wind, thermostat, station], ['garden'])).toEqual([station, wind]);
    expect(dashSectionOf('greeting', { values: [thermostat, wind], outside: [] })?.section).toEqual({
      kind: 'greeting',
      mode: true,
      wind: wind.value,
    });
  });
});
