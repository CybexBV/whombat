import type { HouseAlert, HouseSettingsDeviceItem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  houseAlertLines,
  houseColdWatchDefault,
  houseColdWatchRows,
  houseColdWatchStep,
  houseMyPresenceLine,
  houseMySharingStatus,
  houseNeedsLookLine,
  housePeopleInOrder,
  housePeopleWords,
  housePersonLine,
  housePersonName,
  houseRoomAlertNote,
  houseRoomLineWithAlert,
  houseSpotFromInput,
  houseSpotLine,
  houseSpotRadiusStep,
} from './people';

const FREEZER_ALERT: HouseAlert = {
  id: 'house.cold_warm:hcp_freezer',
  check: 'house.cold_warm',
  subjectId: 'hcp_freezer',
  subjectName: 'Freezer',
  tone: 'bad',
  urgent: false,
  roomId: 'hrm_bijkeuken',
  roomName: 'Bijkeuken',
  deviceId: 'hdv_freezer',
  capabilityId: 'hcp_freezer',
  sourceId: 'hsr_ha',
  since: '2026-12-03T13:20:00.000Z',
  temperature: -8,
  limitTemp: -12,
  tempUnit: 'C',
  coldKind: 'freezer',
};

describe('People', () => {
  it('says Home, Away or not sharing, and puts the viewer first', () => {
    expect(housePersonLine({ status: 'home' }, 'nl')).toBe('Thuis');
    expect(housePersonLine({ status: 'not_sharing' }, 'en')).toContain('Not sharing');
    expect(housePersonName({ name: 'Mara Okafor', shortName: 'Mara' })).toBe('Mara');
    expect(housePersonName({ name: 'Sam', shortName: null })).toBe('Sam');
    const ordered = housePeopleInOrder(
      [{ principalId: 'a' }, { principalId: 'me' }, { principalId: 'b' }],
      'me',
    );
    expect(ordered.map((p) => p.principalId)).toEqual(['me', 'a', 'b']);
  });

  it('tells the viewer their own sharing in plain words', () => {
    const home = houseMyPresenceLine(
      { sharing: true, status: 'home', since: '2026-12-03T17:02:00.000Z' },
      'en',
      { timeZone: 'Europe/Amsterdam' },
    );
    expect(home).toContain('18:02');
    expect(houseMyPresenceLine({ sharing: false, status: 'not_sharing', since: null }, 'en')).toContain(
      'Not sharing',
    );
    expect(
      houseMyPresenceLine({ sharing: true, status: 'unknown', since: null, unknownReason: 'stale' }, 'en'),
    ).toContain('12');
  });

  it('says in Your sharing where it is turned on, and why Home or Away isn’t known', () => {
    for (const locale of ['en', 'nl']) {
      const w = housePeopleWords(locale).me;
      expect(houseMySharingStatus({ sharing: false, status: 'not_sharing', since: null }, locale)).toEqual({
        status: w.notSharing,
        why: w.fromThePhone,
      });
      for (const reason of ['no_report', 'stale', 'background_denied'] as const) {
        expect(
          houseMySharingStatus(
            { sharing: true, status: 'unknown', since: null, unknownReason: reason },
            locale,
          ),
        ).toEqual({ status: w.notKnownYet, why: w.unknown[reason] });
      }
    }
    // Once the box has heard Home or Away, that is what it says, without a reason that would no longer be true.
    expect(houseMySharingStatus({ sharing: true, status: 'away', since: null }, 'en')).toEqual({
      status: 'Away',
      why: null,
    });
  });

  it('reads and steps the house’s circle', () => {
    expect(houseSpotLine({ lat: 52, lon: 5, radiusM: 150, label: 'Thuis' }, 'en')).toContain('Thuis');
    expect(houseSpotLine(null, 'en').length).toBeGreaterThan(0);
    expect(houseSpotRadiusStep(150, 1)).toBe(200);
    expect(houseSpotRadiusStep(150, -1)).toBe(100);
    expect(houseSpotRadiusStep(2000, 1)).toBe(2000);
    expect(houseSpotRadiusStep(50, -1)).toBe(50);
  });

  it('takes a typed spot with a comma or a dot, and refuses one off the map', () => {
    expect(houseSpotFromInput({ lat: '52,090123', lon: '5.12', radiusM: 150, label: ' Thuis ' })).toEqual({
      lat: 52.09012,
      lon: 5.12,
      radiusM: 150,
      label: 'Thuis',
    });
    expect(houseSpotFromInput({ lat: '95', lon: '5', radiusM: 150 })).toBeNull();
    expect(houseSpotFromInput({ lat: '', lon: '5', radiusM: 150 })).toBeNull();
    expect(houseSpotFromInput({ lat: '52', lon: '5', radiusM: 10 })?.radiusM).toBe(50);
  });
});

describe('alerts', () => {
  it('counts what needs a look and phrases each line', () => {
    expect(houseNeedsLookLine(0, 'en')).toBeNull();
    expect(houseNeedsLookLine(1, 'en')).toContain('1');
    const [line] = houseAlertLines([FREEZER_ALERT], 'en', { timeZone: 'Europe/Amsterdam' });
    expect(line?.roomId).toBe('hrm_bijkeuken');
    expect(line?.title.length).toBeGreaterThan(0);
    expect(line?.detail).toContain('14:20');
    expect(line?.capabilityId).toBe('hcp_freezer');
    expect(houseRoomAlertNote([FREEZER_ALERT], 'en')?.length).toBeGreaterThan(0);
    expect(houseRoomAlertNote([], 'en')).toBeNull();
  });

  it('puts a room’s alert where “Lights off” goes, and after the lights when some are on', () => {
    const note = 'Freezer is warm';
    const dark = { temperature: '18.9°', roomLine: 'Lights off', lightsOn: 0 };
    expect(houseRoomLineWithAlert(dark, note)).toBe('18.9° · Freezer is warm');
    expect(houseRoomLineWithAlert(dark, null)).toBe('18.9° · Lights off');
    const lit = { temperature: null, roomLine: '2 lights on', lightsOn: 2 };
    expect(houseRoomLineWithAlert(lit, note)).toBe('2 lights on · Freezer is warm');
  });

  it('lists temperature sensors for freezer and fridge, watched first, and keeps limits in range', () => {
    const devices: Pick<
      HouseSettingsDeviceItem,
      'id' | 'name' | 'roomId' | 'gone' | 'temperatureCapabilities'
    >[] = [
      {
        id: 'hdv_kelder',
        name: 'Kelder',
        roomId: null,
        gone: false,
        temperatureCapabilities: [{ capabilityId: 'hcp_kelder', name: 'Temperature', coldWatch: null }],
      },
      {
        id: 'hdv_vriezer',
        name: 'Vriezer',
        roomId: 'hrm_bijkeuken',
        gone: false,
        temperatureCapabilities: [
          {
            capabilityId: 'hcp_vriezer',
            name: 'Temperature',
            coldWatch: { kind: 'freezer', maxTemp: -12, unit: 'C' },
          },
        ],
      },
      { id: 'hdv_oud', name: 'Oud', roomId: null, gone: true, temperatureCapabilities: [] },
    ];
    expect(houseColdWatchRows(devices).map((r) => r.capabilityId)).toEqual(['hcp_vriezer', 'hcp_kelder']);
    expect(houseColdWatchDefault('fridge', 'C')).toEqual({ kind: 'fridge', maxTemp: 8, unit: 'C' });
    expect(houseColdWatchDefault('freezer', 'F').maxTemp).toBe(10);
    expect(houseColdWatchStep({ kind: 'freezer', maxTemp: -12, unit: 'C' }, 1).maxTemp).toBe(-11);
    expect(houseColdWatchStep({ kind: 'freezer', maxTemp: -40, unit: 'C' }, -1).maxTemp).toBe(-40);
  });
});
