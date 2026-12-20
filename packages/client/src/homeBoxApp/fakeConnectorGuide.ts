/** Two simulated Hue bridges. The first check succeeds unless the test holds the button or disconnects a bridge. */
import {
  CONNECTOR_GUIDE_SECONDS,
  type ConnectorsDirectoryOutput,
  type ConnectorsGuideInput,
  type ConnectorsGuideOutput,
  type GuideTarget,
  type HomeLiveMessage,
  HUE_BRIDGES_MAX,
  HUE_BUTTON_SECONDS,
  HUE_FAMILY,
  type SourceSettings,
} from '@whombat/home-api/v2';
import type { FakeDeviceSpec, FakeHomeState } from '../homeBox/fakeHome';
import { boxId } from './fakeBoxIds';
import type { ConnectorActor, FakeConnectorOptions } from './fakeConnectorBox';
import type { FakeHomeDiscovery } from './fakeDiscovery';

interface Home {
  state: FakeHomeState;
  settings(): SourceSettings;
  discovery: FakeHomeDiscovery;
  emit(message: HomeLiveMessage): void;
  options: FakeConnectorOptions;
}

interface Guide {
  setup: string;
  person: string;
  role: string;
  session: symbol;
  revision: number;
  target: GuideTarget;
  discovery: string | null;
  reconnect: boolean;
  expires: number;
  until: number | null;
  phase: 'review' | 'connected' | 'done' | 'cancelled' | 'changed' | 'timed_out' | 'unreachable' | 'full';
  placement?: string;
}
const open = (g: Guide) => !['changed', 'full', 'done', 'cancelled'].includes(g.phase);
type Refusal = Extract<ConnectorsGuideOutput, { state: 'refused' }>;
const refuse = (problem: Refusal['problem'], recovery: Refusal['recovery'] = 'start'): Refusal => ({
  state: 'refused',
  problem,
  recovery,
});
const stale = () => refuse('stale', 'resume');
const iso = (ms: number) => new Date(ms).toISOString();
function lamp(target: GuideTarget, name: string, index: number, since: string): FakeDeviceSpec {
  const id = `hue-${target.bridgeId}-lamp-${index}`;
  const main = `${id}.on`;
  return {
    id,
    name,
    room: null,
    maker: 'hue',
    kind: 'light',
    where: 'Hue LCA006',
    mainId: main,
    moreIds: [],
    chart: [],
    comparison: null,
    valueGroups: [],
    values: [
      {
        id: main,
        name: 'Light',
        reading: { kind: 'on', on: false },
        since,
        compare: 'not_compared',
        writable: true,
        range: { kind: 'on' },
        lastSet: null,
      },
    ],
    source: {
      via: 'hue',
      bridgeId: target.bridgeId,
      address: target.address,
      model: 'LCA006',
      sends: { resources: [{ value: main, resource: id, property: 'on' }] },
    },
  };
}

export function createFakeHueGuide(home: Home) {
  const guides = new Map<string, Guide>();
  const { state, discovery: network, emit, options } = home;
  const now = () => state.now().getTime();
  const offline = (address: string) => options.hueOffline?.(address) ?? false;
  const saved = () => home.settings().hue?.bridges ?? [];
  const found = (id: string) => network.items(true).find((row) => row.id === id);
  const members = (id: string) =>
    state.devices.filter((d) => d.source.via === 'hue' && d.source.bridgeId === id);
  const stamp = (g: Guide) =>
    JSON.stringify([
      members(g.target.bridgeId).map((d) => [d.id, d.name, d.room]),
      state.rooms.map((r) => [r.id, r.name, r.floor]),
    ]);
  const update = (g: Guide, phase: Guide['phase']) => {
    g.phase = phase;
    g.revision++;
    if (phase === 'connected') g.placement = stamp(g);
    if (phase !== 'review') g.until = null;
  };
  const clean = () => {
    for (const [id, g] of guides) {
      if (g.expires <= now() || g.expires > now() + CONNECTOR_GUIDE_SECONDS * 1000) guides.delete(id);
    }
    if (guides.size >= 32) {
      const oldest = [...guides.values()].find((g) => !open(g));
      if (oldest) guides.delete(oldest.setup);
    }
  };
  const pending = (person: string): ConnectorsDirectoryOutput['pending'] => {
    clean();
    return [...guides.values()]
      .filter((g) => g.person === person && open(g))
      .map((g) => ({
        setup: g.setup,
        family: HUE_FAMILY,
        name: g.target.name,
        address: g.target.address,
        expires: iso(g.expires),
      }));
  };

  function show(g: Guide, nl: boolean): ConnectorsGuideOutput {
    const { setup, revision, target, phase } = g;
    const base = { setup, revision, target, family: HUE_FAMILY, expires: iso(g.expires) } as const;
    if (phase === 'connected' || phase === 'done')
      return {
        ...base,
        state: phase,
        connection: `hue:${target.bridgeId}`,
        devices: members(target.bridgeId).map((d) => d.id),
      };
    if (phase === 'cancelled') return { ...base, state: phase };
    if (phase !== 'review')
      return { ...base, state: 'failed', problem: phase, recovery: open(g) ? 'retry' : 'start' };
    if (g.until)
      return {
        ...base,
        state: 'step',
        index: 2,
        of: 3,
        until: iso(g.until),
        step: {
          kind: 'press_button',
          waitSeconds: Math.max(5, Math.ceil((g.until - now()) / 1000)),
          where: nl ? 'Druk op de knop op deze Hue Bridge' : 'Press the link button on this Hue Bridge',
        },
      };
    return {
      ...base,
      state: 'step',
      index: 1,
      of: 3,
      until: null,
      step: {
        kind: 'confirm',
        text: nl
          ? 'Home bewaart deze bridge en de apparaten om ze uit te lezen en de lampen te bedienen.'
          : 'Pairing saves this bridge and its devices so Home can read them and control its lights.',
      },
    };
  }

  function pair(g: Guide) {
    const { target } = g;
    if (offline(target.address)) return update(g, 'unreachable');
    if (options.hueButton?.(target.address) === false) return;
    if (!saved().some((b) => b.bridgeId === target.bridgeId)) {
      if (saved().length >= HUE_BRIDGES_MAX) return update(g, 'full');
      const names = target.address.endsWith('.81')
        ? ['Hall lamp', 'Floor lamp']
        : ['Bedside lamp', 'Desk light'];
      for (const [i, name] of names.entries()) {
        const d = lamp(target, name, i + 1, iso(now()));
        if (!state.devices.some((device) => device.id === d.id)) state.devices.push(d);
      }
      home.settings().hue = { on: true, bridges: [...saved(), target] };
    } else {
      home.settings().hue = { on: true, bridges: saved() };
    }
    network.added(`hue:${target.bridgeId}`, members(target.bridgeId)[0]?.id ?? null);
    update(g, 'connected');
    emit({ kind: 'changed', what: ['devices', 'settings', 'discovery'] });
  }

  function answer(input: ConnectorsGuideInput, asker: ConnectorActor): ConnectorsGuideOutput {
    clean();
    const { session, lang } = asker;
    const nl = lang === 'nl';
    const resume = input.action === 'start' || input.action === 'resume';
    let g: Guide;
    if (input.action === 'start') {
      const choice = input.target;
      const discovery = 'discovery' in choice ? choice.discovery : null;
      const reconnect = 'connection' in choice;
      const prior = saved().find((b) =>
        reconnect
          ? choice.connection === `hue:${b.bridgeId}`
          : 'address' in choice
            ? b.address === choice.address
            : false,
      );
      const row = discovery ? found(discovery) : null;
      if (discovery && (row?.maker !== 'hue' || row.state === 'ignored')) return refuse('changed');
      const manual = 'address' in choice ? network.probeHue(choice.address) : null;
      const bridgeId = prior?.bridgeId ?? row?.hardwareId ?? manual?.bridgeId;
      const address = prior?.address ?? row?.address ?? manual?.address;
      if (!bridgeId || !address) return refuse('address' in choice ? 'unreachable' : 'changed');
      const paired = saved().find((b) => b.bridgeId === bridgeId);
      if (!paired && saved().length >= HUE_BRIDGES_MAX) return refuse('full');
      if ('address' in choice && offline(address)) return refuse('unreachable');
      const active = [...guides.values()].filter(open);
      const previous = active.find((r) => r.target.bridgeId === bridgeId || r.target.address === address);
      if (
        previous
          ? previous.person !== asker.person ||
            previous.target.bridgeId !== bridgeId ||
            previous.target.address !== address
          : active.length >= HUE_BRIDGES_MAX
      )
        return refuse('busy');
      g = previous ?? {
        setup: boxId('cs'),
        person: asker.person,
        role: asker.role,
        session,
        revision: 1,
        discovery,
        reconnect,
        target: { bridgeId, address, name: paired?.name ?? row?.name ?? manual?.name ?? 'Hue Bridge' },
        expires: now() + CONNECTOR_GUIDE_SECONDS * 1000,
        until: null,
        phase: 'review',
      };
      guides.set(g.setup, g);
    } else {
      const current = guides.get(input.setup);
      if (!current || current.person !== asker.person) return refuse('expired');
      if (!resume && (!open(current) || input.revision !== current.revision)) return stale();
      if (!open(current)) return show(current, nl);
      g = current;
    }
    if (g.session !== session || g.role !== asker.role) {
      if (!resume) return stale();
      g.session = session;
      g.role = asker.role;
      g.until = null;
      update(g, g.phase);
    }
    const paired = saved().find((b) => b.bridgeId === g.target.bridgeId);
    if (input.action === 'cancel') update(g, g.phase === 'connected' ? 'done' : 'cancelled');
    else if (
      (paired && paired.address !== g.target.address) ||
      (!paired && (g.reconnect || g.phase === 'connected'))
    )
      update(g, 'changed');
    else if (g.phase === 'connected') {
      if (stamp(g) !== g.placement) {
        if (!resume) return stale();
        update(g, 'connected');
      }
      if (input.action === 'finish') {
        const changes = input.changes ?? [];
        const owned = new Map(members(g.target.bridgeId).map((d) => [d.id, d]));
        if (
          changes.some((c) => !owned.has(c.device) || (c.room && !state.rooms.some((r) => r.id === c.room)))
        )
          return refuse('invalid_placement', 'resume');
        for (const c of changes) {
          const d = owned.get(c.device);
          if (!d) throw new Error('Missing reviewed lamp');
          state.devices[state.devices.indexOf(d)] = {
            ...d,
            name: c.name ?? d.name,
            room: c.room === undefined ? d.room : c.room,
          };
        }
        update(g, 'done');
        if (changes.length) emit({ kind: 'changed', what: ['devices', 'rooms'] });
      } else if (!resume) return stale();
    } else if (g.phase !== 'review') {
      if (input.action === 'retry') update(g, 'review');
      else if (!resume) return stale();
    } else if (g.discovery && found(g.discovery)?.state === 'ignored') update(g, 'changed');
    else if (!g.reconnect && paired) update(g, 'connected');
    else if (g.until && now() >= g.until) update(g, 'timed_out');
    else if (input.action === 'approve' && !g.until) {
      g.until = Math.min(now() + HUE_BUTTON_SECONDS * 1000, g.expires);
      update(g, 'review');
    } else if (input.action === 'check' && g.until) pair(g);
    else if (!resume) return stale();
    return show(g, nl);
  }

  const forget = (device: FakeDeviceSpec) => {
    if (device.source.via !== 'hue') return;
    const { bridgeId } = device.source;
    const remaining = members(bridgeId);
    network.added(`hue:${bridgeId}`, remaining[0]?.id ?? null);
    if (remaining.length) return;
    const bridges = saved().filter((b) => b.bridgeId !== bridgeId);
    home.settings().hue = { on: bridges.length > 0, bridges };
    emit({ kind: 'changed', what: ['settings', 'discovery'] });
  };
  return { answer, pending, offline, forget };
}
