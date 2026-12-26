/** The direct demo and the sealed demo use the same private setup calls, after negotiation and role checks. */
import {
  answerForMinor,
  ChannelProtocol,
  ConnectionsSetupInput,
  type ConnectorConnection,
  channelSetupRouteAllowed,
  DeviceChannelsInput,
  DeviceGuideInput,
  EventsSetupInput,
  equipmentReviewRouteAllowed,
  GroupActionsInput,
  GroupsInput,
  groupActionsRouteAllowed,
  groupsRouteAllowed,
  HOME_API,
  type HomeCallName,
  type HomeError,
  type HomeLiveMessage,
  type HomeRoute,
  PUSH_PAGE_MAX,
  type PushEndpointRow,
  PushSetupInput,
  RulesWorkshopInput,
  ruleEditRefusal,
  rulesHelpersRouteAllowed,
  templateHoldEditRefusal,
  WeatherSetupInput,
  workshopRouteAllowed,
} from '@whombat/home-api/v2';
import { HOME_BOX, PUSH_EXAMPLES, PUSH_REFS } from '@whombat/home-api/v2/examples';
import type { FakeHomeBox } from '../homeBox/fake';
import { createDemoChannelSetup } from './fakeChannelSetup';
import { createFakeConnections, type FakeConnectionsStart } from './fakeConnections';
import { createFakeEventsSetup } from './fakeEventsSetup';
import { createDemoGroupActions } from './fakeGroupActions';
import { createDemoGroups } from './fakeGroups';
import { createFakeWeatherSetup, type FakeWeatherOptions } from './fakeWeatherSetup';
import type { FakeWorkshop } from './workshopFake';

/** What the owner set up in the app at the start (2.60). Nothing unless a test or the made-up home says so. */
export interface FakeSourcesOptions {
  connections?: FakeConnectionsStart;
  onvif?: boolean;
  weather?: FakeWeatherOptions;
  events?: 'empty' | 'seeded' | 'held';
}

const routes = {
  'connections.setup': channelSetupRouteAllowed,
  'weather.setup': channelSetupRouteAllowed,
  'events.setup': channelSetupRouteAllowed,
  'devices.channels': channelSetupRouteAllowed,
  'devices.guide': equipmentReviewRouteAllowed,
  'devices.replace': equipmentReviewRouteAllowed,
  'push.setup': channelSetupRouteAllowed,
  groups: groupsRouteAllowed,
  'groups.actions': groupActionsRouteAllowed,
  'rules.helpers': rulesHelpersRouteAllowed,
  'rules.workshop': workshopRouteAllowed,
};
type SetupCall = keyof typeof routes;
export function isDemoSetupCall(call: HomeCallName): call is SetupCall {
  return Object.hasOwn(routes, call);
}
type Result = { ok: true; output: unknown } | { ok: false; error: HomeError };

export function createDemoSetup(
  now: () => string,
  home: FakeHomeBox,
  paused: () => boolean,
  emit: (message: HomeLiveMessage, allowed: (route: HomeRoute) => boolean) => void,
  options: {
    many?: boolean | undefined;
    seeded?: boolean;
    sources?: FakeSourcesOptions | undefined;
    personName?: (id: string) => string | null;
  } = {},
) {
  const setup = createDemoChannelSetup(
    now,
    (message) => emit(message, channelSetupRouteAllowed),
    options.many,
  );
  const groups = createDemoGroups(
    now,
    (message) => emit(message, groupsRouteAllowed),
    setup.channels,
    options.seeded,
  );
  const actions = createDemoGroupActions(
    now,
    (message) => emit(message, groupActionsRouteAllowed),
    groups,
    home,
    paused,
  );
  const owned = (message: HomeLiveMessage) => emit(message, channelSetupRouteAllowed);
  const clock = () => new Date(now());
  const connections = createFakeConnections(clock, owned, {
    start: options.sources?.connections,
    onvif: options.sources?.onvif,
    room: () => home.homeState?.rooms[0]?.id ?? 'living-room',
    valueName: (value) =>
      home.homeState?.devices.find((d) => value.startsWith(`${d.id}.`))?.name ?? value.split('.')[0] ?? value,
    push: { connection: PUSH_REFS.broker, node: PUSH_REFS.kitchenNode },
    node: { add: setup.addNode, devices: setup.ofNode, there: setup.nodeThere },
  });
  const weather = createFakeWeatherSetup(clock, owned, options.sources?.weather);
  const events = createFakeEventsSetup(clock, owned, {
    start: options.sources?.events,
    person: options.personName ?? ((id) => id),
    dashboard: () => 'Kitchen screen',
    brokers: connections.brokers,
  });
  const answer = async (
    call: SetupCall,
    input: unknown,
    person: { person: string; name: string },
    route: HomeRoute,
    workshop: FakeWorkshop,
    minor = HOME_API.minor,
    /** The app session a draft belongs to. */
    session: symbol | null = null,
    /** Its PeerId, which a login's lock names. */
    box: string = HOME_BOX.key,
  ): Promise<Result> => {
    if (!routes[call](route))
      return {
        ok: false,
        error: {
          code: 'not_allowed',
          need: call === 'rules.helpers' || call === 'rules.workshop' ? 'admin' : 'owner',
        },
      };
    switch (call) {
      case 'connections.setup':
        return {
          ok: true,
          output: await connections.answer(ConnectionsSetupInput.parse(input), person.person, session, box),
        };
      case 'weather.setup':
        return { ok: true, output: weather.answer(WeatherSetupInput.parse(input), person.person) };
      case 'events.setup':
        return { ok: true, output: events.answer(EventsSetupInput.parse(input), person.person) };
      case 'groups.actions':
        return { ok: true, output: await actions(GroupActionsInput.parse(input), person) };
      case 'groups':
        return { ok: true, output: groups.answer(GroupsInput.parse(input), person) };
      case 'rules.helpers':
        return { ok: true, output: workshop.helpers(input, person.person) };
      case 'rules.workshop': {
        const requested = RulesWorkshopInput.parse(input);
        if (requested.action === 'template.save' && requested.template) {
          const stored = workshop.templates.get(requested.template);
          const refusal =
            stored &&
            (ruleEditRefusal(stored.body, minor, HOME_API) ??
              templateHoldEditRefusal(stored, minor, HOME_API));
          if (refusal) return { ok: false, error: refusal };
        }
        return {
          ok: true,
          output: answerForMinor(call, workshop.answer(requested, person.person, minor), minor),
        };
      }
      case 'devices.replace':
        return { ok: false, error: { code: 'expired' } };
      case 'devices.guide': {
        const { device, original } = DeviceGuideInput.parse(input);
        const d = home.homeState?.devices.find((row) => row.id === device);
        if (!d) return { ok: false, error: { code: 'not_found', what: 'device' } };
        return {
          ok: true,
          output: {
            device,
            room: d.room,
            protocol: ChannelProtocol.safeParse(d.maker).data ?? 'other',
            controls: [],
            light: null,
            matches: [],
            more: false,
            swap: original ? { state: 'incompatible', original } : null,
          },
        };
      }
      case 'devices.channels':
        return { ok: true, output: setup.channels(DeviceChannelsInput.parse(input), person) };
      case 'push.setup':
        return { ok: true, output: setup.push(PushSetupInput.parse(input), person) };
    }
  };

  // The directory reads the very same endpoints the owner can manage through push.setup.
  function endpoints(person: { person: string; name: string }) {
    const rows: PushEndpointRow[] = [];
    let after: string | undefined;
    do {
      const page = setup.push({ action: 'endpoints', limit: PUSH_PAGE_MAX, after }, person);
      if (page.status !== 'endpoints') return [];
      rows.push(...page.endpoints);
      after = page.next ?? undefined;
    } while (after);
    return options.seeded === false
      ? rows.filter(
          (row) => !PUSH_EXAMPLES.endpoints.output.endpoints.some((e) => e.endpoint === row.endpoint),
        )
      : rows;
  }
  return Object.assign(answer, {
    endpoints,
    connections: (): ConnectorConnection[] => connections.directory(),
    became: connections.became,
  });
}
