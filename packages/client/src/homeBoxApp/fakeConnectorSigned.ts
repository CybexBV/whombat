/** The signed WLED fixture from the Home API examples. Only a format check for a made-up
 * answer happens here. The field and its contents never become part of saved setup state. */
import type {
  ConnectorFamily,
  ConnectorRow,
  ConnectorSetup,
  DeviceRow,
  HomeCallInput,
  HomeCallName,
  HomeError,
  HomeLiveMessage,
} from '@whombat/home-api/v2';
import { CONNECTOR_CALL_EXAMPLES, DISCOVERED_2_9 } from '@whombat/home-api/v2/examples';
import { buildDeviceRow, type FakeDeviceSpec, type FakeHomeState } from '../homeBox/fakeHome';
import { boxId } from './fakeBoxIds';
import type { ConnectorActor, FakeConnectorOptions } from './fakeConnectorBox';
import { MADE_UP_FAMILIES } from './fakeConnectorFamilies';
import type { FakeHomeDiscovery } from './fakeDiscovery';

const found = DISCOVERED_2_9.wled;
const { connector, added } = CONNECTOR_CALL_EXAMPLES['connectors.setup.step'].output;
const strip = added[0];
const action = 'power_on';
type Install = HomeCallInput<'connectors.install'>;
interface Pending {
  setup: string;
  session: symbol;
  started: number;
  index: 1 | 2;
  room: string | null;
  name: string;
}

const fail = (error: HomeError) => ({ ok: false, error }) as const;
const problem = (problem: Extract<HomeError, { code: 'connector' }>['problem']) =>
  fail({ code: 'connector', problem });
const success = (output: ConnectorSetup | ConnectorRow | { removed: true; devices: number }) =>
  ({ ok: true, output }) as const;

export function createFakeSignedConnector(
  home: FakeHomeState,
  discovery: FakeHomeDiscovery,
  link: () => boolean,
  emit: (message: HomeLiveMessage) => void,
  options: FakeConnectorOptions,
) {
  let pending: Pending | null = null;
  let installed: ConnectorRow | null = null;
  const device = () => home.devices.find((d) => d.id === strip.id && d.source.via === 'connector');
  const changed = () => emit({ kind: 'changed', what: ['connectors', 'devices', 'discovery'] });
  const now = () => home.now().getTime();
  const validRoom = (id: string | null) => !id || home.rooms.some((r) => r.id === id);
  const family = (): ConnectorFamily => ({
    id: connector.id,
    title: connector.title,
    brand: found.brand,
    maker: 'connector',
    installed: !!installed,
    origin: 'catalog',
    local: true,
    protocols: [],
    aliases: [],
    models: [],
    reads: installed ? ['on'] : null,
    controls: installed ? [action] : null,
    setup: ['connectors.install'],
    requires: installed ? ['matching_device'] : ['own_link', 'matching_device'],
    limits: installed
      ? ['action_permissions', 'model_dependent']
      : ['details_after_install', 'action_permissions'],
    tried: 'simulated',
  });
  const decorate = (row: DeviceRow): DeviceRow =>
    row.id === strip.id && row.maker === 'connector' ? { ...row, brand: found.brand, connector } : row;

  function step(s: Pending, nl: boolean) {
    return success({
      setup: s.setup,
      connector,
      state: 'step',
      index: s.index,
      of: 2,
      step:
        s.index === 1
          ? {
              kind: 'press_button',
              where: nl
                ? 'Houd de knop op de ledstrip ingedrukt'
                : 'Hold the button on the strip’s controller',
              waitSeconds: 30,
            }
          : {
              kind: 'fields',
              fields: [
                {
                  key: 'pin',
                  label: nl ? 'Pincode van de ledstrip' : 'The strip’s PIN',
                  secret: true,
                  pattern: '^[0-9]{4}$',
                },
              ],
            },
    });
  }

  function install(input: Install, actor: ConnectorActor) {
    const item = discovery.items(false).find((d) => d.id === input.discovery);
    if (!item) return fail({ code: 'not_found', what: 'discovered' });
    if (item.id !== found.id || item.support !== 'ready') return problem('not_learnable');
    if (device()) return problem('ended');
    if (!validRoom(input.room ?? null)) return fail({ code: 'not_found', what: 'room' });
    if (!installed && !link()) return problem('link_off');
    pending = {
      setup: boxId('cs'),
      session: actor.session,
      started: now(),
      index: 1,
      room: input.room ?? null,
      name: input.name ?? found.name,
    };
    return step(pending, actor.lang === 'nl');
  }

  function advance(input: HomeCallInput<'connectors.setup.step'>, actor: ConnectorActor) {
    const s = pending;
    if (!s || s.setup !== input.setup || s.session !== actor.session)
      return fail({ code: 'not_found', what: 'setup' });
    const { setup } = s;
    pending = null;
    if (now() >= s.started + (s.index === 1 ? 30_000 : 300_000))
      return success({ state: 'failed', setup, connector, problem: 'timed_out' });
    if (s.index === 1) {
      pending = { ...s, index: 2, started: now() };
      return step(pending, actor.lang === 'nl');
    }
    if (!/^[0-9]{4}$/.test(input.answers?.pin ?? ''))
      return success({ state: 'failed', setup, connector, problem: 'wrong_answer' });
    if (!validRoom(s.room)) return fail({ code: 'not_found', what: 'room' });
    if (device() || discovery.items(false).find((item) => item.id === found.id)?.state !== 'new')
      return problem('ended');
    const since = home.now().toISOString();
    const confirmedUses = options.wledConfirmedUses ?? 0;
    installed = {
      ...connector,
      brand: found.brand,
      runtime: 'profile',
      origin: 'catalog',
      state: 'reading',
      problem: null,
      devices: 1,
      shared: false,
      since,
      actions: [
        {
          action,
          label: actor.lang === 'nl' ? 'Aan en uit' : 'On and off',
          permission: 'ask',
          confirmedUses,
          allowedOffered: confirmedUses >= 3,
        },
      ],
    };
    const lamp: FakeDeviceSpec = {
      id: strip.id,
      kind: strip.kind,
      maker: strip.maker,
      name: s.name,
      room: s.room,
      where: strip.where,
      mainId: strip.main.id,
      moreIds: [],
      chart: [],
      comparison: null,
      valueGroups: [],
      values: [{ ...strip.main, since, writable: false }],
      source: {
        via: 'connector',
        connector: connector.id,
        version: connector.version,
        key: found.hardwareId,
        address: found.address,
        every: 30,
        sends: { actions: [{ value: strip.main.id, action, permission: 'ask' }] },
      },
    };
    home.devices.push(lamp);
    discovery.added(found.id, lamp.id);
    changed();
    return success({ state: 'done', setup, connector, added: [decorate(buildDeviceRow(home, lamp))] });
  }

  function permission(input: HomeCallInput<'connectors.permission.set'>) {
    if (MADE_UP_FAMILIES.some((f) => f.id === input.connector))
      return fail({ code: 'invalid_input', paths: ['action'] });
    if (!installed || input.connector !== installed.id) return fail({ code: 'not_found', what: 'connector' });
    const grant = installed.actions.find((a) => a.action === input.action);
    if (!grant) return fail({ code: 'invalid_input', paths: ['action'] });
    if (input.permission === 'allowed' && (grant.permission === 'off' || !grant.allowedOffered))
      return problem('allowed_not_offered');
    grant.permission = input.permission;
    const lamp = device();
    if (lamp?.source.via === 'connector') {
      const sends = { actions: [{ value: strip.main.id, action, permission: grant.permission }] };
      // The old control fake has no target review. Never let it bypass Ask me.
      const writable = grant.permission === 'allowed';
      home.devices[home.devices.indexOf(lamp)] = {
        ...lamp,
        source: { ...lamp.source, sends },
        values: lamp.values.map((value) => ({ ...value, writable, range: writable ? { kind: 'on' } : null })),
      };
    }
    changed();
    return success(installed);
  }

  function answer(call: HomeCallName, input: Record<string, unknown>, actor: ConnectorActor) {
    switch (call) {
      case 'connectors.install':
        return install(input as Install, actor);
      case 'connectors.setup.step':
        return advance(input as HomeCallInput<'connectors.setup.step'>, actor);
      case 'connectors.permission.set':
        return permission(input as HomeCallInput<'connectors.permission.set'>);
      case 'connectors.remove': {
        if (MADE_UP_FAMILIES.some((f) => f.id === input.connector)) return problem('built_in');
        if (!installed || input.connector !== installed.id)
          return fail({ code: 'not_found', what: 'connector' });
        const lamp = device();
        if (lamp) home.devices.splice(home.devices.indexOf(lamp), 1);
        installed = null;
        pending = null;
        discovery.added(found.id, null);
        changed();
        return success({ removed: true, devices: lamp ? 1 : 0 });
      }
      default:
        return null;
    }
  }

  return { answer, family, row: () => installed, decorate };
}
