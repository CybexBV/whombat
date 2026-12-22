/**
 * The made-up home's cameras, players, brokers and ESPHome nodes (Home API 2.60, `connections.setup`). Each address
 * answers as one thing; everything else doesn't answer. Names, addresses and logins are invented. A login is compared
 * and dropped: nothing here keeps one, so a test that finds one in an answer has found a mistake in the fake too.
 */
import {
  CONNECTION_DEFAULT_PORTS,
  CONNECTION_DIRECTORY_IDS,
  CONNECTION_DRAFT_SECONDS,
  CONNECTION_FAMILIES,
  CONNECTION_FIXED_PORTS,
  CONNECTION_LOGINS,
  type ConnectionChange,
  type ConnectionDraft,
  type ConnectionFamily,
  type ConnectionIdentity,
  type ConnectionItem,
  type ConnectionProblem,
  type ConnectionProtection,
  type ConnectionRow,
  type ConnectionSettings,
  type ConnectionsSetupInput,
  ConnectionsSetupOutput,
  type ConnectionUse as ConnectionUseShape,
  type ConnectorConnection,
  type FoundItem,
  type HomeLiveMessage,
  type ItemChoice,
  type OlderFile,
} from '@whombat/home-api/v2';
import type { z } from 'zod';
import { eventWord } from './eventsSetup';
import { createFakeChanges, fakeRef } from './fakeSourcesChange';

/** The only logins that work here. */
export const FAKE_SOURCE_SECRETS = {
  apiKey: 'made-up-key-for-examples',
  username: 'home',
  password: 'made-up-password',
  noiseKey: 'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=',
} as const;
export type FakeConnectionsStart = 'empty' | 'seeded' | 'held' | 'older-refused';

const print = (pair: string) => Array.from({ length: 32 }, () => pair).join(':');
const certificate = (pair: string, name: string): ConnectionIdentity => ({
  kind: 'certificate',
  fingerprint: print(pair),
  name,
  until: '2028-01-01T00:00:00Z',
});
const camera = (name: string, more: Partial<Extract<FoundItem, { kind: 'camera' }>> = {}) => ({
  kind: 'camera' as const,
  name,
  connected: true,
  doorbell: false,
  events: ['motion', 'person', 'vehicle', 'animal'] as Extract<FoundItem, { kind: 'camera' }>['events'],
  snapshot: true,
  stream: [],
  liveView: [],
  zones: [],
  ...more,
});
type FakePlayer = Extract<FoundItem, { kind: 'player' }>;
const player = (
  name: string,
  model: string,
  media: FakePlayer['media'],
  can: FakePlayer['can'],
  inputs: string[] = [],
) => ({
  kind: 'player' as const,
  name,
  model,
  media,
  can,
  inputs,
});
type Thing = ReturnType<typeof camera> | ReturnType<typeof player>;
interface Host {
  family: ConnectionFamily;
  name: string;
  identity: ConnectionIdentity;
  things: Thing[];
  devices?: { ready: number; unsupported: number };
  /** An unencrypted broker that still asks for a login. */
  plainLogin?: true;
}
const ALL_STREAMS = ['low', 'medium', 'high'] as const;
const HOSTS: Record<string, Host> = {
  '192.168.4.2': {
    family: 'unifi_protect',
    name: 'Porch cameras',
    identity: certificate('A7', 'Camera console'),
    things: [
      camera('Front door', {
        doorbell: true,
        events: ['motion', 'person', 'vehicle', 'animal', 'package', 'doorbell'],
        stream: [...ALL_STREAMS],
      }),
      camera('Drive', { stream: [...ALL_STREAMS] }),
      camera('Bicycle shed', { connected: false }),
    ],
  },
  '192.168.4.3': {
    family: 'mqtt',
    name: 'Message broker',
    identity: certificate('3C', 'Message broker'),
    things: [],
    devices: { ready: 6, unsupported: 2 },
  },
  '192.168.4.5': {
    family: 'mqtt',
    name: 'Old broker',
    identity: { kind: 'plain' },
    things: [],
    devices: { ready: 3, unsupported: 0 },
    plainLogin: true,
  },
  '192.168.4.20': {
    family: 'frigate',
    name: 'Frigate',
    identity: certificate('5E', 'Frigate'),
    things: [
      camera('Back garden', { liveView: ['low', 'medium'], zones: ['Terrace', 'Pond'] }),
      camera('Side gate', { liveView: ['low'], zones: ['Path'] }),
    ],
  },
  '192.168.4.21': {
    family: 'onvif',
    name: 'Hall camera',
    identity: { kind: 'plain' },
    things: [camera('Hall camera', { events: ['motion'] })],
  },
  '192.168.4.30': {
    family: 'heos',
    name: 'HEOS speakers',
    identity: { kind: 'plain' },
    things: [
      player('Kitchen speaker', 'HEOS 1', 'media_player', [
        'power',
        'volume',
        'mute',
        'radio',
        'playback',
        'group',
      ]),
      player('Living room', 'HEOS Bar', 'media_player', [
        'power',
        'volume',
        'mute',
        'radio',
        'playback',
        'group',
      ]),
      player('Study', 'HEOS 1', 'media_player', ['power', 'volume', 'mute', 'radio', 'playback', 'group']),
    ],
  },
  '192.168.4.31': {
    family: 'avr_ip',
    name: 'AV receiver',
    identity: { kind: 'plain' },
    things: [
      player(
        'Receiver',
        'AVR',
        'av_receiver',
        ['power', 'volume', 'mute', 'source'],
        ['TV', 'Game console', 'Record player'],
      ),
      player(
        'Receiver, zone 2',
        'AVR',
        'av_receiver',
        ['power', 'volume', 'source'],
        ['TV', 'Record player'],
      ),
    ],
  },
  '192.168.4.32': {
    family: 'pjlink',
    name: 'Attic projector',
    identity: { kind: 'plain' },
    things: [player('Attic projector', 'PJ-200', 'projector', ['power', 'source'], ['HDMI 1', 'HDMI 2'])],
  },
  '192.168.4.40': {
    family: 'esphome',
    name: 'Greenhouse node',
    identity: { kind: 'hardware', name: 'greenhouse-node', model: 'ESP32' },
    things: [],
    devices: { ready: 4, unsupported: 1 },
  },
  '192.168.4.50': {
    family: 'unifi_protect',
    name: 'Holiday cameras',
    identity: certificate('E1', 'New console'),
    things: [camera('Gate', { doorbell: false })],
  },
};
const LIMITS: Record<ConnectionFamily, number> = {
  unifi_protect: 8,
  frigate: 4,
  onvif: 16,
  heos: 4,
  avr_ip: 8,
  pjlink: 8,
  home_screen: 8,
  mqtt: 4,
  esphome: 32,
};
const DAY = 86_400_000;

interface Saved {
  row: ConnectionRow;
  settings: ConnectionSettings;
  keys: Map<string, string>;
}
interface Draft {
  person: string;
  session: symbol | null;
  row: ConnectionDraft;
  host: Host;
  target: Extract<ConnectionsSetupInput, { action: 'begin' }>['target'];
  tries: number;
  login: ConnectionRow['login']['kind'];
}
type Row = z.infer<typeof OlderFile>;
type ConnectionUse = z.infer<typeof ConnectionUseShape>;

export function createFakeConnections(
  now: () => Date,
  emit: (message: HomeLiveMessage) => void,
  options: {
    start?: FakeConnectionsStart | undefined;
    /** A box that also takes ONVIF cameras. Not every release does. */
    onvif?: boolean | undefined;
    /** The room new players get, and the name of a home device behind a screen. */
    room: () => string;
    valueName: (value: string) => string;
    /** Where MQTT and ESPHome go on: refs `push.setup` knows. */
    push: { connection: string; node: string };
  },
) {
  const start = options.start ?? 'empty';
  const iso = (ms = 0) => new Date(now().getTime() + ms).toISOString();
  const saved = new Map<string, Saved>();
  const older: Row[] = start === 'older-refused' ? [{ file: 'media', state: 'refused', at: iso(-DAY) }] : [];
  let draft: Draft | null = null;
  const items = new Map<string, FoundItem[]>();

  /** The same thing keeps its ref for as long as this home lives. */
  function found(address: string, host: Host): FoundItem[] {
    const known = items.get(address);
    if (known) return known;
    const list: FoundItem[] = host.devices
      ? [{ kind: 'devices', ...host.devices }]
      : host.things.map((t) =>
          t.kind === 'camera'
            ? { ...t, item: fakeRef('ci') }
            : { ...t, item: fakeRef('ci'), inputs: t.inputs.map((name) => ({ item: fakeRef('ci'), name })) },
        );
    items.set(address, list);
    return list;
  }
  function suggest(host: Host, list: readonly FoundItem[]): ConnectionSettings {
    const choices = list.flatMap((f): ItemChoice[] => {
      if (f.kind === 'devices') return [];
      if (f.kind === 'camera')
        return [
          {
            kind: 'camera',
            item: f.item,
            name: f.name,
            doorbell: f.doorbell,
            events: [...f.events],
            snapshot: false,
            stream: [],
            liveView: [],
            zones: [],
          },
        ];
      return [
        {
          kind: 'player',
          item: f.item,
          name: f.name,
          room: options.room(),
          media: f.media,
          maxVolume: 60,
          private: false,
          permission: 'ask',
          inputs: [...f.inputs],
        },
      ];
    });
    return { name: host.name, on: true, items: choices };
  }
  const portOf = (target: Draft['target']) =>
    'port' in target ? target.port : (CONNECTION_FIXED_PORTS[target.family] ?? null);
  const protectionOf = (host: Host, target: Draft['target'], login: string): ConnectionProtection => {
    if (host.family === 'mqtt')
      return 'tls' in target && target.tls ? 'pinned' : login === 'none' ? 'open' : 'plain';
    if (host.family === 'onvif') return 'plain';
    return CONNECTION_LOGINS[host.family].kind === 'none' || host.family === 'pjlink'
      ? 'none_needed'
      : 'pinned';
  };

  function put(ref: string, d: Draft, settings: ConnectionSettings): Saved {
    const before = saved.get(ref);
    const { family } = d.host;
    const row: ConnectionRow = {
      connection: ref,
      family,
      name: settings.name,
      address: 'address' in d.target ? d.target.address : null,
      port: portOf(d.target),
      state: settings.on ? 'on' : 'off',
      since: iso(),
      protection: d.row.protection ?? 'none_needed',
      identity: family === 'home_screen' ? null : d.host.identity,
      login: { kind: d.login, set: iso() },
      items: settings.items.length,
      via:
        family === 'mqtt'
          ? { push: 'mqtt', connection: options.push.connection }
          : family === 'esphome'
            ? { push: 'esphome', node: options.push.node }
            : null,
      takenOver: false,
    };
    const next = { row, settings, keys: before?.keys ?? new Map() };
    saved.set(ref, next);
    return next;
  }

  const changes = createFakeChanges<ConnectionChange, { connection: ConnectionRow | null }>(now, (change) => {
    const before = structuredClone(
      new Map([...saved].map(([k, v]) => [k, { row: v.row, settings: v.settings }])),
    );
    const keys = new Map([...saved].map(([k, v]) => [k, v.keys]));
    const back = () => {
      saved.clear();
      for (const [k, v] of before) saved.set(k, { ...v, keys: keys.get(k) ?? new Map() });
      emit({ kind: 'changed', what: ['connectors', 'devices'] });
    };
    let connection: ConnectionRow | null = null;
    if (change.kind === 'save' && draft) {
      connection = put(draft.row.connection ?? fakeRef('co'), draft, change.settings).row;
      draft = null;
    } else if (change.kind === 'settings') {
      const was = saved.get(change.connection) as Saved;
      connection = {
        ...was.row,
        name: change.settings.name,
        items: change.settings.items.length,
        state: !change.settings.on ? 'off' : was.row.state === 'off' ? 'on' : was.row.state,
      };
      saved.set(change.connection, { ...was, row: connection, settings: change.settings });
    } else if (change.kind === 'resume') {
      for (const ref of change.connections) {
        const was = saved.get(ref);
        if (was) saved.set(ref, { ...was, row: { ...was.row, state: 'on', since: iso() } });
      }
    } else if (change.kind === 'remove') saved.delete(change.connection);
    emit({ kind: 'changed', what: ['connectors', 'devices'] });
    return { body: { connection }, back };
  });

  function seed(address: string, over: Partial<ConnectionRow> = {}, only = 2) {
    const host = HOSTS[address] as Host;
    const { family } = host;
    const tls = family === 'mqtt';
    const target = (
      tls || family === 'onvif'
        ? { family, address, port: tls ? CONNECTION_DEFAULT_PORTS.mqtt : CONNECTION_DEFAULT_PORTS.onvif, tls }
        : { family, address }
    ) as Draft['target'];
    const list = found(address, host);
    const suggested = suggest(host, list);
    const ref = fakeRef('co');
    const s = put(
      ref,
      {
        person: '',
        session: null,
        host,
        target,
        tries: 5,
        login: CONNECTION_LOGINS[family].kind,
        row: { protection: protectionOf(host, target, 'account') } as ConnectionDraft,
      },
      { ...suggested, items: suggested.items.slice(0, only) },
    );
    saved.set(ref, {
      ...s,
      row: { ...s.row, since: iso(-3 * DAY), login: { ...s.row.login, set: iso(-9 * DAY) }, ...over },
    });
    return ref;
  }
  if (start !== 'empty') {
    const over: Partial<ConnectionRow> = start === 'held' ? { state: 'held', since: iso(-60_000) } : {};
    seed('192.168.4.2', over);
    seed('192.168.4.3', over);
    if (start === 'seeded') {
      seed('192.168.4.30');
      seed('192.168.4.50', {
        state: 'changed',
        identity: certificate('0D', 'Holiday console'),
        takenOver: true,
      });
    }
  }

  const failed = (problem: ConnectionProblem, keep: Draft | null = null): ConnectionsSetupOutput => ({
    status: 'failed',
    problem,
    draft: keep?.row.draft ?? null,
    triesLeft: problem === 'login_refused' && keep ? keep.tries : null,
  });
  const offered = CONNECTION_FAMILIES.filter((f) => f !== 'onvif' || options.onvif);

  function begin(
    input: Extract<ConnectionsSetupInput, { action: 'begin' }>,
    person: string,
    session: symbol | null,
  ): ConnectionsSetupOutput {
    const { target } = input;
    const { family } = target;
    if (!offered.includes(family)) return changes.refuse('not_offered');
    const was = input.connection ? saved.get(input.connection) : null;
    if (input.connection && !was) return changes.refuse('unknown_ref');
    const address = 'address' in target ? target.address : null;
    const taken = [...saved.values()].find(
      (s) => address && s.row.address === address && s.row.family === family,
    );
    if (taken && taken.row.connection !== input.connection) return changes.refuse('already_added');
    if (!was && [...saved.values()].filter((s) => s.row.family === family).length >= LIMITS[family])
      return changes.refuse('full');
    let host: Host | undefined;
    if (target.family === 'home_screen') {
      const name = options.valueName(target.screen.value);
      host = {
        family,
        name,
        identity: { kind: 'plain' },
        things: [player(name, 'Screen', target.screen.media, ['screen'])],
      };
      items.delete(target.screen.value);
    } else host = HOSTS[target.address];
    if (!host) return failed('unreachable');
    if (host.family !== family) return failed('wrong_device');
    let { identity } = host;
    if (target.family === 'mqtt') {
      if (target.tls && (host.plainLogin || target.port !== CONNECTION_DEFAULT_PORTS.mqtt))
        return failed('no_encryption');
      if (!target.tls) identity = { kind: 'plain' };
    }
    draft = {
      person,
      session,
      host,
      target,
      tries: 5,
      login: 'none',
      row: {
        draft: fakeRef('cd'),
        family,
        connection: input.connection ?? null,
        address,
        port: portOf(target),
        expires: iso(CONNECTION_DRAFT_SECONDS * 1000),
        identity,
        identityChanged:
          !!was && JSON.stringify(was.row.identity ?? { kind: 'plain' }) !== JSON.stringify(identity),
        protection: null,
        found: null,
        next: null,
        suggested: null,
      },
    };
    return { status: 'draft', draft: draft.row };
  }

  function signIn(
    input: Extract<ConnectionsSetupInput, { action: 'signIn' }>,
    d: Draft,
  ): ConnectionsSetupOutput {
    if (JSON.stringify(input.identity) !== JSON.stringify(d.row.identity)) return failed('changed');
    const { login } = input;
    const was = d.row.connection ? saved.get(d.row.connection) : null;
    const want = CONNECTION_LOGINS[d.host.family].kind;
    const needs =
      d.host.plainLogin ||
      (want !== 'none' && !(d.host.family === 'mqtt' && 'tls' in d.target && !d.target.tls));
    const S = FAKE_SOURCE_SECRETS;
    const right =
      login.kind === 'keep'
        ? !!was && !d.row.identityChanged
        : login.kind === 'none'
          ? !needs
          : login.kind === want &&
            (login.kind === 'account'
              ? login.username === S.username && login.password === S.password
              : login.kind === 'password'
                ? login.password === S.password
                : login.key === (login.kind === 'noise_key' ? S.noiseKey : S.apiKey));
    if (!right) {
      d.tries--;
      if (d.tries <= 0) draft = null;
      return failed('login_refused', draft);
    }
    d.login = login.kind === 'keep' ? (was?.row.login.kind ?? 'none') : login.kind;
    const key = 'address' in d.target ? d.target.address : d.target.screen.value;
    const list = found(key, d.host);
    d.row = {
      ...d.row,
      protection: protectionOf(d.host, d.target, d.login),
      found: list,
      suggested: suggest(d.host, list),
    };
    return { status: 'draft', draft: d.row };
  }

  function previewOf(change: ConnectionChange) {
    const none = { added: 0, changed: 0, removed: 0 };
    const base = { protection: null, network: null, items: none, uses: [] as ConnectionUse[], usesMore: 0 };
    if (change.kind === 'resume')
      return change.connections.every((c) => saved.has(c))
        ? {
            ...base,
            kind: 'resume' as const,
            name: saved.get(change.connections[0] as string)?.row.name ?? '',
          }
        : ('unknown_ref' as const);
    if (change.kind === 'save') {
      if (!draft || draft.row.draft !== change.draft || !draft.row.found) return 'unknown_ref' as const;
      const { protection, address, port, connection } = draft.row;
      if ((protection === 'plain' || protection === 'open') && !change.understood)
        return 'needs_understood' as const;
      const names = change.settings.items.map((i) => i.name);
      const known = draft.row.found.flatMap((f) => (f.kind === 'devices' ? [] : [f.item]));
      if (new Set(names).size !== names.length || change.settings.items.some((i) => !known.includes(i.item)))
        return 'invalid_choice' as const;
      const was = connection ? saved.get(connection) : null;
      const before = new Set(was?.settings.items.map((i) => i.item));
      const after = new Set(change.settings.items.map((i) => i.item));
      return {
        ...base,
        kind: was ? ('change' as const) : ('add' as const),
        name: change.settings.name,
        protection,
        network: !was && address && port ? { address, port, effect: 'open' as const } : null,
        items: {
          added: [...after].filter((i) => !before.has(i)).length,
          changed: 0,
          removed: [...before].filter((i) => !after.has(i)).length,
        },
      };
    }
    const was = saved.get(change.connection);
    if (!was) return 'unknown_ref' as const;
    const { address, port, name, protection } = was.row;
    const closes = change.kind === 'remove' || !change.settings.on;
    const uses: ConnectionUse[] =
      closes && was.settings.items.length
        ? [
            {
              what: 'routine',
              name: was.row.family === 'heos' ? 'Breakfast radio' : 'Porch light at the door',
            },
            ...(was.row.family === 'heos' ? [] : [{ what: 'picture_access' as const, name: 'Robin' }]),
          ]
        : [];
    if (change.kind === 'remove' && was.row.family === 'mqtt')
      for (const s of saved.values()) if (s.settings.broker === change.connection) return 'in_use' as const;
    const reopens = change.kind === 'settings' && change.settings.on && was.row.state === 'off';
    const network =
      address && port && (closes || reopens)
        ? { address, port, effect: closes ? ('close' as const) : ('open' as const) }
        : null;
    if (change.kind === 'remove')
      return {
        ...base,
        kind: 'remove' as const,
        name,
        protection,
        network,
        uses,
        items: { ...none, removed: was.settings.items.length },
      };
    return {
      ...base,
      kind: 'change' as const,
      name: change.settings.name,
      protection,
      network,
      uses,
      items: {
        ...none,
        changed: change.settings.items.length ? 1 : 0,
        removed: Math.max(0, was.settings.items.length - change.settings.items.length),
      },
    };
  }

  function answer(
    input: ConnectionsSetupInput,
    person: string,
    session: symbol | null = null,
  ): ConnectionsSetupOutput {
    if (draft && Date.parse(draft.row.expires) <= now().getTime()) draft = null;
    const mine = (ref: string) =>
      draft?.row.draft === ref && draft.person === person && draft.session === session ? draft : null;
    switch (input.action) {
      case 'summary':
        return {
          status: 'summary',
          summary: {
            revision: changes.revision(),
            limits: offered.map((family) => ({
              family,
              max: LIMITS[family],
              used: [...saved.values()].filter((s) => s.row.family === family).length,
            })),
            connections: [...saved.values()].map((s) => s.row),
            next: null,
            room: 64 - saved.size,
            older,
          },
        };
      case 'connection': {
        const s = saved.get(input.connection);
        if (!s) return changes.refuse('unknown_ref');
        const { items: chosen, ...settings } = s.settings;
        const key = (item: string, prefix: string) => {
          const known = s.keys.get(item) ?? `${prefix}-${s.keys.size + 1}`;
          s.keys.set(item, known);
          return known;
        };
        return {
          status: 'connection',
          revision: changes.revision(),
          connection: s.row,
          settings,
          items: chosen.map(
            (c): ConnectionItem =>
              c.kind === 'camera'
                ? // Named as its picture is, so the front door is the one the home's cameras list too.
                  { ...c, source: 'porch', camera: eventWord(c.name) || 'camera' }
                : { ...c, player: key(c.item, 'player'), device: key(c.item, 'player') },
          ),
          next: null,
        };
      }
      case 'find':
        return {
          status: 'found',
          family: input.family,
          devices: Object.entries(HOSTS)
            .filter(([, h]) => h.family === input.family && !h.plainLogin)
            .map(([address, h], i) => ({
              discovery: `fd-${input.family.replace('_', '-')}-${i + 1}`,
              name: h.name,
              model: h.things.find((t) => t.kind === 'player')?.model ?? null,
              address,
              connection: [...saved.values()].find((s) => s.row.address === address)?.row.connection ?? null,
            })),
        };
      case 'begin':
        return begin(input, person, session);
      case 'signIn': {
        const d = mine(input.draft);
        return d ? signIn(input, d) : changes.refuse('unknown_ref');
      }
      case 'items':
        return mine(input.draft) ? changes.refuse('stale') : changes.refuse('unknown_ref');
      case 'test': {
        const s = saved.get(input.connection);
        if (!s) return changes.refuse('unknown_ref');
        const problem = s.row.state === 'changed' ? ('changed' as const) : null;
        return { status: 'tested', connection: s.row, problem };
      }
      case 'preview': {
        if (input.change.kind === 'save' && !mine(input.change.draft)) return changes.refuse('unknown_ref');
        const shown = previewOf(input.change);
        return typeof shown === 'string'
          ? changes.refuse(shown)
          : changes.preview(person, input.revision, input.change, shown);
      }
      case 'confirm':
        return changes.confirm(person, input);
      case 'undo':
        return changes.undo(person, input.undo);
      case 'cancel':
        if (mine(input.draft)) draft = null;
        return { status: 'cancelled' };
      case 'topics': {
        if (!saved.has(input.connection)) return changes.refuse('unknown_ref');
        return {
          status: 'topics',
          topics: [
            { topic: 'zigbee2mqtt/hall', access: 'read' },
            { topic: 'zigbee2mqtt/kitchen', access: 'read' },
            { topic: 'zigbee2mqtt/hall/set', access: 'write' },
          ],
          next: null,
        };
      }
    }
  }

  return {
    answer: (input: ConnectionsSetupInput, person: string, session?: symbol | null) =>
      ConnectionsSetupOutput.parse(answer(input, person, session)),
    /** Whether a broker can carry an event, for `events.setup`. */
    brokers: () => [...saved.values()].filter((s) => s.row.family === 'mqtt').map((s) => s.row),
    /** The rows of the connector directory. */
    directory: (): ConnectorConnection[] =>
      [...saved.values()].map(({ row, settings }) => ({
        id: row.connection,
        family: CONNECTION_DIRECTORY_IDS[row.family],
        name: row.name,
        address: row.address,
        bridgeId: null,
        readiness:
          row.state === 'off'
            ? 'disabled'
            : row.state === 'held' || row.state === 'setup'
              ? 'needs_setup'
              : 'ready',
        state:
          row.state === 'on'
            ? 'reading'
            : row.state === 'off' || row.state === 'held'
              ? 'stopped'
              : 'degraded',
        problem:
          row.state === 'changed' || row.state === 'auth' || row.state === 'unreachable' ? row.state : null,
        lastAt: row.since,
        devices: settings.items.length,
        deviceIds: [],
      })),
  };
}
export type FakeConnections = ReturnType<typeof createFakeConnections>;
