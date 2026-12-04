/**
 * A made-up world for the house's own integrations (web fixture mode, the phone's demo, tests and the visual check).
 * It wraps the House fixture world (`../house/fixtures`): native sources join its settings and device lists. Example
 * addresses only (`192.0.2.0/24`), made-up names, nothing real.
 */
import {
  type HouseIntegrationId,
  type HouseNativeFound,
  type HouseNativeInstancePatch,
  type HouseNativeInstanceSummary,
  type HouseNativeIntegrationSummary,
  type HousePreviewNativeSource,
  type HousePreviewResponse,
  type HousePreviewRoom,
  type HouseRoomsSetResponse,
  type HouseSettingsDeviceItem,
  type HouseSettingsResponse,
  type HouseSetupAnswer,
  type HouseSetupResponse,
  type HouseSetupStep,
  type HouseSetupTurn,
  type HouseSourceSummary,
  isStrictIpv4,
} from '@whombat/core';
import { api, matchPath } from '@whombat/core/contracts';
import { removeAsksDevice } from './index';

/**
 * `seeded`: integrations set up and found; `starting`: the house service answers “starting” a few times first;
 * `restored`: the seeded house as it came back from a backup file, held until the owner starts it.
 */
export type HouseNativeFixtureKind = 'off' | 'seeded' | 'starting' | 'restored';
export const HOUSE_NATIVE_FIXTURE_KEY = 'whombat:fixture-house-native';

const SINGLE: ReadonlySet<HouseIntegrationId> = new Set(['matter', 'zigbee', 'zwave']);
const ALL: readonly HouseIntegrationId[] = [
  'hue',
  'shelly',
  'homewizard',
  'esphome',
  'knx',
  'nibe',
  'sonos',
  'motionblinds',
  'doorbird',
  'matter',
  'zigbee',
  'zwave',
];

function integrations(): HouseNativeIntegrationSummary[] {
  return ALL.map((id) => ({
    id,
    sharing: id === 'nibe' || SINGLE.has(id) ? 'takeover' : 'shared',
    textKeys: [],
    canDiscover: id !== 'nibe' && id !== 'knx',
    single: SINGLE.has(id),
  }));
}

interface FixtureDevice {
  id: string;
  name: string;
  roomId: string | null;
  primary: HouseSettingsDeviceItem['primaryKinds'];
  /** What the integration answers when the owner removes it. */
  remove: { outcome: 'unpaired' | 'forgotten' | 'refused' | 'not_confirmed'; detail: string | null };
}

interface FixtureInstance extends HouseNativeInstanceSummary {
  host: string | null;
  devices: FixtureDevice[];
}

const UNPAIRED = { outcome: 'unpaired', detail: null } as const;
const FORGOTTEN = { outcome: 'forgotten', detail: null } as const;

function seededInstances(): FixtureInstance[] {
  const base = { enabled: true, downSince: null, reason: null };
  return [
    {
      ...base,
      id: 'hin_fx_matter',
      integration: 'matter',
      title: 'Matter',
      uniqueKey: 'matter-fabric-thuis',
      answering: true,
      deviceCount: 3,
      sourceId: 'hsr_fx_matter',
      host: null,
      devices: [
        {
          id: 'hdv_fx_espresso',
          name: 'Espresso plug',
          roomId: 'hrm_keuken',
          primary: ['switch', 'sensor'],
          remove: UNPAIRED,
        },
        {
          id: 'hdv_fx_hallmotion',
          name: 'Hall motion',
          roomId: 'hrm_entree',
          primary: ['binary'],
          remove: FORGOTTEN,
        },
        {
          id: 'hdv_fx_frontlock',
          name: 'Front door lock',
          roomId: 'hrm_entree',
          primary: ['lock'],
          remove: {
            outcome: 'refused',
            detail: 'This lock is shared from another home app. Remove it there.',
          },
        },
      ],
    },
    {
      ...base,
      id: 'hin_fx_zwave',
      integration: 'zwave',
      title: 'Z-Wave',
      uniqueKey: 'zwave-home-0xe1f2',
      answering: true,
      deviceCount: 2,
      sourceId: 'hsr_fx_zwave',
      host: null,
      devices: [
        {
          id: 'hdv_fx_bathfloor',
          name: 'Bathroom floor',
          roomId: null,
          primary: ['climate'],
          remove: UNPAIRED,
        },
        {
          id: 'hdv_fx_gardenvalve',
          name: 'Garden valve',
          roomId: 'hrm_tuinhuis',
          primary: ['switch'],
          // Nobody pressed its button while Z-Wave waited (the integration's own English).
          remove: {
            outcome: 'refused',
            detail:
              'Put the device into exclusion mode while removing it, or disconnect it so it can be forgotten',
          },
        },
      ],
    },
    {
      ...base,
      id: 'hin_fx_hue',
      integration: 'hue',
      title: 'Hue Bridge',
      uniqueKey: 'hue-001788fffe0a0b0c',
      answering: true,
      deviceCount: 4,
      sourceId: 'hsr_fx_hue',
      host: '192.0.2.20',
      devices: [
        { id: 'hdv_fx_bank', name: 'Bank', roomId: 'hrm_woonkamer', primary: ['light'], remove: FORGOTTEN },
        {
          id: 'hdv_fx_eettafel',
          name: 'Eettafel',
          roomId: 'hrm_woonkamer',
          primary: ['light'],
          remove: FORGOTTEN,
        },
        {
          id: 'hdv_fx_spots',
          name: 'Keuken spots',
          roomId: 'hrm_keuken',
          primary: ['light'],
          remove: FORGOTTEN,
        },
        { id: 'hdv_fx_tap', name: 'Hall switch', roomId: null, primary: ['button'], remove: FORGOTTEN },
      ],
    },
    {
      ...base,
      id: 'hin_fx_shelly',
      integration: 'shelly',
      title: 'Shelly Pro 2PM',
      uniqueKey: 'shellypro2pm-a8032ab1c2d3',
      answering: false,
      downSince: '2026-12-03T17:31:00.000Z',
      reason: 'auth_revoked',
      deviceCount: 1,
      sourceId: 'hsr_fx_shelly',
      host: '192.0.2.31',
      devices: [
        {
          id: 'hdv_fx_garagedoor',
          name: 'Garage door',
          roomId: 'hrm_garage',
          primary: ['switch'],
          remove: FORGOTTEN,
        },
      ],
    },
    {
      ...base,
      id: 'hin_fx_doorbird',
      integration: 'doorbird',
      title: 'Front door station',
      uniqueKey: 'doorbird-1ccae3a1b2c3',
      answering: false,
      downSince: '2026-12-03T21:40:00.000Z',
      reason: 'unreachable',
      deviceCount: 1,
      sourceId: 'hsr_fx_doorbird',
      host: '192.0.2.44',
      devices: [
        {
          id: 'hdv_fx_doorbell',
          name: 'Front door',
          roomId: 'hrm_entree',
          primary: ['button'],
          remove: FORGOTTEN,
        },
      ],
    },
    {
      ...base,
      id: 'hin_fx_nibe',
      integration: 'nibe',
      title: 'Nibe F1145',
      uniqueKey: 'nibe:nibegw:192.0.2.50',
      answering: true,
      deviceCount: 1,
      sourceId: 'hsr_fx_nibe',
      host: '192.0.2.50',
      protocol: 'nibegw',
      gatewayHost: '192.0.2.50',
      relay: null,
      relayStatus: null,
      devices: [
        {
          id: 'hdv_fx_nibe_pump',
          name: 'Nibe F1145',
          roomId: 'hrm_garage',
          primary: ['sensor', 'button'],
          remove: FORGOTTEN,
        },
      ],
    },
  ];
}

function seededFound(): HouseNativeFound[] {
  return [
    {
      integration: 'hue',
      key: 'hue-001788fffe0d0e0f',
      name: 'Hue Bridge',
      model: 'BSB002',
      host: '192.0.2.21',
      port: 443,
      alreadySetUp: false,
    },
    {
      integration: 'homewizard',
      key: 'hwe-p1-5c2faf0a1b2c',
      name: 'P1 Meter',
      model: 'HWE-P1',
      host: '192.0.2.42',
      port: 80,
      alreadySetUp: false,
    },
    {
      integration: 'zigbee',
      key: 'usb-zigbee-coordinator-0001',
      name: 'Zigbee USB stick',
      model: 'CC2652P',
      host: null,
      port: null,
      alreadySetUp: false,
    },
    {
      integration: 'shelly',
      key: 'shellypro2pm-a8032ab1c2d3',
      name: 'Shelly Pro 2PM',
      model: 'SPSW-202XE16EU',
      host: '192.0.2.31',
      port: 80,
      alreadySetUp: true,
    },
  ];
}

/** The steps each made-up setup walks through; a step's answer moves to the next one. */
function script(
  integration: HouseIntegrationId,
  purpose: 'new' | 'add',
  found: HouseNativeFound | null,
): HouseSetupStep[] {
  const host = found?.host ?? undefined;
  switch (integration) {
    case 'hue':
      return [
        {
          kind: 'form',
          stepKey: 'hue.enter_host',
          fields: [
            {
              key: 'host',
              kind: 'host',
              labelKey: 'hue.host',
              hintKey: 'hue.host_hint',
              optional: false,
              ...(host ? { value: host } : {}),
            },
          ],
        },
        { kind: 'press_button', stepKey: 'hue.press_link', seconds: 30 },
      ];
    case 'shelly':
      return [
        {
          kind: 'form',
          stepKey: 'shelly.connect',
          fields: [
            {
              key: 'host',
              kind: 'host',
              labelKey: 'shelly.host',
              hintKey: 'shelly.host_hint',
              optional: false,
              ...(host ? { value: host } : {}),
            },
          ],
        },
        {
          kind: 'form',
          stepKey: 'shelly.auth',
          fields: [
            {
              key: 'password',
              kind: 'secret',
              labelKey: 'shelly.password',
              hintKey: 'shelly.password_hint',
              optional: false,
            },
          ],
        },
      ];
    case 'knx':
      return [
        {
          kind: 'form',
          stepKey: 'knx.interface',
          fields: [
            {
              key: 'mode',
              kind: 'select',
              labelKey: 'knx.interface.mode',
              optional: false,
              options: ['tunnel_udp', 'tunnel_tcp', 'routing'],
              value: 'tunnel_udp',
            },
            {
              key: 'host',
              kind: 'host',
              labelKey: 'knx.interface.host',
              hintKey: 'knx.interface.host_hint',
              optional: false,
            },
            {
              key: 'client_address',
              kind: 'text',
              labelKey: 'knx.interface.client_address',
              hintKey: 'knx.interface.client_address_hint',
              optional: true,
            },
          ],
        },
        {
          kind: 'file',
          stepKey: 'knx.import_file',
          accept: ['.knxproj', '.xml', '.csv'],
          maxBytes: 64 * 1024 * 1024,
        },
        {
          kind: 'choose',
          stepKey: 'knx.choose_devices',
          choices: [
            ['1/1/1', 'Keuken spots'],
            ['1/1/2', 'Eettafel'],
            ['1/2/1', 'Woonkamer dimmer'],
            ['2/1/1', 'Rolluik woonkamer'],
            ['2/1/2', 'Rolluik slaapkamer'],
            ['3/1/1', 'Vloerverwarming badkamer'],
          ].map(([key, name]) => ({ key: key as string, name: name as string, chosen: true })),
        },
      ];
    case 'nibe':
      return [
        {
          kind: 'form',
          stepKey: 'nibe.connection',
          fields: [
            {
              key: 'transport',
              kind: 'select',
              labelKey: 'nibe.connection.transport',
              hintKey: 'nibe.connection.transport_hint',
              optional: false,
              options: ['nibegw', 'modbus_tcp'],
              value: 'nibegw',
            },
            {
              key: 'host',
              kind: 'host',
              labelKey: 'nibe.connection.host',
              hintKey: 'nibe.connection.host_hint',
              optional: false,
            },
          ],
        },
        {
          kind: 'form',
          stepKey: 'nibe.point_gateway',
          fields: [
            {
              key: 'box_address',
              kind: 'text',
              labelKey: 'nibe.point_gateway.box_address',
              hintKey: 'nibe.point_gateway.box_address_hint',
              optional: true,
              readOnly: true,
              value: '192.0.2.5',
            },
            {
              key: 'listen_port',
              kind: 'number',
              labelKey: 'nibe.point_gateway.listen_port',
              hintKey: 'nibe.point_gateway.listen_port_hint',
              optional: true,
              readOnly: true,
              value: 9999,
            },
          ],
        },
      ];
    case 'matter':
      return [
        {
          kind: 'form',
          stepKey: 'matter.pairing_code',
          fields: [
            {
              key: 'code',
              kind: 'text',
              labelKey: 'matter.pairing_code.label',
              hintKey: 'matter.pairing_code.hint',
              optional: false,
            },
          ],
        },
      ];
    case 'zwave':
      return purpose === 'add'
        ? [
            {
              kind: 'form',
              stepKey: 'zwave.step.device_action',
              fields: [
                {
                  key: 'action',
                  kind: 'select',
                  labelKey: 'zwave.field.device_action',
                  optional: false,
                  options: ['include', 'exclude'],
                  value: 'include',
                },
              ],
            },
            { kind: 'pairing_window', stepKey: 'zwave.step.include_window', seconds: 60 },
            { kind: 'pin', stepKey: 'zwave.step.s2_pin', length: 5 },
          ]
        : [
            {
              kind: 'form',
              stepKey: 'zwave.step.connect',
              fields: [
                {
                  key: 'target',
                  kind: 'text',
                  labelKey: 'zwave.field.target',
                  hintKey: 'zwave.field.target_hint',
                  optional: false,
                },
              ],
            },
          ];
    case 'zigbee':
      return [
        {
          kind: 'form',
          stepKey: 'zigbee.choose_setup_mode',
          fields: [
            {
              key: 'mode',
              kind: 'select',
              labelKey: 'zigbee.choose_setup_mode.mode',
              optional: false,
              options: ['backup', 'new'],
              value: 'new',
            },
            {
              key: 'include_database',
              kind: 'toggle',
              labelKey: 'zigbee.choose_setup_mode.include_database',
              hintKey: 'zigbee.choose_setup_mode.include_database_hint',
              optional: true,
            },
          ],
        },
      ];
    case 'homewizard':
      return [{ kind: 'press_button', stepKey: 'homewizard.press_button', seconds: 30 }];
    case 'sonos':
      return [
        {
          kind: 'choose',
          stepKey: 'sonos.confirm_speakers',
          choices: [
            { key: 'RINCON_A', name: 'Woonkamer', chosen: true },
            { key: 'RINCON_B', name: 'Keuken', chosen: true },
          ],
        },
      ];
    case 'esphome':
      return [
        {
          kind: 'form',
          stepKey: 'esphome.connect',
          fields: [
            {
              key: 'host',
              kind: 'host',
              labelKey: 'esphome.connect.host',
              hintKey: 'esphome.connect.host_hint',
              optional: false,
              ...(host ? { value: host } : {}),
            },
            {
              key: 'encryption_key',
              kind: 'secret',
              labelKey: 'esphome.connect.encryption_key',
              hintKey: 'esphome.connect.encryption_key_hint',
              optional: true,
            },
          ],
        },
      ];
    case 'motionblinds':
      return [
        {
          kind: 'form',
          stepKey: 'motionblinds.connect',
          fields: [
            {
              key: 'host',
              kind: 'host',
              labelKey: 'motionblinds.field.host',
              hintKey: 'motionblinds.field.host_hint',
              optional: false,
            },
            {
              key: 'key',
              kind: 'secret',
              labelKey: 'motionblinds.field.key',
              hintKey: 'motionblinds.field.key_hint',
              optional: false,
            },
          ],
        },
      ];
    case 'doorbird':
      return [
        {
          kind: 'form',
          stepKey: 'doorbird.credentials',
          fields: [
            {
              key: 'host',
              kind: 'host',
              labelKey: 'doorbird.host',
              hintKey: 'doorbird.host_hint',
              optional: false,
            },
            {
              key: 'username',
              kind: 'text',
              labelKey: 'doorbird.username',
              hintKey: 'doorbird.username_hint',
              optional: false,
            },
            {
              key: 'password',
              kind: 'secret',
              labelKey: 'doorbird.password',
              hintKey: 'doorbird.password_hint',
              optional: false,
            },
          ],
        },
      ];
  }
}

const TITLES: Record<HouseIntegrationId, string> = {
  hue: 'Hue Bridge',
  shelly: 'Shelly',
  homewizard: 'P1 Meter',
  esphome: 'ESPHome device',
  knx: 'KNX',
  nibe: 'Nibe heat pump',
  sonos: 'Sonos',
  motionblinds: 'Motion Blinds bridge',
  doorbird: 'Door station',
  matter: 'Matter',
  zigbee: 'Zigbee',
  zwave: 'Z-Wave',
};

interface FixtureSetup {
  integration: HouseIntegrationId;
  purpose: 'new' | 'add';
  found: HouseNativeFound | null;
  steps: HouseSetupStep[];
  at: number;
  /** Set while the repair question is open: the instance that gets the new details. */
  repairOf: string | null;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>): Response {
  return json({ error: { code, message, ...(details ? { details } : {}) } }, status);
}

const ROOM_NAMES: Record<string, string> = {
  hrm_woonkamer: 'Woonkamer',
  hrm_keuken: 'Keuken',
  hrm_entree: 'Entree',
  hrm_garage: 'Garage',
  hrm_tuinhuis: 'Tuinhuis',
};

export interface HouseNativeFixtureOptions {
  kind?: HouseNativeFixtureKind;
  /** How many times the house service answers “starting” before it answers (kind `starting`). */
  startingAnswers?: number;
  /** How long a pairing window or a button wait takes before it answers (ms); the visual check uses 0. */
  waitMs?: number;
  /** Whether `seeded` starts with pre-existing native instances (`seeded`, default) or none (`none`). */
  initialInstances?: 'seeded' | 'none';
}

/** Creates the made-up native world; `base` answers everything else (the House fixture world). */
export function createHouseNativeFixtureWorld(
  options: HouseNativeFixtureOptions = {},
  base: (req: Request) => Promise<Response | null> = async () => null,
) {
  const kind = options.kind ?? 'off';
  const waitMs = options.waitMs ?? 1500;
  let starting = kind === 'starting' ? (options.startingAnswers ?? 3) : 0;
  // `starting` is a fresh box: nothing set up yet.
  let instances =
    kind === 'restored' || (kind === 'seeded' && options.initialInstances !== 'none')
      ? seededInstances()
      : [];
  let heldSince: string | null = kind === 'restored' ? '2026-06-12T08:30:00.000Z' : null;
  const found = kind === 'off' ? [] : seededFound();
  const setups = new Map<string, FixtureSetup>();
  let seq = 0;

  const nativeSources = (): HouseSourceSummary[] =>
    instances
      .filter((i) => i.sourceId)
      .map((i) => ({
        id: i.sourceId as string,
        engine: 'native',
        connectionId: null,
        nativeInstanceId: i.id,
        nativeIntegration: i.integration,
        name: i.title,
        readOnly: false,
        answering: i.answering,
        downSince: i.downSince,
        deviceCount: i.devices.length,
        roomCount: new Set(i.devices.map((d) => d.roomId).filter(Boolean)).size,
        temperatureUnit: 'C',
      })) as HouseSourceSummary[];

  const deviceItem = (inst: FixtureInstance, d: FixtureDevice): HouseSettingsDeviceItem => ({
    id: d.id,
    name: d.name,
    nameKey: null,
    nameNumber: null,
    placement: d.roomId ? 'room' : 'unplaced',
    roomId: d.roomId,
    deviceClass: 'everyday',
    ownerSetClass: false,
    needsClass: false,
    hidden: false,
    available: inst.answering,
    ambiguous: false,
    unregistered: false,
    gone: false,
    missingSince: null,
    climateLimits: null,
    engine: 'native',
    sourceId: inst.sourceId as string,
    capabilityCount: d.primary.length,
    primaryKinds: d.primary,
    pairedContactId: null,
  });

  const summary = (i: FixtureInstance): HouseNativeInstanceSummary => {
    const { host: _host, devices, ...rest } = i;
    return { ...rest, deviceCount: devices.length };
  };

  const startTurn = (id: string, s: FixtureSetup): HouseSetupTurn => {
    const step = s.steps[s.at];
    if (step) return { kind: 'step', setupId: id, step };
    return finish(id, s);
  };

  const finish = (id: string, s: FixtureSetup): HouseSetupTurn => {
    setups.delete(id);
    if (s.repairOf) {
      const inst = instances.find((i) => i.id === s.repairOf);
      if (inst) {
        inst.answering = true;
        inst.downSince = null;
        inst.reason = null;
        return { kind: 'done', setupId: id, instanceId: inst.id, title: inst.title };
      }
    }
    if (s.purpose === 'add') {
      const inst = instances.find((i) => i.integration === s.integration);
      if (inst) {
        const name = s.integration === 'zwave' ? 'Back door lock' : 'Kitchen plug';
        inst.devices.push({
          id: `hdv_fx_added_${++seq}`,
          name,
          roomId: null,
          primary: ['switch'],
          remove: UNPAIRED,
        });
        return { kind: 'done', setupId: id, instanceId: inst.id, title: name };
      }
    }
    const instanceId = `hin_fx_new_${++seq}`;
    const initialDevices: FixtureDevice[] =
      s.integration === 'hue'
        ? [
            {
              id: `hdv_fx_hue_${seq}_1`,
              name: 'Reading lamp',
              roomId: 'hrm_woonkamer',
              primary: ['light'],
              remove: FORGOTTEN,
            },
            {
              id: `hdv_fx_hue_${seq}_2`,
              name: 'Kitchen pendant',
              roomId: 'hrm_keuken',
              primary: ['light'],
              remove: FORGOTTEN,
            },
          ]
        : [];
    instances = [
      ...instances,
      {
        id: instanceId,
        integration: s.integration,
        title: s.found?.name ?? TITLES[s.integration],
        uniqueKey: s.found?.key ?? `${s.integration}-${seq}`,
        enabled: true,
        answering: true,
        downSince: null,
        reason: null,
        deviceCount: initialDevices.length,
        sourceId: null,
        host: s.found?.host ?? null,
        devices: initialDevices,
      },
    ];
    const f = found.find((x) => x.key === s.found?.key);
    if (f) f.alreadySetUp = true;
    return { kind: 'done', setupId: id, instanceId, title: s.found?.name ?? TITLES[s.integration] };
  };

  const answerTurn = async (
    id: string,
    s: FixtureSetup,
    answer: HouseSetupAnswer,
  ): Promise<HouseSetupTurn> => {
    const step = s.steps[s.at];
    if (s.repairOf && answer.kind === 'confirm') {
      if (!answer.confirmed) {
        setups.delete(id);
        return { kind: 'error', setupId: id, errorCode: 'already_set_up', detail: null, step: null };
      }
      return finish(id, s);
    }
    if (!step) return finish(id, s);
    if (step.kind === 'form' && s.integration === 'matter') {
      const code = answer.kind === 'form' ? String(answer.values.code ?? '') : '';
      if (/^0+$/.test(code.replace(/\D/g, ''))) {
        return {
          kind: 'error',
          setupId: id,
          errorCode: 'wrong_code',
          hintKey: 'matter.pairing_code.hint',
          detail: null,
          step,
        };
      }
    }
    if ((step.kind === 'pairing_window' || step.kind === 'press_button') && waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    s.at += 1;
    // Setting up a thing that is already set up asks whether to set it up again (same hub, new details).
    const again = instances.find((i) => i.integration === s.integration && i.uniqueKey === s.found?.key);
    if (s.at >= s.steps.length && again && s.purpose === 'new') {
      s.repairOf = again.id;
      return {
        kind: 'step',
        setupId: id,
        step: { kind: 'confirm', stepKey: 'house.repair_confirm', title: again.title, instanceId: again.id },
      };
    }
    return startTurn(id, s);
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

    if (method === 'GET' && matchPath(h['native.found'].path, path)) {
      if (starting > 0) {
        starting -= 1;
        return errJson(409, 'conflict', 'Starting', { code: 'house_service_starting' });
      }
      return json({ found, integrations: integrations() });
    }
    if (method === 'GET' && matchPath(h['native.instances'].path, path)) {
      // Like the box: the list doesn't start the house service, it says it isn't running yet.
      return json({
        ready: starting === 0,
        paused: heldSince !== null,
        storeVersion: 1,
        storeFloor: 1,
        localAddress: '192.0.2.5',
        integrations: integrations(),
        instances: instances.map(summary),
        heldSince,
      });
    }
    if (method === 'POST' && matchPath(h['native.release'].path, path)) {
      const released = heldSince !== null;
      heldSince = null;
      return json({ released });
    }
    if (method === 'POST' && matchPath(h['native.setupBegin'].path, path)) {
      const b = await body();
      const integration = b.integration as HouseIntegrationId;
      const f = (b.found as HouseNativeFound | null | undefined) ?? null;
      const running = SINGLE.has(integration) && instances.some((i) => i.integration === integration);
      const purpose = running ? 'add' : 'new';
      const id = `hst_fx_${++seq}`;
      const s: FixtureSetup = {
        integration,
        purpose,
        found: f,
        steps: script(integration, purpose, f),
        at: 0,
        repairOf: null,
      };
      setups.set(id, s);
      return json(startTurn(id, s));
    }
    if (method === 'POST' && matchPath(h['native.setupContinue'].path, path)) {
      const b = await body();
      const id = String(b.setupId ?? '');
      const s = setups.get(id);
      if (!s) return errJson(404, 'not_found', 'Setup expired', { code: 'setup_not_found' });
      return json(await answerTurn(id, s, b.answer as HouseSetupAnswer));
    }
    if (method === 'POST' && matchPath(h['native.setupCancel'].path, path)) {
      const b = await body();
      setups.delete(String(b.setupId ?? ''));
      return json({ cancelled: true });
    }
    if (method === 'POST' && matchPath(h['native.instanceRemove'].path, path)) {
      const b = await body();
      const before = instances.length;
      instances = instances.filter((i) => i.id !== b.instanceId);
      if (instances.length === before) {
        return errJson(404, 'not_found', 'Not found', { code: 'native_instance_not_found' });
      }
      return json({ removed: true });
    }
    if (method === 'POST' && matchPath(h['native.configure'].path, path)) {
      const b = await body();
      const inst = instances.find((i) => i.id === b.instanceId);
      if (!inst) {
        return errJson(404, 'not_found', 'Not found', { code: 'native_instance_not_found' });
      }
      const patch = b.patch as HouseNativeInstancePatch | undefined;
      if (patch?.kind === 'nibe_relay') {
        if (patch.relay) {
          const host = patch.relay.targetHost.trim();
          if (!isStrictIpv4(host) || host === inst.gatewayHost) {
            return errJson(400, 'bad_request', 'Invalid relay target.', { code: 'invalid_relay_target' });
          }
          inst.relay = { targetHost: host, targetPort: patch.relay.targetPort, readOnly: true };
          inst.relayStatus = { state: 'active' };
        } else {
          inst.relay = null;
          inst.relayStatus = null;
        }
      }
      return json({ instance: summary(inst) });
    }
    if (method === 'POST' && matchPath(h['native.deviceRemove'].path, path)) {
      const b = await body();
      for (const inst of instances) {
        const d = inst.devices.find((x) => x.id === b.deviceId);
        if (!d) continue;
        // Like Z-Wave: the integration waits for the device's own button.
        if (removeAsksDevice(inst.integration) && waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
        const removed = d.remove.outcome === 'unpaired' || d.remove.outcome === 'forgotten';
        if (removed) inst.devices = inst.devices.filter((x) => x !== d);
        return json({ removed, ...d.remove });
      }
      return errJson(404, 'not_found', 'Device not found');
    }
    if (method === 'GET' && matchPath(h.devices.path, path)) {
      const sourceId = url.searchParams.get('sourceId');
      const inst = sourceId ? instances.find((i) => i.sourceId === sourceId) : null;
      if (inst) {
        const devices = inst.devices.map((d) => deviceItem(inst, d));
        return json({ devices, nextCursor: null, total: devices.length });
      }
    }
    if (method === 'GET' && matchPath(h.preview.path, path)) {
      const res = await base(req);
      if (!res?.ok) return res;
      const preview = (await res.json()) as HousePreviewResponse;
      const previewNativeSources: HousePreviewNativeSource[] = [];
      const nativeRooms: HousePreviewRoom[] = [];
      for (const inst of instances) {
        if (!inst.enabled) continue;
        const roomIds = [
          ...new Set(inst.devices.map((d) => d.roomId).filter((r): r is string => Boolean(r))),
        ];
        previewNativeSources.push({
          instanceId: inst.id,
          integration: inst.integration,
          title: inst.title,
          selected: true,
          answering: inst.answering,
          roomCount: roomIds.length,
          deviceCount: inst.devices.length,
        });
        for (const roomId of roomIds) {
          nativeRooms.push({
            nativeInstanceId: inst.id,
            externalAreaId: `native:${roomId}`,
            externalFloorId: null,
            name: ROOM_NAMES[roomId] ?? roomId,
          });
        }
      }
      return json({
        ...preview,
        nativeSources: previewNativeSources,
        sources: preview.sources.map((s) => ({ ...s, selected: false })),
        rooms: [...nativeRooms, ...preview.rooms],
      } satisfies HousePreviewResponse);
    }
    if (method === 'POST' && matchPath(h.setup.path, path)) {
      const b = await body();
      const add = Array.isArray(b.nativeInstanceIds) ? (b.nativeInstanceIds as string[]) : [];
      for (const id of add) {
        const inst = instances.find((i) => i.id === id);
        if (inst && !inst.sourceId) inst.sourceId = `hsr_fx_${id.slice(4)}`;
      }
      const res = await base(req);
      if (!res?.ok) return res;
      const setup = (await res.json()) as HouseSetupResponse;
      const attached = nativeSources().filter((s) => add.includes(s.nativeInstanceId ?? ''));
      return json({ ...setup, sources: [...setup.sources, ...attached] });
    }
    if (method === 'GET' && matchPath(h.settings.path, path)) {
      const res = await base(req);
      if (!res?.ok) return res;
      const settings = (await res.json()) as HouseSettingsResponse;
      return json({ ...settings, sources: [...settings.sources, ...nativeSources()] });
    }
    if (method === 'PUT' && matchPath(h['rooms.set'].path, path)) {
      const b = await body();
      const add = Array.isArray(b.addNativeInstanceIds) ? (b.addNativeInstanceIds as string[]) : [];
      for (const id of add) {
        const inst = instances.find((i) => i.id === id);
        if (inst && !inst.sourceId) inst.sourceId = `hsr_fx_${id.slice(4)}`;
      }
      const res = await base(req);
      if (!res?.ok) return res;
      const saved = (await res.json()) as HouseRoomsSetResponse;
      const seen = new Set(saved.sources.map((s) => s.id));
      const extras = nativeSources().filter((s) => !seen.has(s.id));
      return json({ ...saved, sources: [...saved.sources, ...extras] });
    }
    return base(req);
  }

  return { handle };
}
