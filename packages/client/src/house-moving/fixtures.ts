/**
 * A made-up world for moving devices off Home Assistant and bringing its automations over (web fixture mode, the
 * phone's demo, tests and the visual check). It wraps the House and native fixture worlds (`../house/fixtures`,
 * `../houseNative/fixtures`): Sam's Home Assistant (`hsr_ha_thuis`) and the house's own integrations, made-up names,
 * nothing real.
 */
import type {
  HouseCapabilityKind,
  HouseHaAutomationsReadResponse,
  HouseHaChange,
  HouseHaDependencyRef,
  HouseHaImportRecord,
  HouseHaItemKind,
  HouseHaPlainSummary,
  HouseHaProposalCounts,
  HouseHaProposalItemDetail,
  HouseHaProposalItemSummary,
  HouseHaProposalStatus,
  HouseHaProposalSummaryCounts,
  HouseHaReason,
  HouseIntegrationId,
  HouseMoveAutomationPlan,
  HouseMoveBlock,
  HouseMoveDependants,
  HouseMoveDevicePlan,
  HouseMoveGatewayHandover,
  HouseMoveMatchItem,
  HouseMoveOwnerConfirm,
  HouseMovePreview,
  HouseMoveRecord,
  HouseMoveScope,
  HouseMoveStayingDevice,
  HouseRoomsSetResponse,
} from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';

/** `seeded`: a move under way, devices that can move and Home Assistant's automations read; `off`: none of it. */
export type HouseMovingFixtureKind = 'off' | 'seeded';
export const HOUSE_MOVING_FIXTURE_KEY = 'whombat:fixture-house-moving';

const HOUSE_ID = 'hse_fixture_thuis';
const HA_SOURCE = 'hsr_ha_thuis';
const SAM = 'prn_sam';
const READ_AT = '2026-12-04T07:40:00.000Z';
const SWITCHED_AT = '2026-12-04T08:10:00.000Z';

interface FixtureNative {
  sourceId: string;
  integration: HouseIntegrationId;
  sharing: 'shared' | 'takeover';
  answering: boolean;
}

const NATIVE: Record<string, FixtureNative> = {
  hsr_fx_hue: { sourceId: 'hsr_fx_hue', integration: 'hue', sharing: 'shared', answering: true },
  hsr_fx_shelly: { sourceId: 'hsr_fx_shelly', integration: 'shelly', sharing: 'shared', answering: false },
  hsr_fx_zwave: { sourceId: 'hsr_fx_zwave', integration: 'zwave', sharing: 'takeover', answering: true },
  hsr_fx_nibe: { sourceId: 'hsr_fx_nibe', integration: 'nibe', sharing: 'takeover', answering: true },
};

interface FixturePart {
  name: string;
  kind: HouseCapabilityKind;
  unit?: string;
  readOnly?: boolean;
}

interface FixtureDevice {
  id: string;
  name: string;
  haIntegration?: HouseIntegrationId;
  nativeSourceId: string | null;
  nativeKey: string | null;
  nativeName: string | null;
  status: HouseMoveMatchItem['status'];
  proofs: HouseMoveMatchItem['proofs'];
  requiresOwnerConfirm?: boolean;
  needsAttention?: boolean;
  haTokens?: string[];
  sampleCoils?: number[];
  parts: FixturePart[];
  leftOut: FixturePart[];
  added: FixturePart[];
  haAutomations: string[];
  whombatAutomations: { id: string; name: string }[];
  forYou: number;
  moveId: string | null;
}

function device(
  id: string,
  name: string,
  native: string | null,
  more: Partial<FixtureDevice> = {},
): FixtureDevice {
  const slug = id.replace(/^hdv_ha_/, '');
  return {
    id,
    name,
    nativeSourceId: native,
    nativeKey: native ? `${native.replace('hsr_fx_', '')}-${slug}` : null,
    nativeName: native ? name : null,
    status: native ? 'matched' : 'unmatched',
    proofs: native ? [{ kind: 'serial', value: `SN-${slug.toUpperCase()}` }] : [],
    parts: [{ name, kind: 'light' }],
    leftOut: [],
    added: [],
    haAutomations: [],
    whombatAutomations: [],
    forYou: 0,
    moveId: null,
    ...more,
  };
}

function seededDevices(): FixtureDevice[] {
  return [
    device('hdv_ha_leeslamp', 'Leeslamp', 'hsr_fx_hue', {
      proofs: [{ kind: 'hue_id', value: '00:17:88:01:0a:0b:0c:0d-0b' }],
      haAutomations: ['Leeslamp uit om 23:00'],
      forYou: 1,
      moveId: 'hmv_fx_leeslamp',
    }),
    device('hdv_ha_eettafel', 'Eettafel', 'hsr_fx_hue', {
      proofs: [{ kind: 'hue_id', value: '00:17:88:01:0a:0b:0c:0e-0b' }],
    }),
    device('hdv_ha_keukenspots', 'Keuken spots', 'hsr_fx_hue', {
      proofs: [{ kind: 'hue_id', value: '00:17:88:01:0a:0b:0c:0f-0b' }],
      leftOut: [{ name: 'Keuken spots firmware', kind: 'sensor' }],
      added: [{ name: 'Keuken spots signal', kind: 'sensor', unit: 'dB' }],
      haAutomations: ['Lights on at sunset'],
      whombatAutomations: [{ id: 'aut_fx_spots_evening', name: 'Spots at dinner time' }],
      forYou: 1,
    }),
    device('hdv_ha_werkbank', 'Werkbank plug', 'hsr_fx_shelly', {
      proofs: [{ kind: 'mac', value: 'a8:03:2a:b1:c2:d3' }],
      parts: [
        { name: 'Werkbank plug', kind: 'switch' },
        { name: 'Werkbank power', kind: 'sensor', unit: 'W' },
      ],
    }),
    device('hdv_ha_badvloer', 'Vloerverwarming badkamer', 'hsr_fx_zwave', {
      proofs: [{ kind: 'zwave_node', value: '3967834534.5' }],
      parts: [
        { name: 'Vloerverwarming badkamer', kind: 'climate' },
        { name: 'Vloer temperatuur', kind: 'sensor', unit: '°C' },
      ],
      haAutomations: ['Heating down when everyone leaves'],
    }),
    device('hdv_ha_tuinklep', 'Klep tuin', 'hsr_fx_zwave', {
      proofs: [{ kind: 'zwave_node', value: '3967834534.7' }],
      parts: [{ name: 'Klep tuin', kind: 'valve' }],
    }),
    device('hdv_ha_nibe_pump', 'Warmtepomp', 'hsr_fx_nibe', {
      nativeKey: 'nibe-f1145-192-0-2-50',
      nativeName: 'Nibe F1145',
      proofs: [
        { kind: 'owner_confirm', value: 'single_nibe_pump' },
        { kind: 'coil_address', value: 'nibe:40004' },
      ],
      requiresOwnerConfirm: true,
      sampleCoils: [40004, 40008, 43005, 47011, 47041],
      parts: [
        { name: 'Outdoor temperature', kind: 'sensor', unit: '°C', readOnly: true },
        { name: 'Supply line temperature', kind: 'sensor', unit: '°C', readOnly: true },
        { name: 'Degree minutes', kind: 'sensor', unit: 'DM', readOnly: true },
        { name: 'Heating curve offset', kind: 'button', readOnly: false },
        { name: 'Hot water comfort mode', kind: 'button', readOnly: false },
      ],
    }),
    device('hdv_ha_zolderlamp', 'Zolder lamp', null, {
      haIntegration: 'hue',
      status: 'unmatched',
    }),
    device('hdv_ha_voordeur', 'Voordeurslot', null, {
      status: 'ambiguous',
      nativeSourceId: null,
    }),
    device('hdv_ha_sonos', 'Sonos keuken', null),
    device('hdv_ha_robot', 'Stofzuiger', null),
    device('hdv_ha_ventilatie', 'Ventilatie', null),
  ];
}

const EMPTY_DEPENDANTS: HouseMoveDependants = {
  haAccessDenied: false,
  haAutomations: [],
  haScripts: [],
  haScenes: [],
  haGroups: [],
  haAreas: [],
  appleHomeBridges: [],
  whombatScenes: [],
  whombatForYouCount: 0,
  whombatScreens: [],
  whombatAutomations: [],
};

function plan(d: FixtureDevice, nativeMap: Record<string, FixtureNative>): HouseMoveDevicePlan {
  const native = d.nativeSourceId ? nativeMap[d.nativeSourceId] : undefined;
  const slug = d.id.replace(/^hdv_ha_/, '');
  return {
    deviceId: d.id,
    deviceName: d.name,
    haDeviceId: `ha-device-${slug}`,
    haExternalId: `ha-device-${slug}`,
    haEntityIds: d.parts.map((_p, i) => `light.${slug}_${i}`),
    nativeSourceId: d.nativeSourceId ?? HA_SOURCE,
    nativeIntegration: native?.integration ?? 'hue',
    nativeDeviceKey: d.nativeKey ?? slug,
    nativeDeviceName: d.nativeName ?? d.name,
    proofs: d.proofs,
    matchedCapabilities: d.parts.map((p, i) => ({
      haCapabilityId: `hcp_ha_${slug}_${i}`,
      haExternalId: `${slug}-${i}`,
      haEntityId: `light.${slug}_${i}`,
      haName: p.name,
      nativeCapabilityKey: `${slug}-native-${i}`,
      nativeExternalId: `${slug}-native-${i}`,
      nativeName: p.name,
      kind: p.kind,
      deviceClass: null,
      unit: p.unit ?? null,
    })),
    unmatchedHaCapabilities: d.leftOut.map((p, i) => ({
      capabilityId: `hcp_ha_${slug}_left_${i}`,
      entityId: `update.${slug}_${i}`,
      name: p.name,
      kind: p.kind,
      deviceClass: null,
      unit: p.unit ?? null,
    })),
    unmatchedNativeCapabilities: d.added.map((p, i) => ({
      capabilityKey: `${slug}-added-${i}`,
      name: p.name,
      kind: p.kind,
      deviceClass: null,
      unit: p.unit ?? null,
    })),
    exposedToAppleHome: false,
  };
}

function dependants(devices: readonly FixtureDevice[]): HouseMoveDependants {
  const haAutomations = devices.flatMap((d) =>
    d.haAutomations.map((name) => ({ id: `automation.${name.toLowerCase().replace(/\W+/g, '_')}`, name })),
  );
  const whombatAutomations: HouseMoveAutomationPlan[] = devices.flatMap((d) =>
    d.whombatAutomations.map((a) => ({
      automationId: a.id,
      name: a.name,
      enabled: true,
      canRewrite: true,
      refusalCode: null,
      entityId: null,
      stepId: null,
      allowlistCode: null,
    })),
  );
  return {
    ...EMPTY_DEPENDANTS,
    haAutomations,
    haScenes: devices.some((d) => d.id === 'hdv_ha_keukenspots')
      ? [{ id: 'scene.dinner', name: 'Dinner' }]
      : [],
    whombatForYouCount: devices.reduce((n, d) => n + d.forYou, 0),
    whombatAutomations,
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

// ---------------------------------------------------------------------------------------------------------------
// Home Assistant's automations, scripts, scenes and helpers (made up)
// ---------------------------------------------------------------------------------------------------------------

interface FixtureHaItem {
  kind: HouseHaItemKind;
  haEntityId: string;
  name: string;
  haEnabled: boolean | null;
  status: HouseHaProposalStatus;
  changes: HouseHaChange[];
  reasons: HouseHaReason[];
  summary: HouseHaPlainSummary;
  dependencies: HouseHaDependencyRef[];
  imported: HouseHaImportRecord | null;
  /** The House device whose placing or marking lets it come over. */
  fixedBy?: { deviceId: string; when: 'placed' | 'marked' };
}

function haItem(
  kind: HouseHaItemKind,
  haEntityId: string,
  name: string,
  status: HouseHaProposalStatus,
  summary: Partial<HouseHaPlainSummary>,
  more: Partial<FixtureHaItem> = {},
): FixtureHaItem {
  return {
    kind,
    haEntityId,
    name,
    haEnabled: kind === 'automation' ? true : null,
    status,
    changes: [],
    reasons: [],
    summary: { triggers: [], conditions: [], steps: [], ...summary },
    dependencies: [],
    imported: null,
    ...more,
  };
}

function importRecord(item: FixtureHaItem, n: number, enabled: boolean): HouseHaImportRecord {
  const prefix =
    item.kind === 'automation'
      ? 'aut'
      : item.kind === 'script'
        ? 'hsq'
        : item.kind === 'helper'
          ? 'hhp'
          : 'hsc';
  const haOn = item.kind === 'automation' ? item.haEnabled === true : false;
  return {
    whombatId: `${prefix}_fx_import_${n}`,
    itemKind: item.kind,
    haEntityId: item.haEntityId,
    haSourceId: HA_SOURCE,
    name: item.name,
    enabled,
    revision: 1,
    haStillEnabled: haOn,
    bothOn: enabled && haOn,
    bothOnSince: enabled && haOn ? SWITCHED_AT : null,
    haSwitchedOffAt: null,
    importedAt: READ_AT,
    updatedAt: READ_AT,
  };
}

function seededHaItems(): FixtureHaItem[] {
  const leeslamp = haItem(
    'automation',
    'automation.leeslamp_uit_om_23_00',
    'Leeslamp uit om 23:00',
    'can_move',
    {
      triggers: [{ kind: 'schedule', scheduleKind: 'cron', expr: '0 23 * * *' }],
      steps: [{ kind: 'capability', targetName: 'Leeslamp', command: { kind: 'turn_off' } }],
    },
  );
  leeslamp.imported = { ...importRecord(leeslamp, 1, true), whombatId: 'aut_fx_leeslamp' };
  const eveningScene = haItem('scene', 'scene.evening_lights', 'Evening lights', 'can_move', {
    steps: [
      { kind: 'capability', targetName: 'Bank', command: { kind: 'turn_on', brightness: 35 } },
      { kind: 'capability', targetName: 'Eettafel', command: { kind: 'turn_off' } },
    ],
    sceneActionCount: 2,
  });
  eveningScene.imported = { ...importRecord(eveningScene, 2, false), whombatId: 'hsc_fx_evening' };
  return [
    haItem('automation', 'automation.lights_on_at_sunset', 'Lights on at sunset', 'can_move', {
      triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: -15 }],
      conditions: [{ kind: 'presence', match: 'anyone_home' }],
      steps: [
        { kind: 'capability', targetName: 'Keuken spots', command: { kind: 'turn_on', brightness: 60 } },
        { kind: 'capability', targetName: 'Bank', command: { kind: 'turn_on' } },
      ],
    }),
    leeslamp,
    eveningScene,
    haItem('script', 'script.movie_time', 'Movie time', 'can_move', {
      steps: [
        { kind: 'capability', targetName: 'Bank', command: { kind: 'set_brightness', brightness: 20 } },
        { kind: 'capability', targetName: 'Eettafel', command: { kind: 'turn_off' } },
      ],
    }),
    haItem(
      'automation',
      'automation.hall_light_when_someone_comes_home',
      'Hall light when someone comes home',
      'can_move_with_changes',
      {
        triggers: [{ kind: 'presence', event: 'first_home' }],
        conditions: [
          { kind: 'sun', is: 'night' },
          { kind: 'helper', helperName: 'Guest mode', check: 'mode', is: false },
        ],
        steps: [
          { kind: 'capability', targetName: 'Hal', command: { kind: 'turn_on' } },
          { kind: 'wait', seconds: 300 },
          { kind: 'capability', targetName: 'Hal', command: { kind: 'turn_off' } },
        ],
      },
      {
        changes: [{ code: 'presence_uses_whombat_sharing' }, { code: 'light_transition_omitted' }],
        dependencies: [
          {
            kind: 'helper',
            haEntityId: 'input_boolean.guest_mode',
            name: 'Guest mode',
            status: 'can_move_with_changes',
            imported: false,
          },
        ],
      },
    ),
    haItem(
      'automation',
      'automation.heating_down_when_everyone_leaves',
      'Heating down when everyone leaves',
      'can_move_with_changes',
      {
        triggers: [{ kind: 'presence', event: 'everyone_away', forSeconds: 600 }],
        steps: [
          {
            kind: 'capability',
            targetName: 'Vloerverwarming badkamer',
            command: { kind: 'set_temperature', temperature: 17 },
          },
        ],
      },
      { changes: [{ code: 'time_seconds_rounded' }, { code: 'ha_turns_it_back_on' }] },
    ),
    haItem(
      'helper',
      'input_boolean.guest_mode',
      'Guest mode',
      'can_move_with_changes',
      { helperKind: 'mode', helperCurrent: { kind: 'mode', on: false } },
      { changes: [{ code: 'helper_copied', names: ['Porch light at night'] }] },
    ),
    haItem(
      'automation',
      'automation.pond_pump_at_night',
      'Pond pump at night',
      'stays_in_ha',
      {
        triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
        steps: [{ kind: 'capability', targetName: 'Pomp vijver', command: { kind: 'turn_off' } }],
      },
      {
        reasons: [
          {
            code: 'allowlist_refused',
            allowlistCode: 'switch_unmarked',
            entityId: 'switch.pomp_vijver',
            deviceId: 'hdv_mark_1',
            targetName: 'Pomp vijver',
          },
        ],
        fixedBy: { deviceId: 'hdv_mark_1', when: 'marked' },
      },
    ),
    haItem(
      'automation',
      'automation.workbench_plug_off_at_night',
      'Workbench plug off at night',
      'stays_in_ha',
      {
        triggers: [{ kind: 'schedule', scheduleKind: 'cron', expr: '30 22 * * *' }],
        steps: [{ kind: 'capability', targetName: 'Shelly Plug Werkbank', command: { kind: 'turn_off' } }],
      },
      {
        reasons: [
          {
            code: 'allowlist_refused',
            allowlistCode: 'owner_only_capability',
            entityId: 'switch.shelly_plug_werkbank',
            deviceId: 'hdv_unplaced_1',
            targetName: 'Shelly Plug Werkbank',
          },
        ],
        fixedBy: { deviceId: 'hdv_unplaced_1', when: 'placed' },
      },
    ),
    haItem(
      'automation',
      'automation.open_the_gate_when_sam_arrives',
      'Open the gate when Sam arrives',
      'stays_in_ha',
      {
        triggers: [{ kind: 'presence', event: 'arrives', personName: 'Sam' }],
        steps: [{ kind: 'capability', targetName: 'Poort', command: { kind: 'door', command: 'open' } }],
      },
      {
        reasons: [
          {
            code: 'allowlist_refused',
            allowlistCode: 'door_not_allowed',
            entityId: 'cover.poort',
            deviceId: 'hdv_poort',
            targetName: 'Poort',
          },
        ],
      },
    ),
    haItem(
      'automation',
      'automation.doorbell_chime',
      'Doorbell chime',
      'stays_in_ha',
      {
        triggers: [{ kind: 'event', targetName: 'Front door station', eventKind: 'ring' }],
        steps: [{ kind: 'notify', message: 'Someone is at the door' }],
      },
      { reasons: [{ code: 'button_press_not_brought_over', platform: 'doorbird' }] },
    ),
  ];
}

function counts(items: readonly FixtureHaItem[]): HouseHaProposalCounts {
  return {
    canMove: items.filter((i) => i.status === 'can_move').length,
    canMoveWithChanges: items.filter((i) => i.status === 'can_move_with_changes').length,
    staysInHa: items.filter((i) => i.status === 'stays_in_ha').length,
    imported: items.filter((i) => i.imported).length,
    enabled: items.filter((i) => i.imported?.enabled).length,
    bothOn: items.filter((i) => i.imported?.bothOn).length,
    total: items.length,
  };
}

function summaryCounts(items: readonly FixtureHaItem[]): HouseHaProposalSummaryCounts {
  const of = (kind: HouseHaItemKind) => counts(items.filter((i) => i.kind === kind));
  return {
    overall: counts(items),
    automations: of('automation'),
    scripts: of('script'),
    scenes: of('scene'),
    helpers: of('helper'),
  };
}

function itemSummary(i: FixtureHaItem): HouseHaProposalItemSummary {
  const top = i.reasons[0];
  return {
    kind: i.kind,
    haEntityId: i.haEntityId,
    haSourceId: HA_SOURCE,
    name: i.name,
    haEnabled: i.haEnabled,
    status: i.status,
    changeCount: i.changes.length,
    reasonCount: i.reasons.length,
    topReasonCode: top?.code ?? null,
    topAllowlistCode: top?.allowlistCode ?? null,
    summary: i.summary,
    dependencies: i.dependencies,
    imported: i.imported,
  };
}

function itemDetail(i: FixtureHaItem): HouseHaProposalItemDetail {
  return {
    ...itemSummary(i),
    configReadable: true,
    sourceMode: i.kind === 'automation' ? 'single' : null,
    changes: i.changes,
    reasons: i.reasons,
    program: null,
    sequence: null,
    helper: null,
    scene: null,
  };
}

export interface HouseMovingFixtureOptions {
  kind?: HouseMovingFixtureKind;
}

/** Creates the made-up moving world; `base` answers everything else (the native and House fixture worlds). */
export function createHouseMovingFixtureWorld(
  options: HouseMovingFixtureOptions = {},
  base: (req: Request) => Promise<Response | null> = async () => null,
) {
  const kind = options.kind ?? 'off';
  const devices = seededDevices();
  const nativeMap: Record<string, FixtureNative> = { ...NATIVE };
  const haItems = seededHaItems();
  // The household's alarm panel in Home Assistant, which the owner can say is Whombat's alarm.
  const alarmPanels = [{ entityId: 'alarm_control_panel.alarmo', name: 'Alarmo', usesWhombatAlarm: false }];
  let seq = 1;
  const now = () => new Date().toISOString();

  const leeslamp = devices.find((d) => d.id === 'hdv_ha_leeslamp') as FixtureDevice;
  const moves = new Map<string, HouseMoveRecord>();
  const recordFor = (
    id: string,
    list: FixtureDevice[],
    scope: HouseMoveScope,
    nativeSourceId: string,
    handover?: HouseMoveGatewayHandover,
  ): HouseMoveRecord => {
    const native = nativeMap[nativeSourceId] as FixtureNative;
    const plans = list.map((d, idx) =>
      idx === 0 && handover ? { ...plan(d, nativeMap), handover } : plan(d, nativeMap),
    );
    return {
      id,
      houseId: HOUSE_ID,
      scope,
      state: 'prepared',
      haSourceId: HA_SOURCE,
      nativeSourceId,
      nativeIntegration: native.integration,
      sharing: native.sharing,
      deviceIds: list.map((d) => d.id),
      devices: plans,
      dependants: dependants(list),
      checkResult: null,
      haAutomationHandoffs: list.flatMap((d) =>
        d.haAutomations.map((name) => {
          const item = haItems.find((h) => h.name === name);
          const on = item?.imported?.enabled === true;
          return {
            moveId: id,
            haSourceId: HA_SOURCE,
            haAutomationEntityId: item?.haEntityId ?? `automation.${name}`,
            haAutomationName: name,
            replacementAutomationId: item?.imported?.whombatId ?? null,
            replacementOn: on,
            status: on ? ('offer_turn_off' as const) : ('waiting_replacement' as const),
            haContextId: null,
            turnedOffAt: null,
            updatedAt: READ_AT,
          };
        }),
      ),
      rewrittenAutomationIds: [],
      canRollback: true,
      ...(handover ? { handover } : {}),
      createdById: SAM,
      createdAt: READ_AT,
      updatedAt: READ_AT,
      switchedAt: null,
      checkedAt: null,
      confirmedAt: null,
      rolledBackAt: null,
    };
  };
  {
    const m = recordFor('hmv_fx_leeslamp', [leeslamp], 'device', 'hsr_fx_hue');
    moves.set(m.id, {
      ...m,
      state: 'switched',
      switchedAt: SWITCHED_AT,
      updatedAt: SWITCHED_AT,
      rewrittenAutomationIds: [],
    });
  }

  const matchItem = (d: FixtureDevice): HouseMoveMatchItem => {
    const native = d.nativeSourceId ? nativeMap[d.nativeSourceId] : undefined;
    return {
      deviceId: d.id,
      deviceName: d.name,
      haSourceId: HA_SOURCE,
      haDeviceId: `ha-device-${d.id}`,
      haIntegrationDomain: d.haIntegration ?? native?.integration ?? null,
      nativeSourceId: native?.sourceId ?? null,
      nativeIntegration: native?.integration ?? null,
      sharing: native?.sharing ?? null,
      scope: native ? (native.sharing === 'takeover' ? 'integration' : 'device') : null,
      status: d.status,
      nativeDeviceKey: d.nativeKey,
      nativeDeviceName: d.nativeName,
      proofs: d.proofs,
      candidateKeys: d.status === 'ambiguous' ? ['matter-front-lock-a', 'matter-front-lock-b'] : [],
      activeMoveId: d.moveId,
      ...(d.requiresOwnerConfirm ? { requiresOwnerConfirm: true } : {}),
      ...(d.needsAttention ? { needsAttention: true } : {}),
      ...(d.haTokens && d.haTokens.length > 0 ? { haTokens: d.haTokens } : {}),
    };
  };

  const preview = (q: URLSearchParams): HouseMovePreview | null => {
    const nativeSourceId = q.get('nativeSourceId') ?? '';
    const native = nativeMap[nativeSourceId];
    if (!native) return null;
    const reqScope = q.get('scope') as HouseMoveScope | null;
    const scope: HouseMoveScope =
      native.sharing === 'takeover' ? 'integration' : reqScope === 'matched' ? 'matched' : 'device';
    const blocks: HouseMoveBlock[] = [];
    if (!native.answering) blocks.push({ code: 'native_source_not_answering' });

    let list: FixtureDevice[];
    let stayingDevices: HouseMoveStayingDevice[] | undefined;
    if (scope === 'matched') {
      const sameInteg = devices.filter((d) => {
        const integ =
          d.haIntegration ?? (d.nativeSourceId ? nativeMap[d.nativeSourceId]?.integration : undefined);
        return integ === native.integration;
      });
      list = [];
      stayingDevices = [];
      for (const d of sameInteg) {
        if (d.status === 'matched' && d.nativeSourceId === nativeSourceId && !d.moveId) {
          list.push(d);
        } else {
          stayingDevices.push({
            deviceId: d.id,
            deviceName: d.name,
            reason: d.moveId
              ? 'moving'
              : d.status === 'matched' && d.nativeSourceId !== nativeSourceId
                ? 'other_source'
                : d.status === 'ambiguous'
                  ? 'ambiguous'
                  : 'unmatched',
          });
        }
      }
      if (list.length === 0) blocks.push({ code: 'no_devices_to_move' });
    } else if (scope === 'integration') {
      list = devices.filter((d) => d.nativeSourceId === nativeSourceId && d.status === 'matched');
    } else {
      list = devices.filter((d) => d.id === q.get('deviceId'));
    }

    const existing = list.find((d) => d.moveId)?.moveId ?? null;
    for (const d of list) {
      if (d.moveId) blocks.push({ code: 'move_already_in_progress', deviceId: d.id, deviceName: d.name });
    }

    const confirmDev = list.find((d) => d.requiresOwnerConfirm);
    const confirmed = Boolean(
      confirmDev &&
        q.get('confirmedHaDeviceId') === confirmDev.id &&
        q.get('confirmedNativeDeviceKey') === (confirmDev.nativeKey ?? confirmDev.id),
    );
    let ownerConfirm: HouseMoveOwnerConfirm | undefined;
    if (confirmDev) {
      ownerConfirm = {
        deviceId: confirmDev.id,
        deviceName: confirmDev.name,
        nativeDeviceKey: confirmDev.nativeKey ?? confirmDev.id,
        nativeDeviceName: confirmDev.nativeName ?? confirmDev.name,
        matchedCoilCount: confirmDev.sampleCoils?.length ?? confirmDev.parts.length,
        sampleCoils: confirmDev.sampleCoils ?? [],
        confirmed,
      };
      if (!confirmed) {
        blocks.push({
          code: 'owner_confirmation_required',
          deviceId: confirmDev.id,
          deviceName: confirmDev.name,
        });
      }
    }

    let handover: HouseMoveGatewayHandover | undefined;
    if (native.integration === 'nibe' && native.sharing === 'takeover' && list.length > 0) {
      const totalReadings = list.reduce(
        (n, d) =>
          n + d.parts.filter((p) => p.readOnly ?? (p.kind === 'sensor' || p.kind === 'binary')).length,
        0,
      );
      const totalSettings = list.reduce(
        (n, d) =>
          n + d.parts.filter((p) => !(p.readOnly ?? (p.kind === 'sensor' || p.kind === 'binary'))).length,
        0,
      );
      handover = {
        kind: 'nibegw',
        gatewayHost: '192.0.2.50',
        boxAddress: '192.0.2.5',
        listenPort: 9999,
        readPort: 9999,
        writePort: 10000,
        previousTarget: q.get('gatewayPreviousTarget')?.trim() || null,
        relayTarget: null,
        relayReadOnly: true,
        liveReadVerified: native.answering,
        checkedReadings: native.answering ? totalReadings : 0,
        totalReadings,
        checkedSettings: native.answering ? totalSettings : 0,
        totalSettings,
      };
    }

    const plans = list.map((d, idx) =>
      idx === 0 && handover ? { ...plan(d, nativeMap), handover } : plan(d, nativeMap),
    );
    return {
      houseId: HOUSE_ID,
      scope,
      haSourceId: HA_SOURCE,
      nativeSourceId,
      nativeIntegration: native.integration,
      sharing: native.sharing,
      moveBack: native.sharing === 'takeover' ? 'needs_home_assistant' : 'until_confirmed',
      canProceed: blocks.length === 0 && list.length > 0,
      blocks,
      devices: plans,
      dependants: dependants(list),
      existingMoveId: existing,
      ...(stayingDevices ? { stayingDevices } : {}),
      ...(ownerConfirm ? { ownerConfirm } : {}),
      ...(handover ? { handover } : {}),
    };
  };

  const proposal = (q: URLSearchParams): HouseHaAutomationsReadResponse => {
    const kindFilter = q.get('kind') ?? 'all';
    const status = q.get('status') ?? 'all';
    const search = (q.get('q') ?? '').trim().toLowerCase();
    const items = haItems.filter(
      (i) =>
        (kindFilter === 'all' || i.kind === kindFilter) &&
        (status === 'all' ||
          i.status === status ||
          (status === 'imported' && i.imported) ||
          (status === 'both_on' && i.imported?.bothOn)) &&
        (!search || i.name.toLowerCase().includes(search)),
    );
    return {
      houseId: HOUSE_ID,
      sources: [
        {
          sourceId: HA_SOURCE,
          name: 'Home Assistant · Thuis',
          connectionId: 'con_ha_thuis',
          haWritable: true,
          readAt: READ_AT,
          hasAdminToken: false,
          adminTokenExpiresAt: null,
        },
      ],
      sourceId: HA_SOURCE,
      hasRead: true,
      readAt: READ_AT,
      haVersion: '2026.11.3',
      readWithAdminToken: true,
      hasAdminToken: false,
      adminTokenExpiresAt: null,
      missingParts: [],
      alarmPanels: alarmPanels.map((p) => ({ ...p })),
      whombatAlarmOn: true,
      counts: summaryCounts(haItems),
      items: items.map(itemSummary),
      nextCursor: null,
      total: items.length,
    };
  };

  const handoffsFor = (item: FixtureHaItem) => {
    for (const m of moves.values()) {
      for (const h of m.haAutomationHandoffs) {
        if (h.haAutomationEntityId !== item.haEntityId) continue;
        h.replacementAutomationId = item.imported?.whombatId ?? null;
        h.replacementOn = item.imported?.enabled === true;
        if (h.status === 'waiting_replacement' && h.replacementOn) h.status = 'offer_turn_off';
        else if (h.status === 'offer_turn_off' && !h.replacementOn) h.status = 'waiting_replacement';
      }
    }
  };

  async function handle(req: Request): Promise<Response | null> {
    if (kind === 'off') return base(req);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method.toUpperCase();
    const body = async (): Promise<Record<string, unknown>> => {
      try {
        return (await req.clone().json()) as Record<string, unknown>;
      } catch {
        return {};
      }
    };
    const h = api.house;

    if (method === 'GET' && matchPath(h['move.matches'].path, path)) {
      const nativeSourceId = url.searchParams.get('nativeSourceId');
      const list = devices
        .filter((d) => !nativeSourceId || d.nativeSourceId === nativeSourceId)
        .map(matchItem);
      return json({ houseId: HOUSE_ID, matches: list });
    }
    if (method === 'GET' && matchPath(h['move.preview'].path, path)) {
      const p = preview(url.searchParams);
      return p
        ? json(p)
        : errJson(404, 'not_found', 'Native integration source not found.', {
            code: 'native_instance_not_found',
          });
    }
    if (method === 'GET' && matchPath(h['move.list'].path, path)) {
      const activeOnly = url.searchParams.get('activeOnly') === 'true';
      const list = [...moves.values()]
        .filter(
          (m) => !activeOnly || m.state === 'prepared' || m.state === 'switched' || m.state === 'checked',
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return json({ houseId: HOUSE_ID, moves: list });
    }
    const getMatch = method === 'GET' ? matchPath(h['move.get'].path, path) : null;
    if (getMatch) {
      const m = moves.get(getMatch.moveId ?? '');
      return m ? json({ move: m }) : errJson(404, 'not_found', 'Move not found', { code: 'move_not_found' });
    }
    if (method === 'POST' && matchPath(h['move.prepare'].path, path)) {
      const b = await body();
      const q = new URLSearchParams({
        nativeSourceId: String(b.nativeSourceId ?? ''),
        ...(b.scope ? { scope: String(b.scope) } : {}),
        ...(b.deviceId ? { deviceId: String(b.deviceId) } : {}),
        ...(typeof b.confirmedHaDeviceId === 'string' && b.confirmedHaDeviceId
          ? { confirmedHaDeviceId: b.confirmedHaDeviceId }
          : {}),
        ...(typeof b.confirmedNativeDeviceKey === 'string' && b.confirmedNativeDeviceKey
          ? { confirmedNativeDeviceKey: b.confirmedNativeDeviceKey }
          : {}),
        ...(typeof b.gatewayPreviousTarget === 'string' && b.gatewayPreviousTarget.trim()
          ? { gatewayPreviousTarget: b.gatewayPreviousTarget.trim() }
          : {}),
      });
      const p = preview(q);
      if (!p) return errJson(404, 'not_found', 'Not found', { code: 'native_instance_not_found' });
      const [first] = p.blocks;
      if (first) return errJson(409, 'conflict', 'Blocked', { code: first.code, blocks: p.blocks });
      const id = `hmv_fx_new_${++seq}`;
      const list = devices.filter((d) => p.devices.some((x) => x.deviceId === d.id));
      for (const d of list) d.moveId = id;
      const m = {
        ...recordFor(id, list, p.scope, p.nativeSourceId, p.handover ?? undefined),
        createdAt: now(),
        updatedAt: now(),
      };
      moves.set(id, m);
      return json({ move: m }, 201);
    }
    for (const step of ['switch', 'check', 'confirm', 'rollback'] as const) {
      const hit = method === 'POST' ? matchPath(h[`move.${step}`].path, path) : null;
      if (!hit) continue;
      const m = moves.get(hit.moveId ?? '');
      if (!m) return errJson(404, 'not_found', 'Move not found', { code: 'move_not_found' });
      const at = now();
      const wrong = () =>
        errJson(409, 'conflict', 'Wrong step', { code: 'move_invalid_state', state: m.state });
      if (step === 'switch') {
        if (m.state !== 'prepared') return wrong();
        m.state = 'switched';
        m.switchedAt = at;
        m.rewrittenAutomationIds = m.dependants.whombatAutomations.map((a) => a.automationId);
      } else if (step === 'check') {
        if (m.state !== 'switched' && m.state !== 'checked') return wrong();
        m.state = 'checked';
        m.checkedAt = at;
        m.checkResult = {
          checkedAt: at,
          nativeAnswering: true,
          devices: m.devices.map((d) => {
            const readings = d.matchedCapabilities.filter(
              (c) => c.kind === 'sensor' || c.kind === 'binary' || c.kind === 'energy',
            ).length;
            const settings = d.matchedCapabilities.length - readings;
            const total = d.matchedCapabilities.length + d.unmatchedNativeCapabilities.length;
            return {
              deviceId: d.deviceId,
              name: d.deviceName,
              available: true,
              liveCapabilities: total,
              totalCapabilities: total,
              liveReadings: readings,
              totalReadings: readings,
              liveSettings: settings,
              totalSettings: settings,
              lastChanged: at,
            };
          }),
        };
      } else if (step === 'confirm') {
        if (m.state !== 'checked') return wrong();
        m.state = 'confirmed';
        m.confirmedAt = at;
        m.canRollback = false;
        for (let i = devices.length - 1; i >= 0; i--) {
          if (m.deviceIds.includes(devices[i]?.id ?? '')) devices.splice(i, 1);
        }
      } else {
        if (m.state === 'confirmed') {
          return errJson(409, 'conflict', 'Confirmed', { code: 'move_already_confirmed' });
        }
        m.state = 'rolled_back';
        m.rolledBackAt = at;
        m.canRollback = false;
        for (const d of devices) if (d.moveId === m.id) d.moveId = null;
      }
      m.updatedAt = at;
      return json({ move: m });
    }

    if (method === 'GET' && matchPath(h['haAutomations.read'].path, path)) {
      return json(proposal(url.searchParams));
    }
    if (method === 'GET' && matchPath(h['haAutomations.detail'].path, path)) {
      const item = haItems.find(
        (i) => i.haEntityId === url.searchParams.get('haEntityId') && i.kind === url.searchParams.get('kind'),
      );
      if (!item) return errJson(404, 'not_found', 'Not found', { code: 'import_not_found' });
      return json({
        houseId: HOUSE_ID,
        sourceId: HA_SOURCE,
        haWritable: true,
        readAt: READ_AT,
        readWithAdminToken: true,
        hasAdminToken: false,
        item: itemDetail(item),
      });
    }
    if (method === 'POST' && matchPath(h['haAutomations.refresh'].path, path)) {
      return json({
        sourceId: HA_SOURCE,
        readAt: now(),
        haVersion: '2026.11.3',
        readWithAdminToken: true,
        hasAdminToken: false,
        adminTokenExpiresAt: null,
        haWritable: true,
        missingParts: [],
        counts: summaryCounts(haItems),
      });
    }
    if (method === 'POST' && matchPath(h['haAutomations.import'].path, path)) {
      const b = await body();
      const picks = Array.isArray(b.items) ? (b.items as { kind: string; haEntityId: string }[]) : [];
      const imported: HouseHaImportRecord[] = [];
      for (const pick of picks) {
        const item = haItems.find((i) => i.kind === pick.kind && i.haEntityId === pick.haEntityId);
        if (!item) return errJson(404, 'not_found', 'Not found', { code: 'import_not_found' });
        if (item.status === 'stays_in_ha') return errJson(409, 'conflict', 'Stays', { code: 'not_movable' });
        const deps = b.includeDependencies === false ? [] : item.dependencies;
        for (const dep of deps) {
          const d = haItems.find((i) => i.haEntityId === dep.haEntityId);
          if (d && !d.imported) {
            d.imported = importRecord(d, ++seq, false);
            dep.imported = true;
            imported.push(d.imported);
          }
        }
        if (!item.imported) {
          item.imported = importRecord(item, ++seq, false);
          imported.push(item.imported);
        }
      }
      return json({ sourceId: HA_SOURCE, imported, skipped: [], counts: summaryCounts(haItems) });
    }
    if (method === 'POST' && matchPath(h['haAutomations.setEnabled'].path, path)) {
      const b = await body();
      const item = haItems.find((i) => i.imported?.whombatId === b.whombatId);
      if (!item?.imported) return errJson(404, 'not_found', 'Not found', { code: 'import_not_found' });
      const rec = item.imported;
      if (item.kind !== 'automation' && b.enabled !== true) {
        return errJson(400, 'bad_request', 'Invalid target', { code: 'invalid_target' });
      }
      rec.enabled = b.enabled === true;
      rec.bothOn = rec.enabled && rec.haStillEnabled;
      rec.bothOnSince = rec.bothOn ? now() : null;
      rec.updatedAt = now();
      handoffsFor(item);
      return json({
        record: rec,
        bothOn: rec.bothOn,
        offerSwitchOffHa: rec.bothOn,
        haWritable: true,
        replacementEventEmitted: true,
        nothingRunsIt: !rec.enabled && !rec.haStillEnabled && item.kind === 'automation',
      });
    }
    if (method === 'POST' && matchPath(h['haAutomations.switchOffHa'].path, path)) {
      const b = await body();
      const item = haItems.find((i) => i.imported?.whombatId === b.whombatId);
      if (!item?.imported) return errJson(404, 'not_found', 'Not found', { code: 'import_not_found' });
      const rec = item.imported;
      if (!rec.enabled) return errJson(409, 'conflict', 'Off', { code: 'replacement_off' });
      const manual = b.confirmManual === true;
      rec.haStillEnabled = false;
      rec.bothOn = false;
      rec.bothOnSince = null;
      rec.haSwitchedOffAt = now();
      item.haEnabled = false;
      for (const m of moves.values()) {
        for (const hd of m.haAutomationHandoffs) {
          if (hd.haAutomationEntityId === item.haEntityId) {
            hd.status = manual ? 'manual_done' : 'turned_off';
            hd.turnedOffAt = now();
          }
        }
      }
      return json({
        record: rec,
        outcome: manual ? 'manual_confirmed' : 'switched_off',
        bothOn: false,
        nothingRunsIt: false,
      });
    }
    if (method === 'POST' && matchPath(h['haAutomations.alarmPanel'].path, path)) {
      const b = await body();
      const panel = alarmPanels.find((p) => p.entityId === b.entityId);
      if (!panel) return errJson(404, 'not_found', 'Not found', { code: 'panel_not_found' });
      panel.usesWhombatAlarm = b.usesWhombatAlarm === true;
      return json({ sourceId: HA_SOURCE, alarmPanels: alarmPanels.map((p) => ({ ...p })), updated: 1 });
    }
    if (method === 'POST' && matchPath(h['haAutomations.remove'].path, path)) {
      const b = await body();
      const item = haItems.find((i) => i.imported?.whombatId === b.whombatId);
      if (!item?.imported) return errJson(404, 'not_found', 'Not found', { code: 'import_not_found' });
      if (item.kind === 'automation' && item.imported.enabled)
        return errJson(409, 'conflict', 'On', { code: 'still_on' });
      const id = item.imported.whombatId;
      item.imported = null;
      return json({ removed: true, whombatId: id });
    }
    if (method === 'POST' && matchPath(h['devices.set'].path, path)) {
      // Placing or marking a device lets an automation that stayed for it come over, as the box reads it again.
      const b = await body();
      for (const item of haItems) {
        const fix = item.fixedBy;
        if (!fix || fix.deviceId !== b.deviceId || item.status !== 'stays_in_ha') continue;
        const placed = b.placement === 'room' && typeof b.roomId === 'string';
        const marked = b.deviceClass === 'everyday';
        if ((fix.when === 'placed' && (placed || marked)) || (fix.when === 'marked' && marked)) {
          item.status = 'can_move';
          item.reasons = [];
        }
      }
    }
    if (method === 'PUT' && matchPath(h['rooms.set'].path, path)) {
      const b = await body();
      const addedIds = Array.isArray(b.addNativeInstanceIds) ? (b.addNativeInstanceIds as string[]) : [];
      const res = await base(req);
      if (!res?.ok || addedIds.length === 0) return res;
      const saved = (await res.json()) as HouseRoomsSetResponse;
      for (const src of saved.sources) {
        if (src.engine !== 'native' || !src.nativeIntegration) continue;
        if (!nativeMap[src.id]) {
          nativeMap[src.id] = {
            sourceId: src.id,
            integration: src.nativeIntegration,
            sharing:
              src.nativeIntegration === 'nibe' || src.nativeIntegration === 'zwave' ? 'takeover' : 'shared',
            answering: src.answering,
          };
          // Pair unmatched HA devices of the same integration with the newly connected hub so take-over previews them.
          for (const d of devices) {
            if (d.status === 'unmatched' && !d.moveId && d.haIntegration === src.nativeIntegration) {
              d.nativeSourceId = src.id;
              d.status = 'matched';
              d.nativeKey = `${src.nativeIntegration}-${d.id}`;
              d.nativeName = d.name;
              d.proofs = [{ kind: 'zigbee_ieee', value: '00:17:88:01:09:ff:00:01' }];
              if (d.parts.length === 0) d.parts = [{ name: 'Light', kind: 'light' }];
            }
          }
        }
      }
      return json(saved);
    }
    return base(req);
  }

  return { handle };
}
