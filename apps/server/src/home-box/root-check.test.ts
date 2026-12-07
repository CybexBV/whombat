/**
 * The root socket's Home Assistant checks (HOM-43) against a Home Assistant in memory: they read only, say what each
 * read answered and never hand back the connection's address or token.
 */
import { describe, expect, it } from 'vitest';
import type { Services } from '../services';
import type { HaReadAccess } from './bring-in/index';
import type { FindHomeAssistant } from './ha';
import { homeBoxRootAnswer } from './root-check';

const TOKEN = 'secret-token-for-the-test';
const URL_SEEN = 'http://ha.example.com:8123';

const services = {
  clock: () => new Date('2026-12-07T10:00:00Z'),
  log: { info() {}, warn() {}, error() {} },
} as unknown as Services;

interface FakeHa {
  diagnosticsStatus?: number;
  admin?: boolean;
}

/** A Home Assistant in memory, noting every request it gets. */
function fakeHa(ha: FakeHa = {}) {
  const asked: string[] = [];
  const lists: Record<string, unknown[]> = {
    'config_entries/get': [{ entry_id: 'knx01', domain: 'knx', state: 'loaded' }],
    'config/area_registry/list': [{ area_id: 'hall', name: 'Hall', floor_id: null, aliases: [] }],
    'config/floor_registry/list': [],
    'config/device_registry/list': [],
    'config/entity_registry/list': [
      { entity_id: 'light.hall', platform: 'knx', area_id: 'hall', disabled_by: null },
      { entity_id: 'switch.pump', platform: 'knx', disabled_by: null },
      { entity_id: 'light.old', platform: 'knx', disabled_by: 'user' },
      { entity_id: 'sensor.phone', platform: 'mobile_app', disabled_by: null },
    ],
  };
  const states = [
    {
      entity_id: 'light.hall',
      state: 'on',
      attributes: { brightness: 128, friendly_name: 'Hall', access_token: TOKEN, entity_picture: '/x' },
      last_changed: '2026-12-07T09:59:00Z',
      last_updated: '2026-12-07T09:59:00Z',
    },
    { entity_id: 'automation.night', state: 'on', attributes: {} },
  ];
  const access: HaReadAccess = {
    async getJson(path) {
      asked.push(`GET ${path}`);
      if (path === '/api/states') return { status: 200, json: states };
      if (path === '/api/diagnostics/config_entry/knx01') {
        if (ha.diagnosticsStatus && ha.diagnosticsStatus !== 200)
          return { status: ha.diagnosticsStatus, json: null };
        return {
          status: 200,
          json: {
            data: {
              config_entry_data: { host: '10.100.0.20', knxkeys_password: '**REDACTED**' },
              configuration_yaml: { light: [{ name: 'Hall', address: '1/1/1', state_address: '1/1/2' }] },
              config_store: {
                entities: {
                  switch: {
                    knx_es_1: { knx: { ga_switch: { write: '2/0/1', state: '2/0/2', passive: [] } } },
                  },
                },
              },
            },
          },
        };
      }
      return { status: 404, json: null };
    },
    async socket() {
      return {
        async call(type) {
          asked.push(type);
          if (type === 'config_entries/get' && ha.admin === false)
            return { success: false, code: 'unauthorized', message: 'Unauthorized' };
          const list = lists[type];
          return list
            ? { success: true, result: list }
            : { success: false, code: 'unknown_command', message: '' };
        },
        close() {},
      };
    },
  };
  const find: FindHomeAssistant = async () => ({ id: 'con_ha', url: URL_SEEN, access });
  return { find, asked };
}

const check = (find: FindHomeAssistant, path = 'ha-check', query = '', method = 'GET') =>
  homeBoxRootAnswer(services, method, [path], new URLSearchParams(query), find);

describe('the root socket’s Home Assistant checks', () => {
  it('reads Home Assistant for Bring in and says what each read answered', async () => {
    const { find, asked } = fakeHa();
    const { status, body } = await check(find);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      connection: true,
      problem: null,
      summary: { knx: { interface: '10.100.0.20', yaml: { light: 1 }, ui: { switch: 1 } }, knxEntities: 3 },
      groupAddresses: ['1/1/1', '1/1/2', '2/0/1', '2/0/2'],
      knxEntities: ['light.hall', 'switch.pump'],
    });
    const reads = (body as { reads: { read: string; ok: boolean }[] }).reads;
    expect(reads.every((r) => r.ok)).toBe(true);
    expect(reads.map((r) => r.read)).toContain('GET /api/diagnostics/config_entry/<knx>');
    // Only reads: GETs and the websocket's list commands.
    expect(
      asked.every((a) => a.startsWith('GET ') || a.endsWith('/list') || a === 'config_entries/get'),
    ).toBe(true);
    const text = JSON.stringify(body);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('ha.example.com');
    expect(text).not.toContain('REDACTED');
  });

  it('says which read Home Assistant refused when the connection isn’t an administrator', async () => {
    const { find } = fakeHa({ diagnosticsStatus: 403 });
    const { body } = await check(find);
    expect(body).toMatchObject({ connection: true, problem: 'not_admin', summary: null });
    expect((body as { reads: unknown[] }).reads).toContainEqual({
      read: 'GET /api/diagnostics/config_entry/<knx>',
      ok: false,
      status: 403,
    });
    const socketRefused = await check(fakeHa({ admin: false }).find);
    expect(socketRefused.body).toMatchObject({ problem: 'not_admin' });
    expect((socketRefused.body as { reads: unknown[] }).reads).toContainEqual({
      read: 'config_entries/get',
      ok: false,
      code: 'unauthorized',
    });
  });

  it('answers without a Home Assistant connection', async () => {
    const { body } = await check(async () => null);
    expect(body).toEqual({ connection: false, reads: [], problem: 'no_home_assistant', summary: null });
  });

  it('reads states as Compare gets them: the entities named, the attributes on its list', async () => {
    const { find } = fakeHa();
    const { status, body } = await check(find, 'ha-states', 'entity=light.hall&entity=light.gone');
    expect(status).toBe(200);
    expect(body).toMatchObject({ asked: 2, found: 1, missing: ['light.gone'] });
    const [state] = (body as { states: { attributes: Record<string, unknown> }[] }).states;
    expect(state?.attributes).toEqual({ brightness: 128, friendly_name: 'Hall' });
    expect(JSON.stringify(body)).not.toContain(TOKEN);
  });

  it('only answers GET, and names at most 100 well-formed entities', async () => {
    const { find } = fakeHa();
    expect((await check(find, 'ha-check', '', 'POST')).status).toBe(405);
    expect((await check(find, 'ha-states', 'entity=light.hall', 'POST')).status).toBe(405);
    expect((await check(find, 'ha-states')).status).toBe(400);
    expect((await check(find, 'ha-states', 'entity=Light.Hall')).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => `entity=light.l${i}`).join('&');
    expect((await check(find, 'ha-states', many)).status).toBe(400);
    expect((await check(find, 'other')).status).toBe(404);
    expect((await check(async () => null, 'ha-states', 'entity=light.hall')).status).toBe(502);
  });
});
