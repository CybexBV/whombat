import { describe, expect, it } from 'vitest';
import {
  HOUSE_CLIMATE_RANGE_REASONS,
  HouseDevicesSetBody,
  HouseErrorDetails,
  HouseGroupDraft,
  HouseRoomDraft,
} from '../contracts/house.js';
import {
  EMPTY_HOUSE_PERMISSIONS,
  FULL_HOUSE_PERMISSIONS,
  HOUSE_POSITION_MAX,
  HOUSE_TECHNICAL_GROUP_NAME,
  HouseActionResult,
  type HouseCapability,
  HouseClimateLimits,
  type HouseDevice,
  HouseEverydayAction,
  type HouseSnapshot,
  HouseStatus,
  type HouseViewer,
  HouseWatchedRoomUpdate,
} from '../domain/house.js';
import { utf8ByteLength } from '../text/utf8.js';
import {
  type ClassifyCapabilityInput,
  classifyCapability,
  convertClimateLimits,
  convertTemp,
  effectiveClimateLimits,
  houseDoorWord,
  inferDeviceClass,
  isReadingThatMatters,
  matchesDoorWords,
  reportsADoor,
  resolveClimateTarget,
  withinClimateLimits,
} from './classify.js';
import { doorActionsFor } from './doors.js';
import {
  decodeHouseRoomCursor,
  houseTechnicalGroupName,
  houseTechnicalName,
  MAX_PRIMARY_CONTROLS,
  normalizeHousePermissions,
  projectDevice,
  projectDeviceDetail,
  projectOverview,
  projectRoom,
  projectWatchedRoom,
  viewerCanActCapability,
} from './project.js';

const NOW = '2026-12-03T18:00:00.000Z';

const baseSource = (externalId: string, entityId: string | null = null) => ({
  engine: 'homeassistant' as const,
  sourceId: 'hsr_ha1',
  externalId,
  deviceExternalId: 'ha_dev_1',
  entityId,
  unregistered: false,
  ambiguous: false,
});

function makeCapability(
  overrides: Partial<HouseCapability> & Pick<HouseCapability, 'id' | 'deviceId' | 'kind' | 'name'>,
): HouseCapability {
  return {
    available: true,
    readOnly: false,
    seenWith: 'see',
    actedWith: 'use',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
    },
    source: baseSource(overrides.id),
    state: {
      available: true,
      stale: false,
      lastChanged: NOW,
    },
    ...overrides,
  };
}

describe('classification rules', () => {
  it('applies door classes and door words before everyday defaults', () => {
    // Plain relay switch named Poort openen is a door until the owner says otherwise.
    expect(matchesDoorWords('switch.poort_openen')).toBe(true);
    const poort = classifyCapability({
      kind: 'switch',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: 'outlet',
      entityId: 'switch.poort_openen',
      name: 'Poort openen',
      roomName: 'Oprit',
    });
    expect(poort).toMatchObject({
      seenWith: 'doors',
      actedWith: 'doors',
      doorKind: 'pulse',
      needsClass: false,
    });

    // A switch inside a room called Garage also starts as a door.
    const garageRelay = classifyCapability({
      kind: 'switch',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: null,
      entityId: 'switch.relay_1',
      name: 'Relay 1',
      roomName: 'Garage',
    });
    expect(garageRelay).toMatchObject({ seenWith: 'doors', actedWith: 'doors', doorKind: 'pulse' });

    // A light in the Garage is still an everyday light, not a door.
    const garageLight = classifyCapability({
      kind: 'light',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityId: 'light.garage_plafond',
      name: 'Plafond',
      roomName: 'Garage',
    });
    expect(garageLight).toMatchObject({ seenWith: 'see', actedWith: 'use', doorKind: null });

    // Once the owner explicitly overrides a door-word switch to everyday, their choice holds.
    const overridden = classifyCapability({
      kind: 'switch',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: true,
      entityId: 'switch.garage_lamp_stekker',
      name: 'Garage werkbank',
      roomName: 'Garage',
    });
    expect(overridden).toMatchObject({ seenWith: 'see', actedWith: 'use', doorKind: null });
  });

  it('never makes a setting a door, and keeps a relay named for a door a door', () => {
    const haSwitch = (over: Partial<Parameters<typeof classifyCapability>[0]>) =>
      classifyCapability({
        kind: 'switch',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        haDomain: 'switch',
        ...over,
      });
    // A camera named after the garage and the side door: its settings are the owner's, not door controls.
    for (const [entityId, name] of [
      ['switch.example_garage_cam_privacy_mode', 'Privacy mode'],
      ['switch.example_side_door_cam_status_light', 'Status light'],
      ['switch.example_cam_car_alarm_detection', 'Car alarm detection'],
    ] as const) {
      expect(haSwitch({ entityId, name, entityCategory: 'config' }), entityId).toMatchObject({
        seenWith: 'owner',
        actedWith: 'owner',
        doorKind: null,
        needsClass: false,
      });
    }
    // Even when the owner marks the camera a door, its settings stay settings.
    expect(
      haSwitch({
        entityId: 'switch.example_garage_cam_privacy_mode',
        name: 'Privacy mode',
        entityCategory: 'diagnostic',
        deviceClass: 'door',
        ownerSetClass: true,
      }),
    ).toMatchObject({ actedWith: 'owner', doorKind: null });
    // The safe side: a relay on a device named for a gate, or a switch named for a door, is a door control.
    expect(haSwitch({ entityId: 'switch.example_gate_relay_0', name: 'Relay 0' })).toMatchObject({
      actedWith: 'doors',
      doorKind: 'pulse',
    });
    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        name: 'Relay 0',
        deviceName: 'Gate',
      }),
    ).toMatchObject({ actedWith: 'doors', doorKind: 'pulse' });
    expect(haSwitch({ entityId: 'switch.example_garage_door', name: 'Garage door' })).toMatchObject({
      doorKind: 'pulse',
    });
    // An alarm or siren in a switch's or sensor's name doesn't make it a door or an alarm panel.
    expect(haSwitch({ entityId: 'switch.example_car_alarm', name: 'Car alarm' })).toMatchObject({
      doorKind: null,
      actedWith: 'owner',
    });
    expect(haSwitch({ entityId: 'switch.example_siren', name: 'Siren' }).doorKind).toBeNull();
    const alarmSensor = (entityDeviceClass: string) =>
      classifyCapability({
        kind: 'binary',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        haDomain: 'binary_sensor',
        entityDeviceClass,
        entityId: 'binary_sensor.example_alarm',
        name: 'Alarm',
      });
    expect(alarmSensor('problem')).toMatchObject({ seenWith: 'see', isContact: false, doorKind: null });
    expect(alarmSensor('opening')).toMatchObject({ seenWith: 'see', isContact: false });
    expect(matchesDoorWords('alarm_uitschakelen')).toBe(false);
    expect(matchesDoorWords('Deurbel')).toBe(false);
    expect(matchesDoorWords('Achterdeur')).toBe(true);
    expect(matchesDoorWords('Garagebeheer')).toBe(false);
  });

  it('classifies everyday covers, door covers, outlets, unclassified switches, settings, and HA scenes', () => {
    expect(
      classifyCapability({
        kind: 'cover',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: 'blind',
        name: 'Keuken rolgordijn',
      }),
    ).toMatchObject({ seenWith: 'see', actedWith: 'use', doorKind: null, needsClass: false });

    expect(
      classifyCapability({
        kind: 'cover',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: 'garage',
        name: 'Sectionaal',
      }),
    ).toMatchObject({ seenWith: 'doors', actedWith: 'doors', doorKind: 'cover', needsClass: false });

    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: 'outlet',
        name: 'Koffiezetapparaat',
      }),
    ).toMatchObject({ seenWith: 'see', actedWith: 'use', needsClass: false });

    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'owner',
        ownerSetClass: false,
        entityDeviceClass: null,
        name: 'Vijverpomp',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner', needsClass: true });

    expect(
      classifyCapability({
        kind: 'scene',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'owner',
        ownerSetClass: false,
        haDomain: 'script',
        name: 'Alles uit',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner', needsClass: false });

    expect(
      classifyCapability({
        kind: 'valve',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'owner',
        ownerSetClass: false,
        name: 'Tuinkraan',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner' });

    // Victron in Technical is visible to `technical`, never acted on through House.
    expect(
      classifyCapability({
        kind: 'energy',
        engine: 'victron',
        placement: 'technical',
        deviceClass: 'owner',
        ownerSetClass: false,
        name: 'Grid',
      }),
    ).toMatchObject({ seenWith: 'technical', actedWith: 'none', readOnly: true });

    // Climate target is `use`, mode is `owner`.
    expect(
      classifyCapability({
        kind: 'climate',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        name: 'Woonkamer thermostaat',
      }),
    ).toMatchObject({ seenWith: 'see', actedWith: 'use', modeActedWith: 'owner' });

    // Clock and doorbell are not door words.
    expect(matchesDoorWords('switch.clock_radio', 'switch.doorbell_chime')).toBe(false);
  });

  it('treats capabilities with explicit doorKind or door/gate/garage deviceClass as doors regardless of name or kind', () => {
    // A native button with doorKind 'pulse' named "Relay 1" (no door words) is a door.
    const relayButton = classifyCapability({
      kind: 'button',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      doorKind: 'pulse',
      name: 'Relay 1',
      roomName: 'Hallway',
    });
    expect(relayButton).toMatchObject({
      seenWith: 'doors',
      actedWith: 'doors',
      doorKind: 'pulse',
      needsClass: false,
      readOnly: false,
    });
    expect(inferDeviceClass([relayButton])).toBe('door');

    // A native switch named "Relay 1" on a device named "Front gate" (no entityId, no doorKind) classifies as a door.
    const gateRelay = classifyCapability({
      kind: 'switch',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Relay 1',
      entityId: null,
      deviceName: 'Front gate',
      roomName: 'Utility',
    });
    expect(gateRelay).toMatchObject({
      seenWith: 'doors',
      actedWith: 'doors',
      doorKind: 'pulse',
      needsClass: false,
      readOnly: false,
    });
    expect(inferDeviceClass([gateRelay])).toBe('door');

    // Without door words on the device, capability, or room, a generic native switch still waits for classification.
    const deskRelay = classifyCapability({
      kind: 'switch',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Relay 1',
      entityId: null,
      deviceName: 'Desk',
      roomName: 'Study',
    });
    expect(deskRelay).toMatchObject({
      seenWith: 'owner',
      actedWith: 'owner',
      doorKind: null,
      needsClass: true,
    });

    // Named only by their device: a garage door's motor, a door contact and a lock on native devices.
    const garageMotor = classifyCapability({
      kind: 'cover',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Motor',
      entityId: null,
      deviceName: 'Garage door',
      roomName: 'Utility',
    });
    expect(garageMotor).toMatchObject({ seenWith: 'doors', actedWith: 'doors', doorKind: 'cover' });
    const contact = classifyCapability({
      kind: 'binary',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: 'opening',
      name: 'Contact',
      entityId: null,
      deviceName: 'Back door',
      roomName: 'Utility',
    });
    expect(contact.seenWith).toBe('doors');
    const sameContactElsewhere = classifyCapability({
      kind: 'binary',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: 'opening',
      name: 'Contact',
      entityId: null,
      deviceName: 'Kitchen cupboard',
      roomName: 'Kitchen',
    });
    expect(sameContactElsewhere.seenWith).not.toBe('doors');
    const lock = classifyCapability({
      kind: 'lock',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Bolt',
      entityId: null,
      deviceName: 'Front door',
      roomName: 'Hall',
    });
    expect(lock).toMatchObject({ seenWith: 'doors', actedWith: 'doors', doorKind: 'lock' });

    // A switch or button with deviceClass door, gate, or garage is also a door without door words.
    for (const kind of ['switch', 'button'] as const) {
      for (const entityDeviceClass of ['door', 'gate', 'garage'] as const) {
        expect(
          classifyCapability({
            kind,
            engine: 'native',
            placement: 'room',
            deviceClass: 'everyday',
            ownerSetClass: false,
            entityDeviceClass,
            name: 'Relay 1',
            roomName: 'Utility',
          }),
        ).toMatchObject({
          seenWith: 'doors',
          actedWith: 'doors',
          doorKind: 'pulse',
          needsClass: false,
        });
      }
    }

    // Explicit lock / cover / alarm doorKind preserves the declared kind and honours needsCode.
    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        doorKind: 'lock',
        needsCode: true,
        name: 'Output 2',
      }),
    ).toMatchObject({
      seenWith: 'doors',
      actedWith: 'none',
      doorKind: 'lock',
      readOnly: true,
      needsClass: false,
    });

    expect(
      classifyCapability({
        kind: 'cover',
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        doorKind: 'cover',
        name: 'Motor 1',
      }),
    ).toMatchObject({
      seenWith: 'doors',
      actedWith: 'doors',
      doorKind: 'cover',
      needsClass: false,
    });

    expect(
      classifyCapability({
        kind: 'button',
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        doorKind: 'alarm',
        name: 'Panel',
      }),
    ).toMatchObject({
      seenWith: 'doors',
      actedWith: 'doors',
      doorKind: 'alarm',
      needsClass: false,
    });
  });

  it('matches multilingual compound door and gate words while keeping false friends non-doors', () => {
    const shouldMatch = [
      // English
      'Frontdoor opener',
      'Backdoor',
      'Drivewaygate',
      'Garage doors',
      'Dooropener',
      'Doorlock',
      'Gateopener',
      'Doorstrike',
      'Doorrelease',
      'Barrier',
      'Parking barrier',
      // German -tor gates, Tor compounds, Pforte, Schranke, Schloss, Verriegelung, Tür/Tuer (incl. NFD)
      'Hoftor',
      'Einfahrtstor',
      'Einfahrttor',
      'Zufahrtstor',
      'Garagentor',
      'Gartentor',
      'Rolltor',
      'Sektionaltor',
      'Schiebetor',
      'Flügeltor',
      'Drehtor',
      'Falttor',
      'Kipptor',
      'Haustor',
      'Hallentor',
      'Schwingtor',
      'Eingangstor',
      'Grundstückstor',
      'Zauntor',
      'Scheunentor',
      'Stalltor',
      'Industrietor',
      'Schnelllauftor',
      'Doppeltor',
      'Pforte',
      'Gartenpforte',
      'Tor',
      'Toröffner',
      'Torantrieb',
      'Torsteuerung',
      'Torkontakt',
      'Torstatus',
      'Torposition',
      'Hoftorsteuerung',
      'Schranke',
      'Parkplatzschranke',
      'Schloss',
      'Motorschloss',
      'Verriegelung',
      'Türverriegelung',
      'Haustür',
      'Haustuer',
      'Tu\u0308r',
      'Haustu\u0308r',
      'Türöffner',
      'Türkontakt',
      // Dutch -hek, poort, deur, slagboom
      'Tuinhek',
      'Toegangshek',
      'Oprithek',
      'Garagepoort',
      'Voordeur',
      'Slagboom',
      'Inritslagboom',
      // French porte, portail, portillon, serrure, verrou, barrière
      'Porte de garage',
      'Portail',
      'Portillon',
      'Serrure entrée',
      'Verrou',
      'Déverrouiller',
      'Barrière',
      'Barrière levante',
    ];
    for (const label of shouldMatch) {
      expect(matchesDoorWords(label), `expected door match for "${label}"`).toBe(true);
    }

    const falseFriends = [
      'Motor',
      'Rollmotor',
      'Rotor',
      'Aktor',
      'Schaltaktor Kanal A Licht',
      'Faktor',
      'Reaktor',
      'Traktor',
      'Ventilator',
      'Radiator',
      'Monitor',
      'Detector',
      'Smoke detector',
      'Türkis',
      'Tuerkis',
      'natürlich',
      'Türme',
      'Türklingel',
      'Ouvertüre',
      'Statuer',
      'Schrank',
      'Kleiderschrank',
      'Store',
      'Stores',
      'Storen',
      'Bibliotheek',
      'Bibliothek',
      'Apotheke',
      'Apotheek',
      'Mediathek',
      'Theke',
      'Outdoor light',
      'Indoor lamp',
      'Doorbell',
      'Irrigate garden',
      'Reporter',
      'Clock radio',
      'Gateway',
      'Torbeleuchtung',
    ];
    for (const label of falseFriends) {
      expect(matchesDoorWords(label), `expected non-door for "${label}"`).toBe(false);
    }
  });

  it('selects readings that matter vs More detail', () => {
    expect(isReadingThatMatters({ kind: 'sensor', deviceClass: 'temperature' })).toBe(true);
    expect(
      isReadingThatMatters({ kind: 'sensor', deviceClass: 'temperature', entityCategory: 'diagnostic' }),
    ).toBe(false);
    expect(isReadingThatMatters({ kind: 'sensor', deviceClass: 'temperature', hiddenBy: 'user' })).toBe(
      false,
    );
    expect(isReadingThatMatters({ kind: 'sensor', deviceClass: null })).toBe(false);
  });
});

describe('reportsADoor', () => {
  it('knows a door by what it is: a lock, the alarm, a door, gate or garage cover, or a door its integration reports', () => {
    expect(reportsADoor({ kind: 'lock' })).toBe(true);
    expect(reportsADoor({ kind: 'alarm' })).toBe(true);
    expect(reportsADoor({ kind: 'cover', entityDeviceClass: 'garage' })).toBe(true);
    expect(reportsADoor({ kind: 'cover', entityDeviceClass: 'Gate' })).toBe(true);
    expect(reportsADoor({ kind: 'switch', doorKind: 'pulse' })).toBe(true);
  });

  it('leaves a door found by its name, a blind and a plain switch to the owner', () => {
    expect(reportsADoor({ kind: 'switch', entityDeviceClass: null })).toBe(false);
    expect(reportsADoor({ kind: 'cover', entityDeviceClass: 'blind' })).toBe(false);
    expect(reportsADoor({ kind: 'sensor', entityDeviceClass: 'garage' })).toBe(false);
  });
});

describe('the kind of door a name says', () => {
  it('tells a garage, a gate and a lock from a door, in the languages the door words know', () => {
    expect(houseDoorWord('Garage knop')).toBe('garage');
    expect(houseDoorWord('Poort relais')).toBe('gate');
    expect(houseDoorWord('Tuinhek')).toBe('gate');
    expect(houseDoorWord('Driveway gate')).toBe('gate');
    expect(houseDoorWord('Voordeur slot')).toBe('lock');
    expect(houseDoorWord('Front door lock')).toBe('lock');
    expect(houseDoorWord('Achterdeur')).toBe('door');
    expect(houseDoorWord('Gateway relay')).toBe('door');
  });
});

describe('door actions per kind', () => {
  it('gives lock, cover, pulse and code-protected doors their exact actions', () => {
    expect(doorActionsFor({ doorKind: 'lock' })).toEqual([
      { kind: 'lock', asksFirst: false },
      { kind: 'unlock', asksFirst: true },
    ]);
    expect(doorActionsFor({ doorKind: 'lock', needsCode: true })).toEqual([]);
    expect(doorActionsFor({ doorKind: 'cover', supportsStop: true })).toEqual([
      { kind: 'open', asksFirst: true },
      { kind: 'close', asksFirst: false },
      { kind: 'stop', asksFirst: false },
    ]);
    expect(doorActionsFor({ doorKind: 'cover', supportsStop: false })).toEqual([
      { kind: 'open', asksFirst: true },
      { kind: 'close', asksFirst: false },
    ]);
    expect(doorActionsFor({ doorKind: 'pulse' })).toEqual([{ kind: 'open', asksFirst: true }]);
    expect(doorActionsFor({ doorKind: 'alarm', needsCode: true })).toEqual([]);
    expect(doorActionsFor({ doorKind: 'alarm', needsCode: false })).toEqual([
      { kind: 'arm_home', asksFirst: false },
      { kind: 'arm_away', asksFirst: false },
      { kind: 'disarm', asksFirst: true },
    ]);
  });
});

describe('projection and viewer permissions', () => {
  const outletCap = makeCapability({
    id: 'hcp_outlet',
    deviceId: 'hdv_mixed',
    kind: 'switch',
    name: 'Hal stopcontact',
    seenWith: 'see',
    actedWith: 'use',
    meta: { deviceClass: 'outlet', unit: null, min: null, max: null, step: null },
    state: { available: true, stale: false, lastChanged: NOW, on: true },
  });

  const doorContactCap = makeCapability({
    id: 'hcp_contact',
    deviceId: 'hdv_mixed',
    kind: 'binary',
    name: 'Voordeur contact',
    readOnly: true,
    seenWith: 'doors',
    actedWith: 'none',
    meta: { deviceClass: 'door', unit: null, min: null, max: null, step: null, isContact: true },
    state: { available: true, stale: false, lastChanged: NOW, contactOpen: true, on: true },
  });

  const mixedDevice: HouseDevice = {
    id: 'hdv_mixed',
    placement: 'room',
    roomId: 'hrm_hal',
    name: 'Hal sensor & stekker',
    deviceClass: 'everyday',
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: baseSource('ent_mixed'),
    capabilities: [outletCap, doorContactCap],
  };

  const pulseGateCap = makeCapability({
    id: 'hcp_poort',
    deviceId: 'hdv_poort',
    kind: 'switch',
    name: 'Poort',
    seenWith: 'doors',
    actedWith: 'doors',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
      doorKind: 'pulse',
      pairedContactId: 'hcp_contact',
    },
    // Switch itself reports on=false, which must be ignored in favour of paired contact!
    state: { available: true, stale: false, lastChanged: NOW, on: false },
  });

  const climateCap = makeCapability({
    id: 'hcp_climate',
    deviceId: 'hdv_climate',
    kind: 'climate',
    name: 'Woonkamer thermostaat',
    seenWith: 'see',
    actedWith: 'use',
    modeActedWith: 'owner',
    meta: {
      deviceClass: null,
      unit: '°C',
      min: 10,
      max: 28,
      step: 0.5,
      hvacModes: ['heat', 'off'],
    },
    state: {
      available: true,
      stale: false,
      lastChanged: NOW,
      temperature: 20.4,
      targetTemp: 21,
      hvacMode: 'heat',
    },
  });

  const lightCap = makeCapability({
    id: 'hcp_light',
    deviceId: 'hdv_light',
    kind: 'light',
    name: 'Eettafel',
    seenWith: 'see',
    actedWith: 'use',
    state: { available: true, stale: false, lastChanged: NOW, on: true, brightness: 80 },
  });

  const ownerOnlyLight: HouseDevice = {
    id: 'hdv_owner_light',
    placement: 'room',
    roomId: 'hrm_keuken',
    name: 'Technische lamp',
    deviceClass: 'owner',
    ownerSetClass: true,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: baseSource('ent_owner_light'),
    capabilities: [
      makeCapability({
        id: 'hcp_owner_light',
        deviceId: 'hdv_owner_light',
        kind: 'light',
        name: 'Technische lamp',
        seenWith: 'owner',
        actedWith: 'owner',
        state: { available: true, stale: false, lastChanged: NOW, on: true },
      }),
    ],
  };

  const techDevice: HouseDevice = {
    id: 'hdv_heatpump',
    placement: 'technical',
    roomId: null,
    name: 'Warmtepomp',
    deviceClass: 'owner',
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: baseSource('ent_hp'),
    capabilities: [
      makeCapability({
        id: 'hcp_hp_flow',
        deviceId: 'hdv_heatpump',
        kind: 'sensor',
        name: 'Aanvoer',
        readOnly: true,
        seenWith: 'technical',
        actedWith: 'none',
        meta: { deviceClass: 'temperature', unit: '°C', min: null, max: null, step: null, matter: true },
        state: { available: true, stale: false, lastChanged: NOW, value: 34.2, unit: '°C' },
      }),
    ],
  };

  const snapshot: HouseSnapshot = {
    houseId: 'hse_1',
    name: 'Thuis',
    revision: 3,
    climateLimits: { minTemp: 17, maxTemp: 23, unit: 'C' },
    insideSensorIds: ['hcp_climate'],
    groups: [
      { id: 'hgp_down', name: 'Beneden', kind: 'rooms', position: 0, externalFloorId: 'fl_0' },
      { id: 'hgp_tech', name: 'Technical', kind: 'technical', position: 1, externalFloorId: null },
      { id: 'hgp_unplaced', name: 'Unplaced', kind: 'unplaced', position: 2, externalFloorId: null },
    ],
    rooms: [
      { id: 'hrm_hal', groupId: 'hgp_down', name: 'Hal', icon: null, position: 0, externalAreaId: 'ar_hal' },
      {
        id: 'hrm_keuken',
        groupId: 'hgp_down',
        name: 'Keuken',
        icon: null,
        position: 1,
        externalAreaId: 'ar_keuken',
      },
      {
        id: 'hrm_woonkamer',
        groupId: 'hgp_down',
        name: 'Woonkamer',
        icon: null,
        position: 2,
        externalAreaId: 'ar_woon',
      },
    ],
    devices: [
      mixedDevice,
      {
        id: 'hdv_poort',
        placement: 'room',
        roomId: 'hrm_hal',
        name: 'Poort',
        deviceClass: 'door',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource('ent_poort'),
        capabilities: [pulseGateCap],
      },
      {
        id: 'hdv_climate',
        placement: 'room',
        roomId: 'hrm_woonkamer',
        name: 'Woonkamer thermostaat',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource('ent_climate'),
        capabilities: [climateCap],
      },
      {
        id: 'hdv_light',
        placement: 'room',
        roomId: 'hrm_keuken',
        name: 'Eettafel',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource('ent_light'),
        capabilities: [lightCap],
      },
      ownerOnlyLight,
      techDevice,
    ],
    scenes: [],
    outsideWeather: { temp: 11, unit: 'C', condition: 'Cloudy', source: 'whombat' },
    gridPower: { watts: 420, direction: 'import', stale: false },
    needsLookCount: 1,
    sourcesNotAnswering: [],
  };

  it('projects a mixed device per capability (outlet visible to `see`, door contact only to `doors`)', () => {
    const mara: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const anna: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true },
    };
    const noor: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
    };

    const forMara = projectDevice(mixedDevice, mara, { houseLimits: null });
    expect(forMara?.device.capabilities.map((c) => c.id)).toEqual(['hcp_outlet']);
    expect(forMara?.device.capabilities[0]?.canAct).toBe(true);

    const forNoor = projectDevice(mixedDevice, noor, { houseLimits: null });
    expect(forNoor?.device.capabilities.map((c) => c.id)).toEqual(['hcp_outlet']);
    expect(forNoor?.device.capabilities[0]?.canAct).toBe(false);

    const forAnna = projectDevice(mixedDevice, anna, { houseLimits: null });
    expect(forAnna?.device.capabilities.map((c) => c.id)).toEqual(['hcp_outlet', 'hcp_contact']);
  });

  it('computes counts, tiles and sections strictly after projection', () => {
    const owner: HouseViewer = { role: 'owner' };
    const mara: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const noSee: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: false, doors: true },
    };

    expect(normalizeHousePermissions(noSee.permissions)).toEqual(EMPTY_HOUSE_PERMISSIONS);
    expect(projectOverview(snapshot, noSee)).toBeNull();

    const forYouRefs = [
      { kind: 'room' as const, roomId: 'hrm_keuken' },
      { kind: 'door' as const, deviceId: 'hdv_poort', capabilityId: 'hcp_poort' },
      { kind: 'technical' as const },
    ];

    const ownerView = projectOverview(snapshot, owner, forYouRefs);
    expect(ownerView?.summary.lightsOn).toBe(2);
    expect(ownerView?.summary.lightsTotal).toBe(2);
    expect(ownerView?.summary.gridPower).toEqual({ watts: 420, direction: 'import', stale: false });
    expect(ownerView?.summary.needsLookCount).toBe(1);
    expect(ownerView?.doors).toHaveLength(1);
    // Pulse gate state comes from its paired door contact (open=true), not switch on=false.
    expect(ownerView?.doors?.[0]?.open).toBe(true);
    expect(ownerView?.doors?.[0]?.actions).toEqual([{ kind: 'open', asksFirst: true }]);
    expect(ownerView?.technical).toHaveLength(1);
    // The group keeps Whombat's name, so the house's one Technical device names the tile.
    expect(ownerView?.technicalGroupName).toBeNull();
    expect(houseTechnicalName(ownerView?.technicalGroupName, ownerView?.technical ?? [])?.name).toBe(
      'Warmtepomp',
    );
    expect(ownerView?.forYou.map((t) => t.kind)).toEqual(['room', 'door', 'technical']);

    const maraView = projectOverview(snapshot, mara, forYouRefs);
    // Owner-only light is excluded BEFORE counting Keuken lights!
    expect(maraView?.summary.lightsOn).toBe(1);
    expect(maraView?.summary.lightsTotal).toBe(1);
    expect(maraView?.summary.gridPower).toBeNull();
    expect(maraView?.summary.needsLookCount).toBeNull();
    expect(maraView?.doors).toBeNull();
    expect(maraView?.technical).toBeNull();
    expect(maraView?.technicalGroupName).toBeNull();
    // Door and technical tiles are dropped for Mara.
    expect(maraView?.forYou.map((t) => t.kind)).toEqual(['room']);
    expect(projectDeviceDetail(snapshot, 'hdv_heatpump', mara)).toBeNull();
    expect(projectRoom(snapshot, 'hrm_keuken', mara)?.devices.map((d) => d.id)).toEqual(['hdv_light']);
  });

  it('names the Technical part as the house does, and gives no name when there is no single one', () => {
    const heatPump = { name: 'Warmtepomp' };
    const solar = { name: 'Solar', nameKey: 'solar' as const };
    const setup = { kind: 'technical' as const, name: HOUSE_TECHNICAL_GROUP_NAME };
    const rooms = { kind: 'rooms' as const, name: 'Ruimtes' };
    const renamed = { kind: 'technical' as const, name: 'Verwarming' };
    // Only a name the house gave its Technical group counts as the group's own.
    expect(houseTechnicalGroupName([rooms, renamed])).toBe('Verwarming');
    expect(houseTechnicalGroupName([rooms, setup])).toBeNull();
    // The group's own name wins over its devices.
    expect(houseTechnicalName('Verwarming', [heatPump, solar])).toEqual({ name: 'Verwarming' });
    // Else its one device, keeping a Whombat-given name worded per language.
    expect(houseTechnicalName(null, [solar])).toEqual(solar);
    expect(houseTechnicalName(null, [heatPump])).toEqual(heatPump);
    // Several devices and no name of the group's own, or none at all: no single name.
    expect(houseTechnicalName(null, [heatPump, solar])).toBeNull();
    expect(houseTechnicalName(null, [])).toBeNull();
  });

  it('enforces climate limits for `use` and keeps climate mode owner-only', () => {
    const owner: HouseViewer = { role: 'owner' };
    const mara: HouseViewer = {
      role: 'member',
      permissions: { ...FULL_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const limits = effectiveClimateLimits(null, { minTemp: 17, maxTemp: 23, unit: 'C' }, 10, 28);
    expect(limits).toEqual({ minTemp: 17, maxTemp: 23, unit: 'C' });
    expect(withinClimateLimits(21, limits)).toBe(true);
    expect(withinClimateLimits(25, limits)).toBe(false);

    expect(
      viewerCanActCapability(mara, climateCap, { kind: 'set_temperature', temperature: 21 }, limits),
    ).toBe(true);
    expect(
      viewerCanActCapability(mara, climateCap, { kind: 'set_temperature', temperature: 25 }, limits),
    ).toBe(false);
    expect(viewerCanActCapability(mara, climateCap, { kind: 'set_climate_mode', mode: 'off' }, limits)).toBe(
      false,
    );
    expect(viewerCanActCapability(owner, climateCap, { kind: 'set_climate_mode', mode: 'off' }, limits)).toBe(
      true,
    );
    expect(
      viewerCanActCapability(owner, climateCap, { kind: 'set_temperature', temperature: 25 }, limits),
    ).toBe(true);
  });
});

describe('classification + projection together on mixed devices (fixes 1–10, 29–30)', () => {
  function classifiedCap(
    input: ClassifyCapabilityInput & {
      id: string;
      deviceId: string;
      name: string;
      sourceId?: string;
      sourceTempUnit?: 'C' | 'F';
      meta?: Partial<HouseCapability['meta']>;
      state?: Partial<HouseCapability['state']>;
    },
  ): HouseCapability {
    const cls = classifyCapability(input);
    return {
      id: input.id,
      deviceId: input.deviceId,
      kind: input.kind,
      name: input.name,
      available: true,
      readOnly: cls.readOnly,
      seenWith: cls.seenWith,
      ...(cls.alsoSeenWith ? { alsoSeenWith: cls.alsoSeenWith } : {}),
      actedWith: cls.actedWith,
      ...(cls.modeActedWith ? { modeActedWith: cls.modeActedWith } : {}),
      meta: {
        deviceClass: input.entityDeviceClass ?? null,
        unit: null,
        min: null,
        max: null,
        step: null,
        haDomain: input.haDomain ?? null,
        doorKind: cls.doorKind,
        isContact: cls.isContact,
        needsClass: cls.needsClass,
        needsCode: input.needsCode,
        matter: true,
        ...input.meta,
      },
      source: {
        ...baseSource(input.id, input.entityId ?? null),
        engine: input.engine,
        sourceId: input.sourceId ?? 'hsr_ha1',
        ...(input.sourceTempUnit ? { temperatureUnit: input.sourceTempUnit } : {}),
      },
      state: {
        available: true,
        stale: false,
        lastChanged: NOW,
        ...input.state,
      },
    };
  }

  it('enforces Technical intersection, owner device classes on all capabilities including readings, and room-name door contacts', () => {
    const owner: HouseViewer = { role: 'owner' };
    const techOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, technical: true },
    };
    const doorsOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true },
    };
    const techAndDoors: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true, technical: true },
    };
    const fullMember: HouseViewer = { role: 'member', permissions: { ...FULL_HOUSE_PERMISSIONS } };
    const seeOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
    };

    // 1. Mixed Technical device: sensor (technical), lock (technical+doors, owner act), camera (technical+cameras),
    //    valve (owner), pulse switch (technical+doors, owner act).
    const techDev: HouseDevice = {
      id: 'hdv_tech_mixed',
      placement: 'technical',
      roomId: null,
      name: 'Technical panel',
      deviceClass: 'owner',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_tech'),
      capabilities: [
        classifiedCap({
          id: 'hcp_t_temp',
          deviceId: 'hdv_tech_mixed',
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'temperature',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Flow temp',
          meta: { unit: '°C' },
          state: { value: 34, unit: '°C' },
        }),
        classifiedCap({
          id: 'hcp_t_lock',
          deviceId: 'hdv_tech_mixed',
          kind: 'lock',
          haDomain: 'lock',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Cabinet lock',
          state: { lockState: 'locked' },
        }),
        classifiedCap({
          id: 'hcp_t_cam',
          deviceId: 'hdv_tech_mixed',
          kind: 'camera',
          haDomain: 'camera',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Plant room cam',
        }),
        classifiedCap({
          id: 'hcp_t_valve',
          deviceId: 'hdv_tech_mixed',
          kind: 'valve',
          haDomain: 'valve',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Main shutoff',
          state: { on: true },
        }),
        classifiedCap({
          id: 'hcp_t_gate',
          deviceId: 'hdv_tech_mixed',
          kind: 'switch',
          haDomain: 'switch',
          entityId: 'switch.poort_relais',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Poort relais',
        }),
      ],
    };

    // 2. Room device explicitly marked "only me" (owner): even its temperature reading is owner-only.
    const ownerMarked: HouseDevice = {
      id: 'hdv_private',
      placement: 'room',
      roomId: 'hrm_garage',
      name: 'Private safe sensor',
      deviceClass: 'owner',
      ownerSetClass: true,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_priv'),
      capabilities: [
        classifiedCap({
          id: 'hcp_priv_temp',
          deviceId: 'hdv_private',
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'temperature',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'owner',
          ownerSetClass: true,
          name: 'Safe temp',
          meta: { unit: '°C' },
          state: { value: 19, unit: '°C' },
        }),
        classifiedCap({
          id: 'hcp_priv_light',
          deviceId: 'hdv_private',
          kind: 'light',
          haDomain: 'light',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'owner',
          ownerSetClass: true,
          name: 'Safe light',
          state: { on: true },
        }),
      ],
    };

    // 3. Room device explicitly marked "door": every capability including readings requires `doors`.
    const doorMarked: HouseDevice = {
      id: 'hdv_door_marked',
      placement: 'room',
      roomId: 'hrm_hal',
      name: 'Side entrance',
      deviceClass: 'door',
      ownerSetClass: true,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_door_marked'),
      capabilities: [
        classifiedCap({
          id: 'hcp_dm_switch',
          deviceId: 'hdv_door_marked',
          kind: 'switch',
          haDomain: 'switch',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'door',
          ownerSetClass: true,
          name: 'Side relay',
        }),
        classifiedCap({
          id: 'hcp_dm_temp',
          deviceId: 'hdv_door_marked',
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'temperature',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'door',
          ownerSetClass: true,
          name: 'Side temp',
          meta: { unit: '°C' },
          state: { value: 16, unit: '°C' },
        }),
      ],
    };

    // 4. `opening` binary sensor in a room named Garage -> door contact (requires `doors`).
    const openingInGarage: HouseDevice = {
      id: 'hdv_garage_opening',
      placement: 'room',
      roomId: 'hrm_garage',
      name: 'Side sensor',
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_open'),
      capabilities: [
        classifiedCap({
          id: 'hcp_garage_open',
          deviceId: 'hdv_garage_opening',
          kind: 'binary',
          haDomain: 'binary_sensor',
          entityDeviceClass: 'opening',
          entityId: 'binary_sensor.contact_1',
          roomName: 'Garage',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Contact 1',
          state: { contactOpen: false, on: false },
        }),
      ],
    };

    const snap: HouseSnapshot = {
      houseId: 'hse_mix',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: { minTemp: 17, maxTemp: 23, unit: 'C' },
      insideSensorIds: [],
      groups: [
        { id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null },
        { id: 'hgp_t', name: 'Technical', kind: 'technical', position: 1, externalFloorId: null },
      ],
      rooms: [
        { id: 'hrm_hal', groupId: 'hgp_1', name: 'Hal', icon: null, position: 0, externalAreaId: null },
        { id: 'hrm_garage', groupId: 'hgp_1', name: 'Garage', icon: null, position: 1, externalAreaId: null },
      ],
      devices: [techDev, ownerMarked, doorMarked, openingInGarage],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [
        {
          sourceId: 'hsr_ha1',
          engine: 'homeassistant',
          connectionId: 'con_ha_secret',
          name: 'Home Assistant',
          since: NOW,
        },
        {
          sourceId: 'hsr_victron_only',
          engine: 'victron',
          connectionId: 'con_vic_secret',
          name: 'Victron GX',
          since: NOW,
        },
      ],
    };

    // Technical-only member cannot see an inferred door device in Technical without `doors` (even its flow temp).
    const techForTechOnly = projectDevice(techDev, techOnly, { houseLimits: null });
    expect(techForTechOnly).toBeNull();

    // Doors-only member cannot see techDev at all (not found: no name, no class).
    expect(projectDeviceDetail(snap, 'hdv_tech_mixed', doorsOnly)).toBeNull();
    expect(projectOverview(snap, doorsOnly)?.doors?.some((d) => d.deviceId === 'hdv_tech_mixed')).toBe(false);

    // Member with both technical + doors sees temp, lock, pulse gate — but acting stays owner-only!
    const techForTechDoors = projectDevice(techDev, techAndDoors, { houseLimits: null });
    expect(techForTechDoors?.allCapabilities.map((c) => c.id)).toEqual([
      'hcp_t_temp',
      'hcp_t_lock',
      'hcp_t_gate',
    ]);
    expect(techForTechDoors?.allCapabilities.every((c) => !c.canAct)).toBe(true);

    // Full member sees camera too, still not valve, and cannot act on any Technical control.
    const techForFull = projectDevice(techDev, fullMember, { houseLimits: null });
    expect(techForFull?.allCapabilities.map((c) => c.id)).toEqual([
      'hcp_t_temp',
      'hcp_t_lock',
      'hcp_t_cam',
      'hcp_t_gate',
    ]);
    expect(techForFull?.allCapabilities.every((c) => !c.canAct)).toBe(true);

    // Owner sees all 5 and lock/pulse keep doorKind so they stay on house.door.
    const techForOwner = projectDevice(techDev, owner, { houseLimits: null });
    expect(techForOwner?.allCapabilities).toHaveLength(5);
    expect(techForOwner?.allCapabilities.find((c) => c.id === 'hcp_t_lock')?.meta.doorKind).toBe('lock');
    expect(techForOwner?.allCapabilities.find((c) => c.id === 'hcp_t_gate')?.meta.doorKind).toBe('pulse');
    expect(techForOwner?.allCapabilities.find((c) => c.id === 'hcp_t_lock')?.canAct).toBe(true);

    // Owner-marked device is "not found" even to a member with every permission (readings included).
    expect(projectDeviceDetail(snap, 'hdv_private', fullMember)).toBeNull();
    expect(projectRoom(snap, 'hrm_garage', fullMember)?.devices.some((d) => d.id === 'hdv_private')).toBe(
      false,
    );
    expect(projectDeviceDetail(snap, 'hdv_private', owner)?.allReadings).toHaveLength(2);

    // Door-marked device is "not found" without `doors` (even its temperature reading), visible with `doors`.
    expect(projectDeviceDetail(snap, 'hdv_door_marked', seeOnly)).toBeNull();
    expect(projectDeviceDetail(snap, 'hdv_door_marked', doorsOnly)?.allReadings.map((c) => c.id)).toEqual([
      'hcp_dm_switch',
      'hcp_dm_temp',
    ]);

    // Opening contact in Garage room requires `doors`.
    expect(projectDeviceDetail(snap, 'hdv_garage_opening', seeOnly)).toBeNull();
    expect(projectDeviceDetail(snap, 'hdv_garage_opening', doorsOnly)?.allReadings[0]?.meta.isContact).toBe(
      true,
    );

    // Sources not answering projection: seeOnly sees NO devices on either source -> empty list!
    expect(projectOverview(snap, seeOnly)?.sourcesNotAnswering).toEqual([]);
    // doorsOnly sees HA devices -> hears about HA only, with connectionId stripped (null)!
    expect(projectOverview(snap, doorsOnly)?.sourcesNotAnswering).toEqual([
      {
        sourceId: 'hsr_ha1',
        engine: 'homeassistant',
        connectionId: null,
        name: 'Home Assistant',
        since: NOW,
      },
    ]);
    // Owner hears of EVERY source not answering (including hsr_victron_only which has 0 devices yet), with connectionId.
    expect(projectOverview(snap, owner)?.sourcesNotAnswering).toEqual([
      {
        sourceId: 'hsr_ha1',
        engine: 'homeassistant',
        connectionId: 'con_ha_secret',
        name: 'Home Assistant',
        since: NOW,
      },
      {
        sourceId: 'hsr_victron_only',
        engine: 'victron',
        connectionId: 'con_vic_secret',
        name: 'Victron GX',
        since: NOW,
      },
    ]);
    // Room sheets report only outages of sources present in that room (not unrelated sources like Victron GX).
    expect(projectRoom(snap, 'hrm_hal', owner)?.sourcesNotAnswering).toEqual([
      {
        sourceId: 'hsr_ha1',
        engine: 'homeassistant',
        connectionId: 'con_ha_secret',
        name: 'Home Assistant',
        since: NOW,
      },
    ]);
  });

  it('enforces read-only Victron in rooms, owner-only HA domains (including unmapped), and refuses target change for see-only members (fix 5, 30)', () => {
    const owner: HouseViewer = { role: 'owner' };
    const fullMember: HouseViewer = { role: 'member', permissions: { ...FULL_HOUSE_PERMISSIONS } };
    const noor: HouseViewer = { role: 'member', permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true } };

    // Victron control placed in a room acts for nobody (not even owner!).
    const victronRoomSwitch = classifiedCap({
      id: 'hcp_vic_sw',
      deviceId: 'hdv_vic',
      kind: 'switch',
      engine: 'victron',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: true,
      name: 'Inverter switch',
    });
    expect(victronRoomSwitch.readOnly).toBe(true);
    expect(victronRoomSwitch.actedWith).toBe('none');
    expect(viewerCanActCapability(owner, victronRoomSwitch, { kind: 'turn_on' })).toBe(false);
    expect(viewerCanActCapability(fullMember, victronRoomSwitch, { kind: 'turn_on' })).toBe(false);

    // HA script, number, select, input_button, and unmapped domains stay owner-only.
    for (const domain of [
      'script',
      'number',
      'select',
      'input_button',
      'automation',
      'remote',
      'update',
      'lawn_mower',
      'vacuum',
      'water_heater',
      'humidifier',
    ]) {
      const cls = classifyCapability({
        kind: domain === 'script' ? 'scene' : 'switch',
        haDomain: domain,
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: true,
        name: `Test ${domain}`,
      });
      expect(cls.seenWith, `domain ${domain} seenWith`).toBe('owner');
      expect(cls.actedWith, `domain ${domain} actedWith`).toBe('owner');
    }

    // Member with only `see` is refused a climate target change even within limits.
    const therm = classifiedCap({
      id: 'hcp_therm',
      deviceId: 'hdv_therm',
      kind: 'climate',
      haDomain: 'climate',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Thermostat',
      meta: { min: 10, max: 28, unit: '°C' },
    });
    const limits = effectiveClimateLimits(null, { minTemp: 17, maxTemp: 23, unit: 'C' }, 10, 28);
    expect(viewerCanActCapability(noor, therm, { kind: 'set_temperature', temperature: 20 }, limits)).toBe(
      false,
    );
  });

  it('keeps config/diagnostic/hidden controls out of rooms and pages huge rooms under 64 KiB (fix 6)', () => {
    const owner: HouseViewer = { role: 'owner' };
    // Build a room with 60 devices, each with 6 primary switches + 15 config/diagnostic switches & sensors.
    const devices: HouseDevice[] = Array.from({ length: 60 }, (_, d) => {
      const devId = `hdv_r_d${d}`;
      const caps: HouseCapability[] = [];
      for (let c = 0; c < 6; c++) {
        caps.push(
          classifiedCap({
            id: `hcp_${d}_c${c}`,
            deviceId: devId,
            kind: 'switch',
            haDomain: 'switch',
            entityDeviceClass: 'outlet',
            engine: 'homeassistant',
            placement: 'room',
            deviceClass: 'everyday',
            ownerSetClass: false,
            name: `Outlet ${c}`,
            meta: { matter: true },
          }),
        );
      }
      for (let cfg = 0; cfg < 15; cfg++) {
        caps.push(
          classifiedCap({
            id: `hcp_${d}_cfg${cfg}`,
            deviceId: devId,
            kind: 'button',
            haDomain: 'number',
            engine: 'homeassistant',
            placement: 'room',
            deviceClass: 'everyday',
            ownerSetClass: false,
            name: `Config register ${cfg}`,
            meta: {
              matter: isReadingThatMatters({
                kind: 'button',
                entityCategory: cfg % 2 === 0 ? 'config' : 'diagnostic',
              }),
            },
          }),
        );
      }
      return {
        id: devId,
        placement: 'room',
        roomId: 'hrm_big',
        name: `Switch bank ${d}`,
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource(`dev_${d}`),
        capabilities: caps,
      };
    });

    const snap: HouseSnapshot = {
      houseId: 'hse_big_room',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [{ id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_big', groupId: 'hgp_1', name: 'Big Room', icon: null, position: 0, externalAreaId: null },
      ],
      devices,
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const page1 = projectRoom(snap, 'hrm_big', owner);
    expect(page1).not.toBeNull();
    // Every device shows at most MAX_PRIMARY_CONTROLS (4), keeping config/diagnostic settings in extraReadingCount!
    for (const dev of page1?.devices ?? []) {
      expect(dev.capabilities.length).toBeLessThanOrEqual(MAX_PRIMARY_CONTROLS);
      expect(dev.capabilities.every((c) => c.meta.matter !== false)).toBe(true);
      expect(dev.extraReadingCount).toBe(17); // 2 overflow primary controls + 15 config/diagnostic
    }
    expect(page1?.totalDevices).toBe(60);
    expect(page1?.nextCursor).toBeTruthy();
    const page1Bytes = utf8ByteLength(JSON.stringify(page1));
    expect(page1Bytes).toBeLessThan(64 * 1024);

    // More detail (`house.device`) still exposes all 21 capabilities (controls + config/diagnostic).
    const detail = projectDeviceDetail(snap, 'hdv_r_d0', owner);
    expect(detail?.totalReadings).toBe(21);
  });

  it('handles Fahrenheit schemas, unit-safe climate limits, cross-unit conversion, room/technical status lines, and door device tiles (fixes 8–10)', () => {
    // Fahrenheit schemas validate cleanly.
    expect(HouseClimateLimits.parse({ minTemp: 64, maxTemp: 75, unit: 'F' })).toEqual({
      minTemp: 64,
      maxTemp: 75,
      unit: 'F',
    });
    expect(HouseEverydayAction.parse({ kind: 'set_temperature', temperature: 72 })).toEqual({
      kind: 'set_temperature',
      temperature: 72,
    });

    // effectiveClimateLimits converts Celsius device bounds (10..28°C -> 50..82.4°F) before merging with 64..74°F.
    const mergedF = effectiveClimateLimits(null, { minTemp: 64, maxTemp: 74, unit: 'F' }, 10, 28, {
      houseUnit: 'F',
      capabilityUnit: 'C',
    });
    expect(mergedF).toEqual({ minTemp: 64, maxTemp: 74, unit: 'F' });
    expect(convertTemp(20, 'C', 'F')).toBe(68);
    expect(convertTemp(68, 'F', 'C')).toBe(20);

    const owner: HouseViewer = { role: 'owner' };
    const snap: HouseSnapshot = {
      houseId: 'hse_f',
      name: 'Lake House',
      revision: 1,
      temperatureUnit: 'F',
      timeZone: 'UTC',
      climateLimits: { minTemp: 64, maxTemp: 74, unit: 'F' },
      insideSensorIds: ['hcp_c_temp'],
      groups: [
        { id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null },
        { id: 'hgp_t', name: 'Technical', kind: 'technical', position: 1, externalFloorId: null },
      ],
      rooms: [
        { id: 'hrm_ev', groupId: 'hgp_1', name: 'Laadpaal', icon: null, position: 0, externalAreaId: null },
        { id: 'hrm_irr', groupId: 'hgp_1', name: 'Irrigatie', icon: null, position: 1, externalAreaId: null },
        { id: 'hrm_hal', groupId: 'hgp_1', name: 'Hal', icon: null, position: 2, externalAreaId: null },
      ],
      devices: [
        // Celsius source sensor inside a Fahrenheit house -> converted to 68°F!
        {
          id: 'hdv_ev',
          placement: 'room',
          roomId: 'hrm_ev',
          name: 'Charger',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('ev'), temperatureUnit: 'C' },
          capabilities: [
            classifiedCap({
              id: 'hcp_ev_state',
              deviceId: 'hdv_ev',
              kind: 'sensor',
              haDomain: 'sensor',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: false,
              name: 'Status',
              state: { value: 'Charging' },
            }),
            classifiedCap({
              id: 'hcp_ev_power',
              deviceId: 'hdv_ev',
              kind: 'energy',
              haDomain: 'sensor',
              entityDeviceClass: 'power',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: false,
              name: 'Power',
              meta: { unit: 'W' },
              state: { value: 7400, powerW: 7400, unit: 'W' },
            }),
            classifiedCap({
              id: 'hcp_c_temp',
              deviceId: 'hdv_ev',
              kind: 'sensor',
              haDomain: 'sensor',
              entityDeviceClass: 'temperature',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: false,
              name: 'Sensor C',
              sourceTempUnit: 'C',
              meta: { unit: '°C' },
              state: { value: 20, unit: '°C' },
            }),
          ],
        },
        // Watering room with no lights -> "Off since 06:35"
        {
          id: 'hdv_irr',
          placement: 'room',
          roomId: 'hrm_irr',
          name: 'Watering',
          deviceClass: 'owner',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: baseSource('irr'),
          capabilities: [
            classifiedCap({
              id: 'hcp_irr_valve',
              deviceId: 'hdv_irr',
              kind: 'valve',
              haDomain: 'valve',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'owner',
              ownerSetClass: false,
              name: 'Main valve',
              state: { on: false, lastChanged: '2026-12-03T06:35:00.000Z' },
            }),
          ],
        },
        // Door device pinned as a `device` tile in For you -> carries doorKind + doorActions!
        {
          id: 'hdv_lock_hal',
          placement: 'room',
          roomId: 'hrm_hal',
          name: 'Voordeur',
          deviceClass: 'door',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: baseSource('lock'),
          capabilities: [
            classifiedCap({
              id: 'hcp_lock_hal',
              deviceId: 'hdv_lock_hal',
              kind: 'lock',
              haDomain: 'lock',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'door',
              ownerSetClass: false,
              name: 'Voordeur',
              state: { lockState: 'locked' },
            }),
          ],
        },
        // Technical devices -> short statuses ("Heat pump on", "Floor heating 93.2°")
        {
          id: 'hdv_hp',
          placement: 'technical',
          roomId: null,
          name: 'Heat pump',
          deviceClass: 'owner',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: baseSource('hp'),
          capabilities: [
            classifiedCap({
              id: 'hcp_hp_run',
              deviceId: 'hdv_hp',
              kind: 'binary',
              haDomain: 'binary_sensor',
              entityDeviceClass: 'running',
              engine: 'homeassistant',
              placement: 'technical',
              deviceClass: 'owner',
              ownerSetClass: false,
              name: 'Compressor',
              state: { on: true },
            }),
          ],
        },
        {
          id: 'hdv_floor',
          placement: 'technical',
          roomId: null,
          name: 'Floor heating',
          deviceClass: 'owner',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('floor'), temperatureUnit: 'F' },
          capabilities: [
            classifiedCap({
              id: 'hcp_floor_temp',
              deviceId: 'hdv_floor',
              kind: 'sensor',
              haDomain: 'sensor',
              entityDeviceClass: 'temperature',
              engine: 'homeassistant',
              placement: 'technical',
              deviceClass: 'owner',
              ownerSetClass: false,
              name: 'Supply',
              sourceTempUnit: 'F',
              meta: { unit: '°F' },
              state: { value: 94, unit: '°F' },
            }),
          ],
        },
      ],
      scenes: [],
      outsideWeather: { temp: 10, unit: 'C', condition: 'Clear', source: 'whombat' },
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const overview = projectOverview(snap, owner, [
      { kind: 'room', roomId: 'hrm_ev' },
      { kind: 'device', deviceId: 'hdv_lock_hal' },
      { kind: 'technical' },
    ]);
    expect(overview?.temperatureUnit).toBe('F');
    expect(overview?.summary.insideTemp).toEqual({ value: 68, unit: 'F', stale: false });
    expect(overview?.summary.outsideWeather?.temp).toBe(50);
    expect(overview?.summary.outsideWeather?.unit).toBe('F');

    const evRoom = overview?.groups[0]?.rooms.find((r) => r.id === 'hrm_ev');
    expect(evRoom?.status).toEqual({ kind: 'text', text: 'Charging', powerW: 7400, since: NOW });
    expect(evRoom?.temperature).toBe(68);
    expect(evRoom?.tempUnit).toBe('F');

    const irrRoom = overview?.groups[0]?.rooms.find((r) => r.id === 'hrm_irr');
    expect(irrRoom?.status).toEqual({ kind: 'off', since: '2026-12-03T06:35:00.000Z' });

    // Technical section + tile carry structured statuses (device name + HouseStatus, no English prose), in the order
    // a room lists its devices (position, then name).
    expect(overview?.technical?.map((t) => ({ name: t.name, status: t.status }))).toEqual([
      { name: 'Floor heating', status: { kind: 'temperature', value: 94, unit: 'F' } },
      { name: 'Heat pump', status: { kind: 'on' } },
    ]);
    const techTile = overview?.forYou.find((t) => t.kind === 'technical');
    expect(techTile?.kind === 'technical' && techTile.statuses).toEqual([
      { deviceId: 'hdv_floor', name: 'Floor heating', status: { kind: 'temperature', value: 94, unit: 'F' } },
      { deviceId: 'hdv_hp', name: 'Heat pump', status: { kind: 'on' } },
    ]);

    // Device tile for a door capability carries doorKind, doorActions, and structured status (no English text).
    const doorDeviceTile = overview?.forYou.find((t) => t.kind === 'device');
    expect(doorDeviceTile).toMatchObject({
      kind: 'device',
      deviceId: 'hdv_lock_hal',
      doorKind: 'lock',
      status: { kind: 'lock', state: 'locked' },
      doorActions: [
        { kind: 'lock', asksFirst: false },
        { kind: 'unlock', asksFirst: true },
      ],
    });
    expect(HouseStatus.safeParse(evRoom?.status).success).toBe(true);
    expect(HouseWatchedRoomUpdate.safeParse({ room: evRoom, devices: [] }).success).toBe(true);
  });

  it('sorts room devices stably and keyset-pages without skipping or repeating when lights switch on between pages', () => {
    const owner: HouseViewer = { role: 'owner' };
    // Deliberately supply devices out of order, with explicit owner positions and names.
    const makeLightDevice = (i: number, pos: number, name: string): HouseDevice => ({
      id: `hdv_l${String(i).padStart(2, '0')}`,
      placement: 'room',
      roomId: 'hrm_salon',
      position: pos,
      name,
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource(`l${i}`),
      capabilities: [
        classifiedCap({
          id: `hcp_l${String(i).padStart(2, '0')}`,
          deviceId: `hdv_l${String(i).padStart(2, '0')}`,
          kind: 'light',
          haDomain: 'light',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name,
          state: { on: false },
        }),
      ],
    });

    const devices: HouseDevice[] = [
      makeLightDevice(9, 1, 'Zeta lamp'),
      makeLightDevice(2, 0, 'Beta lamp'),
      makeLightDevice(5, 0, 'Epsilon lamp'),
      makeLightDevice(1, 0, 'Alpha lamp'),
      makeLightDevice(4, 0, 'Delta lamp'),
      makeLightDevice(3, 0, 'Gamma lamp'),
      makeLightDevice(8, 1, 'Theta lamp'),
      makeLightDevice(6, 0, 'Eta lamp'),
      makeLightDevice(7, 1, 'Iota lamp'),
      makeLightDevice(10, 2, 'Omega lamp'),
    ];

    const snap: HouseSnapshot = {
      houseId: 'hse_order',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [{ id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_salon', groupId: 'hgp_1', name: 'Salon', icon: null, position: 0, externalAreaId: null },
      ],
      devices,
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const full = projectWatchedRoom(snap, 'hrm_salon', owner);
    expect(full?.devices.map((d) => d.name)).toEqual([
      'Alpha lamp',
      'Beta lamp',
      'Delta lamp',
      'Epsilon lamp',
      'Eta lamp',
      'Gamma lamp',
      'Iota lamp',
      'Theta lamp',
      'Zeta lamp',
      'Omega lamp',
    ]);

    // Read page 1 with a tight byte cap so only a few off lights fit.
    const page1 = projectRoom(snap, 'hrm_salon', owner, { maxBytes: 4096, limit: 4 });
    expect(page1?.devices).toHaveLength(4);
    expect(page1?.nextCursor).toBeTruthy();
    const decoded = decodeHouseRoomCursor(page1?.nextCursor ?? '');
    expect(decoded).toEqual({ position: 0, name: 'Epsilon lamp', id: 'hdv_l05' });

    // Switch lights ON between page 1 and page 2 (adding brightness, RGB, color temp, and cause -> much larger bytes)
    // AND reverse snapshot.devices input order to prove live state / scan order never disturbs paging!
    for (const dev of snap.devices) {
      const cap = dev.capabilities[0];
      if (!cap) continue;
      cap.state = {
        available: true,
        stale: false,
        lastChanged: NOW,
        on: true,
        brightness: 85,
        colorTempK: 2700,
        rgb: [255, 220, 180],
        cause: {
          kind: 'automation',
          since: NOW,
          olderThanDay: false,
          byName: null,
          automationName: 'Evening lights on at sunset in the salon',
          actionId: null,
        },
      };
    }
    snap.devices.reverse();

    // Walk remaining pages using keyset cursors; every device appears exactly once in stable order.
    const walkedIds = [...(page1?.devices.map((d) => d.id) ?? [])];
    let cursor = page1?.nextCursor ?? null;
    while (cursor) {
      const next = projectRoom(snap, 'hrm_salon', owner, { cursor, maxBytes: 4096, limit: 4 });
      expect(next).not.toBeNull();
      for (const d of next?.devices ?? []) walkedIds.push(d.id);
      cursor = next?.nextCursor ?? null;
    }

    expect(walkedIds).toEqual(full?.devices.map((d) => d.id));
    expect(new Set(walkedIds).size).toBe(10);
  });

  it('hides an inferred door device (lock + battery sensor) from see-only members and strips inferred door class on mixed devices', () => {
    const owner: HouseViewer = { role: 'owner' };
    const seeOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
    };
    const doorsMember: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
    };

    const lockCap = classifiedCap({
      id: 'hcp_lock_main',
      deviceId: 'hdv_lock_batt',
      kind: 'lock',
      haDomain: 'lock',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Front door lock',
      state: { lockState: 'locked' },
    });
    const battCap = classifiedCap({
      id: 'hcp_lock_batt',
      deviceId: 'hdv_lock_batt',
      kind: 'sensor',
      haDomain: 'sensor',
      entityDeviceClass: 'battery',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Front door battery',
      meta: { unit: '%' },
      state: { value: 82, unit: '%' },
    });
    // Inferred door class (`ownerSetClass: false`) from lock + battery sensor.
    const lockWithBattery: HouseDevice = {
      id: 'hdv_lock_batt',
      placement: 'room',
      roomId: 'hrm_hal',
      name: 'Front door lock',
      deviceClass: inferDeviceClass([
        classifyCapability({
          kind: 'lock',
          haDomain: 'lock',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Front door lock',
        }),
        classifyCapability({
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'battery',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Front door battery',
        }),
      ]),
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('lock_batt'),
      capabilities: [lockCap, battCap],
    };
    expect(lockWithBattery.deviceClass).toBe('door');

    // Mixed device: everyday outlet + door contact (`ownerSetClass: false`, inferred `'door'`).
    const outletCap = classifiedCap({
      id: 'hcp_mix_outlet',
      deviceId: 'hdv_mix_outlet',
      kind: 'switch',
      haDomain: 'switch',
      entityDeviceClass: 'outlet',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Hall lamp',
      state: { on: true },
    });
    const contactCap = classifiedCap({
      id: 'hcp_mix_contact',
      deviceId: 'hdv_mix_outlet',
      kind: 'binary',
      haDomain: 'binary_sensor',
      entityDeviceClass: 'door',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Side door contact',
      state: { contactOpen: false, on: false },
    });
    const mixedDevice: HouseDevice = {
      id: 'hdv_mix_outlet',
      placement: 'room',
      roomId: 'hrm_hal',
      name: 'Hall relay',
      deviceClass: inferDeviceClass([
        classifyCapability({
          kind: 'switch',
          haDomain: 'switch',
          entityDeviceClass: 'outlet',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Hall lamp',
        }),
        classifyCapability({
          kind: 'binary',
          haDomain: 'binary_sensor',
          entityDeviceClass: 'door',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Side door contact',
        }),
      ]),
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('mix_outlet'),
      capabilities: [outletCap, contactCap],
    };
    expect(mixedDevice.deviceClass).toBe('door');

    const snap: HouseSnapshot = {
      houseId: 'hse_doors_hide',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [{ id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_hal', groupId: 'hgp_1', name: 'Hal', icon: null, position: 0, externalAreaId: null },
      ],
      devices: [lockWithBattery, mixedDevice],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    // Lock + battery sensor is completely "not found" to a see-only member (no name, no class, no battery leak).
    expect(projectDevice(lockWithBattery, seeOnly, { houseLimits: null })).toBeNull();
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', seeOnly)).toBeNull();
    const roomForSeeOnly = projectRoom(snap, 'hrm_hal', seeOnly);
    expect(roomForSeeOnly?.devices.map((d) => d.id)).toEqual(['hdv_mix_outlet']);
    expect(roomForSeeOnly?.room.deviceCount).toBe(1);

    // Mixed device shows ONLY the outlet to see-only, with NO deviceClass: 'door' and NO doorKind!
    const projectedMix = roomForSeeOnly?.devices[0];
    expect(projectedMix?.deviceClass).toBeUndefined();
    expect(projectedMix?.capabilities.map((c) => c.id)).toEqual(['hcp_mix_outlet']);
    expect(projectedMix?.capabilities[0]?.meta.doorKind).toBeNull();

    // Doors member and owner see both lock and battery sensor, plus the door contact.
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', doorsMember)?.allReadings.map((c) => c.id)).toEqual([
      'hcp_lock_main',
      'hcp_lock_batt',
    ]);
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', doorsMember)?.device.deviceClass).toBe('door');
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', owner)?.allReadings).toHaveLength(2);
  });

  it('never widens effectiveClimateLimits when merged min exceeds max and blocks member control', () => {
    const owner: HouseViewer = { role: 'owner' };
    const useMember: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };

    // Disjoint range: house limit 64..72°C vs device max 35°C -> merged min 64 > max 35 -> 'none'!
    const disjoint = effectiveClimateLimits(null, { minTemp: 64, maxTemp: 72, unit: 'C' }, 7, 35);
    expect(disjoint).toBe('none');
    expect(withinClimateLimits(35, disjoint)).toBe(false);
    expect(withinClimateLimits(20, disjoint)).toBe(false);
    expect(withinClimateLimits(68, disjoint)).toBe(false);
    expect(convertClimateLimits(disjoint, 'C')).toBe('none');

    // Converting 64..72°F to °C yields ~17.8..22.2°C.
    const converted = convertClimateLimits({ minTemp: 64, maxTemp: 72, unit: 'F' }, 'C');
    expect(converted).toEqual({ minTemp: 17.8, maxTemp: 22.2, unit: 'C' });
    expect(withinClimateLimits(20, converted)).toBe(true);
    expect(withinClimateLimits(30, converted)).toBe(false);

    const therm = classifiedCap({
      id: 'hcp_therm_disjoint',
      deviceId: 'hdv_therm_d',
      kind: 'climate',
      haDomain: 'climate',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Radiator',
      meta: { min: 7, max: 35, unit: '°C' },
      state: { temperature: 20, targetTemp: 20, hvacMode: 'heat' },
    });

    // Member cannot act at all when merged range is empty; owner can still act within device's own 7..35°C.
    expect(
      viewerCanActCapability(useMember, therm, { kind: 'set_temperature', temperature: 35 }, disjoint),
    ).toBe(false);
    expect(viewerCanActCapability(useMember, therm, undefined, disjoint)).toBe(false);
    expect(viewerCanActCapability(owner, therm, { kind: 'set_temperature', temperature: 22 }, disjoint)).toBe(
      true,
    );

    const thermDev: HouseDevice = {
      id: 'hdv_therm_d',
      placement: 'room',
      roomId: 'hrm_r',
      name: 'Radiator',
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: { minTemp: 40, maxTemp: 45, unit: 'C' },
      source: baseSource('td'),
      capabilities: [therm],
    };
    const projectedForMember = projectDevice(thermDev, useMember, { houseLimits: null, houseTempUnit: 'C' });
    expect(projectedForMember?.device.capabilities[0]?.canAct).toBe(false);
    const projectedForOwner = projectDevice(thermDev, owner, { houseLimits: null, houseTempUnit: 'C' });
    expect(projectedForOwner?.device.capabilities[0]?.canAct).toBe(true);
  });

  it('bounds position to int4 max, uses structured action errorCode/detail, carries nameKey and structured button press', () => {
    // Position bounds reject overflow beyond Postgres int4 max.
    expect(HouseRoomDraft.safeParse({ name: 'Hall', position: HOUSE_POSITION_MAX }).success).toBe(true);
    expect(HouseRoomDraft.safeParse({ name: 'Hall', position: HOUSE_POSITION_MAX + 1 }).success).toBe(false);
    expect(HouseGroupDraft.safeParse({ name: 'Upstairs', position: HOUSE_POSITION_MAX + 1 }).success).toBe(
      false,
    );
    expect(
      HouseDevicesSetBody.safeParse({ deviceId: 'hdv_1', position: HOUSE_POSITION_MAX + 1 }).success,
    ).toBe(false);

    // Action result carries structured errorCode + optional source detail (no prose error field).
    const parsedAction = HouseActionResult.parse({
      actionId: 'hac_1',
      outcome: 'failed',
      errorCode: 'refused',
      detail: 'Entity climate.hall does not support this service.',
    });
    expect(parsedAction.errorCode).toBe('refused');
    expect(parsedAction.detail).toBe('Entity climate.hall does not support this service.');
    expect(
      HouseActionResult.safeParse({
        actionId: 'hac_2',
        outcome: 'failed',
        errorCode: 'not_a_real_code',
      }).success,
    ).toBe(false);

    // Victron nameKey and button lastPressedAt structured status propagate cleanly through projection.
    const owner: HouseViewer = { role: 'owner' };
    const victronDev: HouseDevice = {
      id: 'hdv_vic_flow',
      placement: 'technical',
      roomId: null,
      name: 'Victron energy',
      nameKey: 'victron_energy',
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: { ...baseSource('victron:system'), engine: 'victron', sourceId: 'hsr_vic' },
      capabilities: [
        classifiedCap({
          id: 'hcp_vic_grid',
          deviceId: 'hdv_vic_flow',
          kind: 'energy',
          engine: 'victron',
          placement: 'technical',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Grid',
          meta: { deviceClass: 'power', unit: 'W', matter: true, nameKey: 'grid' },
          state: { value: 450, powerW: 450, unit: 'W' },
        }),
      ],
    };
    const pressedAt = '2026-12-03T17:45:00.000Z';
    const buttonDev: HouseDevice = {
      id: 'hdv_btn',
      placement: 'room',
      roomId: 'hrm_hal',
      name: 'Chime',
      deviceClass: 'everyday',
      ownerSetClass: true,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('ent_btn'),
      capabilities: [
        classifiedCap({
          id: 'hcp_btn',
          deviceId: 'hdv_btn',
          kind: 'button',
          haDomain: 'button',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: true,
          name: 'Chime',
          state: { lastPressedAt: pressedAt },
        }),
      ],
    };

    const snap: HouseSnapshot = {
      houseId: 'hse_names',
      name: 'Thuis',
      revision: 1,
      liveVersion: 42,
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [
        { id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null },
        { id: 'hgp_t', name: 'Technical', kind: 'technical', position: 1, externalFloorId: null },
      ],
      rooms: [
        { id: 'hrm_hal', groupId: 'hgp_1', name: 'Hal', icon: null, position: 0, externalAreaId: null },
      ],
      devices: [victronDev, buttonDev],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const ov = projectOverview(snap, owner, [{ kind: 'device', deviceId: 'hdv_btn' }, { kind: 'technical' }]);
    expect(ov?.liveVersion).toBe(42);
    expect(ov?.technical?.[0]?.nameKey).toBe('victron_energy');
    expect(ov?.technical?.[0]?.readings[0]?.nameKey).toBe('grid');
    expect(ov?.groups[0]?.rooms[0]?.status).toEqual({ kind: 'pressed', at: pressedAt });
    const btnTile = ov?.forYou.find((t) => t.kind === 'device');
    expect(btnTile?.kind === 'device' ? btnTile.status : null).toEqual({ kind: 'pressed', at: pressedAt });
    const techTile = ov?.forYou.find((t) => t.kind === 'technical');
    expect(techTile?.kind === 'technical' ? techTile.statuses?.[0]?.nameKey : null).toBe('victron_energy');
  });

  it('rounds climate targets before checking, snaps converted bounds within 0.1°, keeps limit units, and shows owner the device range', () => {
    const owner: HouseViewer = { role: 'owner' };
    const useMember: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };

    // Round then check: member with 65–73°F on a °C source (0.5° step) asking 73°F sends 22.5°C, never 23.0°C.
    const r73 = resolveClimateTarget({
      target: 73,
      targetUnit: 'F',
      sourceUnit: 'C',
      deviceMin: 5,
      deviceMax: 35,
      step: 0.5,
      houseLimits: { minTemp: 65, maxTemp: 73, unit: 'F' },
      isOwner: false,
    });
    expect(r73).toEqual({ ok: true, temperature: 22.5 });

    // Asking above the member limit (74°F) is still refused.
    expect(
      resolveClimateTarget({
        target: 74,
        targetUnit: 'F',
        sourceUnit: 'C',
        deviceMin: 5,
        deviceMax: 35,
        step: 0.5,
        houseLimits: { minTemp: 65, maxTemp: 73, unit: 'F' },
        isOwner: false,
      }),
    ).toEqual({ ok: false, reason: 'member_limits' });

    // Bounds survive conversion: 45..80°F thermostat shown in °C displays 7.2..26.7°C; setting 26.7°C (80.06°F)
    // snaps to 80°F and setting 7.2°C (44.96°F) snaps to 45°F; 27.0°C (80.6°F) is refused.
    expect(convertTemp(80, 'F', 'C')).toBe(26.7);
    expect(convertTemp(45, 'F', 'C')).toBe(7.2);
    expect(
      resolveClimateTarget({
        target: 26.7,
        targetUnit: 'C',
        sourceUnit: 'F',
        deviceMin: 45,
        deviceMax: 80,
        step: 0.1,
        isOwner: true,
      }),
    ).toEqual({ ok: true, temperature: 80 });
    expect(
      resolveClimateTarget({
        target: 7.2,
        targetUnit: 'C',
        sourceUnit: 'F',
        deviceMin: 45,
        deviceMax: 80,
        step: 0.1,
        isOwner: true,
      }),
    ).toEqual({ ok: true, temperature: 45 });
    expect(
      resolveClimateTarget({
        target: 27.0,
        targetUnit: 'C',
        sourceUnit: 'F',
        deviceMin: 45,
        deviceMax: 80,
        step: 0.1,
        isOwner: true,
      }),
    ).toEqual({ ok: false, reason: 'device_range' });

    // Owner's climateLimits is the device's own range (converted); members get the merged limits (converted from stored unit).
    const therm = classifiedCap({
      id: 'hcp_therm_owner',
      deviceId: 'hdv_therm_o',
      kind: 'climate',
      haDomain: 'climate',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Living thermostat',
      sourceTempUnit: 'C',
      meta: { min: 7, max: 30, step: 0.5, unit: '°C' },
      state: { temperature: 20, targetTemp: 20, hvacMode: 'heat' },
    });
    const thermDev: HouseDevice = {
      id: 'hdv_therm_o',
      placement: 'room',
      roomId: 'hrm_r',
      name: 'Living thermostat',
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: { ...baseSource('to'), temperatureUnit: 'C' },
      capabilities: [therm],
    };

    const houseLimitsF = { minTemp: 65, maxTemp: 71, unit: 'F' as const };
    const forOwnerC = projectDevice(thermDev, owner, { houseLimits: houseLimitsF, houseTempUnit: 'C' });
    const forMemberC = projectDevice(thermDev, useMember, { houseLimits: houseLimitsF, houseTempUnit: 'C' });
    expect(forOwnerC?.device.capabilities[0]?.climateLimits).toEqual({ minTemp: 7, maxTemp: 30, unit: 'C' });
    expect(forMemberC?.device.capabilities[0]?.climateLimits).toEqual({
      minTemp: 18.4,
      maxTemp: 21.6,
      unit: 'C',
    });

    const forOwnerF = projectDevice(thermDev, owner, { houseLimits: houseLimitsF, houseTempUnit: 'F' });
    const forMemberF = projectDevice(thermDev, useMember, { houseLimits: houseLimitsF, houseTempUnit: 'F' });
    expect(forOwnerF?.device.capabilities[0]?.climateLimits).toEqual({
      minTemp: 44.6,
      maxTemp: 86,
      unit: 'F',
    });
    expect(forMemberF?.device.capabilities[0]?.climateLimits).toEqual({
      minTemp: 65,
      maxTemp: 71,
      unit: 'F',
    });

    // Inferred door device in Technical hides completely from a Technical-only member without `doors`.
    const techOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, technical: true },
    };
    const techDoors: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, technical: true, doors: true },
    };
    const techLockDev: HouseDevice = {
      id: 'hdv_tech_lock',
      placement: 'technical',
      roomId: null,
      name: 'Boiler room lock',
      deviceClass: 'door',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('tech_lock'),
      capabilities: [
        classifiedCap({
          id: 'hcp_tl_lock',
          deviceId: 'hdv_tech_lock',
          kind: 'lock',
          haDomain: 'lock',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'door',
          ownerSetClass: false,
          name: 'Boiler lock',
          state: { lockState: 'locked' },
        }),
        classifiedCap({
          id: 'hcp_tl_batt',
          deviceId: 'hdv_tech_lock',
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'battery',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'door',
          ownerSetClass: false,
          name: 'Boiler lock battery',
          meta: { unit: '%' },
          state: { value: 90, unit: '%' },
        }),
      ],
    };
    expect(projectDevice(techLockDev, techOnly, { houseLimits: null })).toBeNull();
    expect(projectDevice(techLockDev, techDoors, { houseLimits: null })?.allCapabilities).toHaveLength(2);
  });

  it('rounds member limits inward to 0.1°, accepts shown ends in both directions, prefers sensor text over button press, propagates nameNumber/phase, and answers owner device-range on inverted device min/max', () => {
    const owner: HouseViewer = { role: 'owner' };
    const useMember: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };

    // Direction 1: 65–71°F limits in a °C house on a °C thermostat (step 0.1 and 1) show 18.4–21.6 and accept both ends.
    const shownC = effectiveClimateLimits(null, { minTemp: 65, maxTemp: 71, unit: 'F' }, 10, 30, {
      houseUnit: 'C',
      capabilityUnit: 'C',
    });
    expect(shownC).toEqual({ minTemp: 18.4, maxTemp: 21.6, unit: 'C' });
    for (const step of [0.1, 1]) {
      expect(
        resolveClimateTarget({
          target: 18.4,
          targetUnit: 'C',
          sourceUnit: 'C',
          deviceMin: 10,
          deviceMax: 30,
          step,
          houseLimits: { minTemp: 65, maxTemp: 71, unit: 'F' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: step === 0.1 ? 18.4 : 19 });
      expect(
        resolveClimateTarget({
          target: 21.6,
          targetUnit: 'C',
          sourceUnit: 'C',
          deviceMin: 10,
          deviceMax: 30,
          step,
          houseLimits: { minTemp: 65, maxTemp: 71, unit: 'F' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: step === 0.1 ? 21.6 : 21 });
      // Target within 0.1° of converted member bound snaps to bound before step pull-back (never crosses limit).
      expect(
        resolveClimateTarget({
          target: 18.3,
          targetUnit: 'C',
          sourceUnit: 'C',
          deviceMin: 10,
          deviceMax: 30,
          step,
          houseLimits: { minTemp: 65, maxTemp: 71, unit: 'F' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: step === 0.1 ? 18.4 : 19 });
      expect(
        resolveClimateTarget({
          target: 21.7,
          targetUnit: 'C',
          sourceUnit: 'C',
          deviceMin: 10,
          deviceMax: 30,
          step,
          houseLimits: { minTemp: 65, maxTemp: 71, unit: 'F' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: step === 0.1 ? 21.6 : 21 });
      // Clearly outside limits stays refused.
      expect(
        resolveClimateTarget({
          target: 18.0,
          targetUnit: 'C',
          sourceUnit: 'C',
          deviceMin: 10,
          deviceMax: 30,
          step,
          houseLimits: { minTemp: 65, maxTemp: 71, unit: 'F' },
          isOwner: false,
        }),
      ).toEqual({ ok: false, reason: 'member_limits' });
    }

    // Direction 2: 18.3–21.7°C limits in a °F house show 65.0–71.0°F and accept both shown ends (on °F and °C thermostats).
    const shownF = effectiveClimateLimits(null, { minTemp: 18.3, maxTemp: 21.7, unit: 'C' }, 45, 95, {
      houseUnit: 'F',
      capabilityUnit: 'F',
    });
    expect(shownF).toEqual({ minTemp: 65, maxTemp: 71, unit: 'F' });
    for (const step of [0.1, 1]) {
      expect(
        resolveClimateTarget({
          target: 65,
          targetUnit: 'F',
          sourceUnit: 'F',
          deviceMin: 45,
          deviceMax: 95,
          step,
          houseLimits: { minTemp: 18.3, maxTemp: 21.7, unit: 'C' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: 65 });
      expect(
        resolveClimateTarget({
          target: 71,
          targetUnit: 'F',
          sourceUnit: 'F',
          deviceMin: 45,
          deviceMax: 95,
          step,
          houseLimits: { minTemp: 18.3, maxTemp: 21.7, unit: 'C' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: 71 });
      // Within 0.1° of converted member bound (64.94°F / 71.06°F) snaps and pulls back inside.
      expect(
        resolveClimateTarget({
          target: 64.9,
          targetUnit: 'F',
          sourceUnit: 'F',
          deviceMin: 45,
          deviceMax: 95,
          step,
          houseLimits: { minTemp: 18.3, maxTemp: 21.7, unit: 'C' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: 65 });
    }
    // Same 18.3–21.7°C limits in a °F house on a °C thermostat (step 0.1 and 1):
    for (const step of [0.1, 1]) {
      expect(
        resolveClimateTarget({
          target: 65,
          targetUnit: 'F',
          sourceUnit: 'C',
          deviceMin: 10,
          deviceMax: 30,
          step,
          houseLimits: { minTemp: 18.3, maxTemp: 21.7, unit: 'C' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: step === 0.1 ? 18.3 : 19 });
      expect(
        resolveClimateTarget({
          target: 71,
          targetUnit: 'F',
          sourceUnit: 'C',
          deviceMin: 10,
          deviceMax: 30,
          step,
          houseLimits: { minTemp: 18.3, maxTemp: 21.7, unit: 'C' },
          isOwner: false,
        }),
      ).toEqual({ ok: true, temperature: step === 0.1 ? 21.7 : 21 });
    }

    // Same-unit limits with no conversion do NOT snap outside values.
    expect(
      resolveClimateTarget({
        target: 23.1,
        targetUnit: 'C',
        sourceUnit: 'C',
        deviceMin: 10,
        deviceMax: 30,
        step: 0.1,
        houseLimits: { minTemp: 17, maxTemp: 23, unit: 'C' },
        isOwner: false,
      }),
    ).toEqual({ ok: false, reason: 'member_limits' });

    // Inverted device min > max answers the owner with `device_range`, NEVER `member_limits`.
    expect(
      resolveClimateTarget({
        target: 22,
        targetUnit: 'C',
        sourceUnit: 'C',
        deviceMin: 25,
        deviceMax: 20,
        step: 0.5,
        isOwner: true,
      }),
    ).toEqual({ ok: false, reason: 'device_range' });
    expect(
      resolveClimateTarget({
        target: 22,
        targetUnit: 'C',
        sourceUnit: 'C',
        deviceMin: 25,
        deviceMax: 20,
        step: 0.5,
        houseLimits: { minTemp: 18, maxTemp: 23, unit: 'C' },
        isOwner: false,
      }),
    ).toEqual({ ok: false, reason: 'device_range' });

    // Room status prefers a sensor's own text over a button's last press, and nameNumber/phase project cleanly.
    const pressedAt = '2026-12-03T17:45:00.000Z';
    const roomSnap: HouseSnapshot = {
      houseId: 'hse_r4',
      name: 'Thuis',
      revision: 1,
      liveVersion: 1,
      serverStartId: 'start_r4',
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [{ id: 'hgp_1', name: 'Begane grond', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_1', groupId: 'hgp_1', name: 'Garage', icon: null, position: 0, externalAreaId: null },
      ],
      devices: [
        {
          id: 'hdv_combo',
          placement: 'room',
          roomId: 'hrm_1',
          name: 'Charger',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: baseSource('combo'),
          capabilities: [
            classifiedCap({
              id: 'hcp_btn',
              deviceId: 'hdv_combo',
              kind: 'button',
              haDomain: 'button',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: true,
              name: 'Reset',
              state: { lastPressedAt: pressedAt },
            }),
            classifiedCap({
              id: 'hcp_txt',
              deviceId: 'hdv_combo',
              kind: 'sensor',
              haDomain: 'sensor',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: false,
              name: 'Status',
              state: { value: 'Charging' },
            }),
          ],
        },
        {
          id: 'hdv_mppt2',
          placement: 'technical',
          roomId: null,
          name: 'Solar charger 2',
          nameKey: 'solar_charger',
          nameNumber: 2,
          deviceClass: 'owner',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('mppt2'), engine: 'victron' },
          capabilities: [
            classifiedCap({
              id: 'hcp_l2',
              deviceId: 'hdv_mppt2',
              kind: 'energy',
              engine: 'victron',
              placement: 'technical',
              deviceClass: 'owner',
              ownerSetClass: false,
              name: 'P',
              meta: { deviceClass: 'power', unit: 'W', matter: true, nameKey: 'ac_out_power', phase: 'L2' },
              state: { powerW: 1200, value: 1200, unit: 'W' },
            }),
          ],
        },
      ],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };
    const ov = projectOverview(roomSnap, owner, [{ kind: 'technical' }]);
    expect(ov?.serverStartId).toBe('start_r4');
    expect(ov?.groups[0]?.rooms[0]?.status).toMatchObject({ kind: 'text', text: 'Charging' });
    expect(ov?.technical?.[0]?.nameKey).toBe('solar_charger');
    expect(ov?.technical?.[0]?.nameNumber).toBe(2);
    expect(ov?.technical?.[0]?.readings[0]?.nameKey).toBe('ac_out_power');
    expect(ov?.technical?.[0]?.readings[0]?.phase).toBe('L2');
    const techTile = ov?.forYou[0];
    expect(techTile?.kind === 'technical' ? techTile.statuses?.[0]?.nameNumber : null).toBe(2);
    const roomDetail = projectRoom(roomSnap, 'hrm_1', useMember);
    expect(roomDetail?.houseId).toBe('hse_r4');
    expect(roomDetail?.serverStartId).toBe('start_r4');
  });

  it('classifies native read-only buttons as readings while keeping doorbells, door words, and HA buttons safe', () => {
    // Plain native physical button (Hue dimmer in Living Room) -> reading (`see`), no `needsClass`.
    const remoteButton = classifyCapability({
      kind: 'button',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      readOnly: true,
      name: 'Button 1',
      roomName: 'Living Room',
    });
    expect(remoteButton).toEqual({
      seenWith: 'see',
      actedWith: 'none',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly: true,
    });

    // Native read-only doorbell -> requires `doors`, still read-only, no `needsClass`.
    const doorbell = classifyCapability({
      kind: 'button',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: 'doorbell',
      readOnly: true,
      name: 'Front Chime',
      roomName: 'Hallway',
    });
    expect(doorbell).toEqual({
      seenWith: 'doors',
      actedWith: 'none',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly: true,
    });

    // Native read-only button matching door words (name or room) -> requires `doors`, read-only.
    const garageRemote = classifyCapability({
      kind: 'button',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      readOnly: true,
      name: 'Button 1',
      roomName: 'Garage',
    });
    expect(garageRemote).toEqual({
      seenWith: 'doors',
      actedWith: 'none',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly: true,
    });

    // Owner overriding a Garage dimmer to `everyday` moves it back to `see` (still read-only).
    const garageOverrideEveryday = classifyCapability({
      kind: 'button',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: true,
      readOnly: true,
      name: 'Button 1',
      roomName: 'Garage',
    });
    expect(garageOverrideEveryday).toEqual({
      seenWith: 'see',
      actedWith: 'none',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly: true,
    });

    // Owner marking a native read-only button as `door` tightens `seenWith` to `doors` without making it a pulse control.
    const ownerMarkedDoor = classifyCapability({
      kind: 'button',
      engine: 'native',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: true,
      readOnly: true,
      name: 'Button 1',
      roomName: 'Living Room',
    });
    expect(ownerMarkedDoor).toEqual({
      seenWith: 'doors',
      actedWith: 'none',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly: true,
    });

    // Home Assistant `button` entities keep the existing rule even when marked readOnly.
    const haPlainButton = classifyCapability({
      kind: 'button',
      engine: 'homeassistant',
      haDomain: 'button',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      readOnly: true,
      name: 'Identify',
      roomName: 'Living Room',
    });
    expect(haPlainButton).toMatchObject({
      seenWith: 'owner',
      actedWith: 'none',
      needsClass: true,
      readOnly: true,
    });

    const haDoorButton = classifyCapability({
      kind: 'button',
      engine: 'homeassistant',
      haDomain: 'button',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      readOnly: true,
      name: 'Poort',
      roomName: 'Oprit',
    });
    expect(haDoorButton).toMatchObject({
      seenWith: 'doors',
      actedWith: 'none',
      doorKind: 'pulse',
      needsClass: false,
      readOnly: true,
    });

    // A writable native button still waits on owner classification.
    const writableButton = classifyCapability({
      kind: 'button',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      readOnly: false,
      name: 'Reset',
      roomName: 'Living Room',
    });
    expect(writableButton).toMatchObject({
      seenWith: 'owner',
      actedWith: 'owner',
      needsClass: true,
      readOnly: false,
    });
  });

  it('excludes group lights (deviceClass: group) from room and house light counts', () => {
    const owner: HouseViewer = { role: 'owner' };
    const snap: HouseSnapshot = {
      houseId: 'hse_grp',
      name: 'Home',
      revision: 1,
      liveVersion: 1,
      serverStartId: 'start_grp',
      temperatureUnit: 'C',
      insideSensorIds: [],
      climateLimits: null,
      groups: [{ id: 'hgr_1', name: 'Downstairs', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_1', groupId: 'hgr_1', name: 'Living Room', icon: null, position: 0, externalAreaId: null },
      ],
      devices: [
        {
          id: 'hdv_l1',
          placement: 'room',
          roomId: 'hrm_1',
          name: 'Floor Lamp',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('l1'), engine: 'native' },
          capabilities: [
            makeCapability({
              id: 'hcp_l1',
              deviceId: 'hdv_l1',
              kind: 'light',
              name: 'Floor Lamp',
              state: { available: true, stale: false, lastChanged: NOW, on: true },
            }),
          ],
        },
        {
          id: 'hdv_l2',
          placement: 'room',
          roomId: 'hrm_1',
          name: 'Table Lamp',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('l2'), engine: 'native' },
          capabilities: [
            makeCapability({
              id: 'hcp_l2',
              deviceId: 'hdv_l2',
              kind: 'light',
              name: 'Table Lamp',
              state: { available: true, stale: false, lastChanged: NOW, on: false },
            }),
          ],
        },
        {
          id: 'hdv_group',
          placement: 'room',
          roomId: 'hrm_1',
          name: 'Living Room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('grp_1'), engine: 'native' },
          capabilities: [
            makeCapability({
              id: 'hcp_group',
              deviceId: 'hdv_group',
              kind: 'light',
              name: 'Living Room',
              meta: { deviceClass: 'group', unit: null, min: null, max: null, step: null },
              state: { available: true, stale: false, lastChanged: NOW, on: true },
            }),
          ],
        },
      ],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const ov = projectOverview(snap, owner);
    expect(ov?.groups[0]?.rooms[0]?.lightsOn).toBe(1);
    expect(ov?.groups[0]?.rooms[0]?.lightsTotal).toBe(2);
    expect(ov?.summary.lightsOn).toBe(1);
    expect(ov?.summary.lightsTotal).toBe(2);
  });

  it('reports member climate range narrower than one step as none and declares details.reason in the contract', () => {
    // 20.1..20.4°C on a 0.5°C step thermostat has no step-aligned value -> returns 'none'.
    expect(
      effectiveClimateLimits(null, { minTemp: 20.1, maxTemp: 20.4, unit: 'C' }, 10, 30, {
        houseUnit: 'C',
        capabilityUnit: 'C',
        step: 0.5,
      }),
    ).toBe('none');

    // 20.2..20.8°C on a 1°C step thermostat has no whole-degree value -> returns 'none'.
    expect(
      effectiveClimateLimits(null, { minTemp: 20.2, maxTemp: 20.8, unit: 'C' }, 10, 30, {
        houseUnit: 'C',
        capabilityUnit: 'C',
        step: 1,
      }),
    ).toBe('none');

    // 20.1..20.5°C on a 0.5°C step fits 20.5°C -> returns the range.
    expect(
      effectiveClimateLimits(null, { minTemp: 20.1, maxTemp: 20.5, unit: 'C' }, 10, 30, {
        houseUnit: 'C',
        capabilityUnit: 'C',
        step: 0.5,
      }),
    ).toEqual({ minTemp: 20.1, maxTemp: 20.5, unit: 'C' });

    // Projection blocks member control (`canAct: false`, `climateLimits: null`) while owners keep the device range.
    const climateDev: HouseDevice = {
      id: 'hdv_step',
      placement: 'room',
      roomId: 'hrm_1',
      name: 'Radiator',
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: { minTemp: 20.2, maxTemp: 20.8, unit: 'C' },
      source: baseSource('step_dev', 'climate.rad'),
      capabilities: [
        classifiedCap({
          id: 'hcp_step',
          deviceId: 'hdv_step',
          kind: 'climate',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Radiator',
          meta: { unit: '°C', min: 10, max: 30, step: 1, matter: true },
          state: { temperature: 20, targetTemp: 20, hvacMode: 'heat' },
        }),
      ],
    };
    const memberViewer: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const memberProjected = projectDevice(climateDev, memberViewer, {
      houseLimits: null,
      houseTempUnit: 'C',
    });
    expect(memberProjected?.device.capabilities[0]?.canAct).toBe(false);
    expect(memberProjected?.device.capabilities[0]?.climateLimits).toBeNull();

    const ownerProjected = projectDevice(
      climateDev,
      { role: 'owner' },
      {
        houseLimits: null,
        houseTempUnit: 'C',
      },
    );
    expect(ownerProjected?.device.capabilities[0]?.canAct).toBe(true);
    expect(ownerProjected?.device.capabilities[0]?.climateLimits).toEqual({
      minTemp: 10,
      maxTemp: 30,
      unit: 'C',
    });

    // Contract declares `details.reason` (`device_range`, `member_limits`) and allows `house.devices.set` without `name`.
    expect(HOUSE_CLIMATE_RANGE_REASONS).toEqual(['device_range', 'member_limits']);
    expect(HouseErrorDetails.safeParse({ code: 'out_of_range', reason: 'device_range' }).success).toBe(true);
    expect(HouseErrorDetails.safeParse({ code: 'out_of_range', reason: 'member_limits' }).success).toBe(true);
    expect(HouseErrorDetails.safeParse({ code: 'out_of_range', reason: 'other' }).success).toBe(false);
    expect(HouseDevicesSetBody.safeParse({ deviceId: 'hdv_1', deviceClass: 'everyday' }).success).toBe(true);
  });
});
