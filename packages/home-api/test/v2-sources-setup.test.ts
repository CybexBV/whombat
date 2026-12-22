import { describe, expect, it } from 'vitest';
import {
  answerForMinor,
  ConnectorsDirectoryOutput,
  HOME_CALLS,
  type HomeCallOutput,
  readCall,
} from '../src/v2/index.js';
import {
  CONNECTIONS_SETUP_EXAMPLES,
  EVENTS_SETUP_EXAMPLES,
  WEATHER_SETUP_EXAMPLES,
} from '../src/v2/sources-setup-examples.js';

const family = (id: string, more: object = {}) => ({
  id,
  maker: 'connector',
  title: 'Cameras',
  brand: 'frigate',
  origin: 'built_in',
  installed: true,
  local: true,
  protocols: ['HTTPS'],
  aliases: [],
  models: [],
  reads: null,
  controls: null,
  setup: ['connections.setup'],
  requires: ['local_account'],
  limits: ['readable_on_network'],
  ...more,
});
const connection = (id: string, of: string) => ({
  id,
  family: of,
  name: 'Garden cameras',
  address: '192.168.4.20',
  bridgeId: null,
  readiness: 'ready',
  state: 'reading',
  problem: null,
  lastAt: null,
  devices: 0,
  deviceIds: [],
});
const page = ConnectorsDirectoryOutput.parse({
  families: [
    family('c-frigate'),
    family('mqtt', {
      maker: 'mqtt',
      brand: 'mqtt',
      setup: ['push.setup', 'connections.setup'],
      requires: ['mqtt_broker', 'home_address'],
      limits: ['action_permissions', 'readable_on_network'],
    }),
  ],
  connections: [
    connection('co_aaaaaaaaaaaaaaaa', 'c-frigate'),
    connection('co_bbbbbbbbbbbbbbbb', 'mqtt'),
    connection('hue-1', 'c-philips-hue'),
  ],
  pending: [],
  next: 'o40',
}) as HomeCallOutput<'connectors.directory'>;

describe('Home API 2.60: sources set up in the app', () => {
  it('is unknown to an older app', () => {
    for (const call of ['connections.setup', 'weather.setup', 'events.setup'] as const)
      expect(HOME_CALLS[call].since).toBe(60);
    for (const [app, box] of [
      [59, 60],
      [60, 59],
    ] as const)
      expect(readCall('home_box', 'connections.setup', { action: 'summary' }, app, box)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: 'connections.setup' },
      });
  });

  it('reads and answers every example', () => {
    const all = [
      ['connections.setup', CONNECTIONS_SETUP_EXAMPLES],
      ['weather.setup', WEATHER_SETUP_EXAMPLES],
      ['events.setup', EVENTS_SETUP_EXAMPLES],
    ] as const;
    for (const [call, examples] of all)
      for (const { input, output } of Object.values(examples)) {
        expect(readCall('home_box', call, input, 60, 60)).toMatchObject({ ok: true });
        expect(HOME_CALLS[call].output.parse(output)).toEqual(output);
      }
  });

  it('leaves new families, connections and words out for an older app', () => {
    const heard = answerForMinor('connectors.directory', page, 59);
    expect(heard.families.map((f) => f.id)).toEqual(['mqtt']);
    expect(heard.families[0]).toMatchObject({
      setup: ['push.setup'],
      requires: ['mqtt_broker'],
      limits: ['action_permissions'],
    });
    expect(heard.connections.map((c) => c.id)).toEqual(['hue-1']);
    expect(heard.next).toBe('o40');
    expect(answerForMinor('connectors.directory', page, 60)).toEqual(page);
  });

  it('tells only a 2.60 app about the three setups', () => {
    const list = {
      setup: { knx: true, connections: true, weather: true, events: true },
      connectors: [],
      code: { used: 0, max: 4 },
    } as HomeCallOutput<'connectors'>;
    expect(answerForMinor('connectors', list, 59).setup).toEqual({ knx: true });
    expect(answerForMinor('connectors', list, 60).setup).toEqual(list.setup);
  });
});
