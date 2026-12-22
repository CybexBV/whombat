import { describe, expect, it } from 'vitest';
import { CONNECTOR_ADDRESS_EXAMPLES } from '../src/v2/connector-address-examples.js';
import {
  answerForMinor,
  askerRefusal,
  ConnectorsDirectoryOutput,
  HOME_CALLS,
  type HomeCallOutput,
  readCall,
} from '../src/v2/index.js';

const CALL = 'connectors.address';
const parse = (input: unknown) => HOME_CALLS[CALL].input.safeParse(input).success;

const family = (more: object) => ({
  id: 'c-nibe-s-series',
  maker: 'connector',
  title: 'NIBE S-series',
  brand: 'nibe',
  origin: 'catalog',
  installed: false,
  local: true,
  protocols: ['Modbus TCP'],
  aliases: [],
  models: [],
  reads: null,
  controls: null,
  setup: ['connectors.install', 'connectors.address'],
  requires: ['own_link', 'modbus_tcp', 'network_gateway'],
  limits: ['action_permissions'],
  byAddress: { state: 'download', port: { tries: [502], fixed: false }, unit: { tries: [1] } },
  ...more,
});
const page = ConnectorsDirectoryOutput.parse({
  families: [
    family({}),
    family({
      id: 'c-orcon',
      brand: 'orcon',
      origin: 'catalog',
      installed: true,
      byAddress: { state: 'here', port: { tries: [502], fixed: false }, unit: { tries: [2, 3] } },
    }),
    family({ id: 'c-wled', brand: 'wled', setup: ['connectors.install'], byAddress: undefined }),
  ],
  connections: [
    {
      id: 'c-orcon:fan',
      family: 'c-orcon',
      name: 'Ventilation',
      address: '192.168.4.40',
      bridgeId: null,
      readiness: 'ready',
      state: 'reading',
      problem: null,
      lastAt: null,
      devices: 1,
      deviceIds: ['fan'],
      port: 502,
      unit: 2,
    },
  ],
  pending: [],
  next: null,
}) as HomeCallOutput<'connectors.directory'>;

describe('Home API 2.61: a device by its address', () => {
  it('is for owners and admins, from 2.61', () => {
    const { input } = CONNECTOR_ADDRESS_EXAMPLES.look;
    expect(HOME_CALLS[CALL]).toMatchObject({ since: 61, need: 'admin', agents: false, screens: false });
    for (const [app, box] of [
      [60, 61],
      [61, 60],
    ] as const)
      expect(readCall('home_box', CALL, input, app, box)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
    for (const role of ['owner', 'admin'] as const)
      expect(askerRefusal(CALL, { who: 'person', role }, input)).toBeNull();
    expect(askerRefusal(CALL, { who: 'person', role: 'member' }, input)).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
  });

  it('reads and answers every example', () => {
    for (const { input, output } of Object.values(CONNECTOR_ADDRESS_EXAMPLES)) {
      expect(readCall('home_box', CALL, input, 61, 61)).toMatchObject({ ok: true });
      expect(HOME_CALLS[CALL].output.parse(output)).toEqual(output);
    }
  });

  it('takes one address at home, one port and one unit id', () => {
    const look = CONNECTOR_ADDRESS_EXAMPLES.look.input;
    expect(parse({ ...look, port: 1502, unit: 0 })).toBe(true);
    for (const wrong of [
      { address: '8.8.8.8' },
      { address: '192.168.4.0/24' },
      { address: 'nibe.local' },
      { port: 53 },
      { port: 0 },
      { port: [502, 1502] },
      { unit: 248 },
      { for: {} },
      { for: { family: 'c-orcon', device: 'fan' } },
      { name: 'Too early' },
    ])
      expect(parse({ ...look, ...wrong }), JSON.stringify(wrong)).toBe(false);
  });

  it('saves only what was looked at', () => {
    const { input } = CONNECTOR_ADDRESS_EXAMPLES.save;
    expect(parse({ ...input, address: '192.168.4.32' })).toBe(false);
    expect(parse({ action: 'save', family: 'c-orcon' })).toBe(false);
  });

  it('gives an older app the directory it knows', () => {
    const heard = answerForMinor('connectors.directory', page, 60);
    expect(heard.families.map((f) => f.id)).toEqual(['c-orcon', 'c-wled']);
    expect(heard.families[0]).toMatchObject({
      setup: ['connectors.install'],
      requires: ['own_link', 'modbus_tcp'],
    });
    expect(JSON.stringify(heard)).not.toMatch(/byAddress|connectors\.address|network_gateway|"port"|"unit"/);
    expect(answerForMinor('connectors.directory', page, 61)).toEqual(page);
  });

  it('tells only a 2.61 app that the box offers it', () => {
    const list = {
      setup: { knx: true, address: true },
      connectors: [],
      code: { used: 0, max: 4 },
    } as HomeCallOutput<'connectors'>;
    expect(answerForMinor('connectors', list, 60).setup).toEqual({ knx: true });
    expect(answerForMinor('connectors', list, 61).setup).toEqual(list.setup);
  });
});
