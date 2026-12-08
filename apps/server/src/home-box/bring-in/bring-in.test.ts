import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HomeAssistantSummary } from '@whombat/home-api';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { parseDocument, type ScalarTag } from 'yaml';
import { type Stub, type StubSocket, startStub } from '../../connections/provision/testing-home';
import { bufferMessages, haSession } from '../../things/kinds/ha-socket';
import { type HaReadAccess, HaReadError, summaryFromHomeAssistant } from './index';

const FIXTURE = join(__dirname, 'fixtures', 'ha-config');
const READ_AT = new Date('2026-12-07T10:00:00Z');
const TOKEN = 'ha-bring-in-test-token';

const fixtureBytes = (path: string) => readFileSync(join(FIXTURE, path));
const registry = (name: string) => JSON.parse(fixtureBytes(`.storage/${name}`).toString('utf8')).data;

const HA_TAGS: ScalarTag[] = [
  '!include',
  '!include_dir_list',
  '!include_dir_named',
  '!include_dir_merge_list',
  '!include_dir_merge_named',
  '!secret',
].map((tag) => ({ tag, resolve: () => null }));

function plainYaml(path: string): unknown {
  return parseDocument(fixtureBytes(path).toString('utf8'), { customTags: HA_TAGS }).toJS();
}

/** Values from the fixture that look like credentials; none may reach a summary. */
const SECRET_VALUES = [
  'fixture-secret-knxkeys-value',
  'fixture-secret-database-value',
  'fixture-entry-knxkeys-value',
  'eyJmaXh0dXJl',
  'fixture-hue-app-value',
  'fixture-auth-refresh-value',
  'fixture-auth-provider-value',
  'fixture-http-auth-value',
  'fixture-ssh-key-file',
  'fixture-database-not-real',
  '**REDACTED**',
];

function expectNoSecrets(summary: HomeAssistantSummary) {
  const json = JSON.stringify(summary);
  for (const value of SECRET_VALUES) expect(json).not.toContain(value);
}

/**
 * The `knx:` section as Home Assistant's KNX diagnostics show it: includes read in and, as Home Assistant does, the
 * `!secret` resolved.
 */
function knxAsHomeAssistantShowsIt(): Record<string, unknown> {
  const top = plainYaml('knx.yaml') as Record<string, unknown>;
  const secrets = plainYaml('secrets.yaml') as Record<string, unknown>;
  return {
    ...top,
    knxkeys_password: secrets.knx_keys_password,
    light: [
      ...(plainYaml('knx/lights/first.yaml') as unknown[]),
      ...(plainYaml('knx/lights/ground.yaml') as unknown[]),
    ],
    cover: plainYaml('knx/covers.yaml'),
    sensor: [plainYaml('knx/sensors/hall.yaml'), plainYaml('knx/sensors/outside.yaml')],
    expose: { time: plainYaml('knx/expose/time.yaml') },
  };
}

interface FakeHa {
  admin: boolean;
  diagnosticsStatus: number;
  knxState: string;
  withKnx: boolean;
  configStore: unknown;
}

function fakeHa(over: Partial<FakeHa> = {}): FakeHa {
  return {
    admin: true,
    diagnosticsStatus: 200,
    knxState: 'loaded',
    withKnx: true,
    configStore: { entities: {} },
    ...over,
  };
}

function haSocketHandler(ha: FakeHa) {
  const entries = (registry('core.config_entries').entries as Record<string, unknown>[])
    .filter((e) => ha.withKnx || e.domain !== 'knx')
    .map(({ entry_id, domain, title, source, disabled_by }) => ({
      entry_id,
      domain,
      title,
      source,
      disabled_by,
      state: domain === 'knx' ? ha.knxState : disabled_by ? 'not_loaded' : 'loaded',
    }));
  const lists: Record<string, unknown[]> = {
    'config/area_registry/list': (registry('core.area_registry').areas as Record<string, unknown>[]).map(
      ({ id, ...rest }) => ({ area_id: id, ...rest }),
    ),
    'config/floor_registry/list': registry('core.floor_registry').floors,
    'config/device_registry/list': registry('core.device_registry').devices,
    'config/entity_registry/list': registry('core.entity_registry').entities,
  };
  return {
    open(socket: StubSocket) {
      socket.send({ type: 'auth_required', ha_version: '2026.11.1' });
    },
    // biome-ignore lint/suspicious/noExplicitAny: messages are whatever the client sent.
    message(socket: StubSocket, m: any) {
      if (m.type === 'auth') {
        socket.send(
          m.access_token === TOKEN ? { type: 'auth_ok' } : { type: 'auth_invalid', message: 'invalid' },
        );
        return;
      }
      const result = (r: unknown) => socket.send({ id: m.id, type: 'result', success: true, result: r });
      const error = (code: string) =>
        socket.send({ id: m.id, type: 'result', success: false, error: { code, message: code } });
      if (m.type === 'config_entries/get') return ha.admin ? result(entries) : error('unauthorized');
      const list = lists[m.type];
      return list ? result(list) : error('unknown_command');
    },
  };
}

async function startFakeHa(ha: FakeHa): Promise<Stub> {
  const entities = registry('core.entity_registry').entities as { entity_id: string }[];
  return startStub(
    (req) => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: '401: Unauthorized' };
      if (req.path === '/api/states')
        return { json: entities.map((e) => ({ entity_id: e.entity_id, state: 'on', attributes: {} })) };
      if (req.path === '/api/diagnostics/config_entry/knx01') {
        if (ha.diagnosticsStatus !== 200) return { status: ha.diagnosticsStatus, body: 'Forbidden' };
        return {
          json: {
            home_assistant: { version: '2026.11.1' },
            custom_components: {},
            integration_manifest: { domain: 'knx' },
            data: {
              config_entry_data: {
                connection_type: 'tunneling',
                host: '10.100.0.20',
                port: 3671,
                knxkeys_password: '**REDACTED**',
              },
              configuration_error: null,
              configuration_yaml: knxAsHomeAssistantShowsIt(),
              project_info: null,
              config_store: ha.configStore,
            },
          },
        };
      }
      return { status: 404, body: 'Not found' };
    },
    { websocket: haSocketHandler(ha) },
  );
}

function haAccess(stub: Stub, token = TOKEN): HaReadAccess {
  return {
    async getJson(path) {
      const res = await fetch(`${stub.url}${path}`, { headers: { Authorization: `Bearer ${token}` } });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {}
      return { status: res.status, json };
    },
    socket: () =>
      haSession(bufferMessages(new WebSocket(`${stub.url.replace(/^http/, 'ws')}/api/websocket`)), token),
  };
}

async function readHa(over: Partial<FakeHa> = {}, token = TOKEN) {
  const stub = await startFakeHa(fakeHa(over));
  try {
    return await summaryFromHomeAssistant(haAccess(stub, token), READ_AT);
  } finally {
    await stub.close();
  }
}

describe('reading through the Home Assistant connection', () => {
  const problemOf = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (err: unknown) => (err instanceof HaReadError ? err.problem : err),
    );

  it('carries the home’s facts without credentials', async () => {
    const summary = await readHa();
    expect(summary.from).toBe('home_assistant');
    expectNoSecrets(summary);
    expect(summary.readAt).toBe(READ_AT.toISOString());
    expect(summary.knx.interface).toBe('10.100.0.20');
    expect(summary.knx.ui).toBeNull();
    const yaml = summary.knx.yaml as Record<string, unknown>;
    expect(Object.keys(yaml).sort()).toEqual(['climate', 'cover', 'expose', 'light', 'rate_limit', 'sensor']);
    expect((yaml.light as { name: string }[]).map((l) => l.name)).toEqual([
      'Bedroom',
      'Kitchen ceiling',
      'Hall spots',
    ]);
    expect((yaml.sensor as unknown[]).length).toBe(2);
    expect(Object.keys(yaml.expose as object)).toEqual(['time']);
    expect(summary.areas.map((a) => a.id)).toEqual(['bedroom', 'garden', 'kitchen', 'living_room']);
    expect(summary.areas.find((a) => a.id === 'bedroom')?.aliases).toEqual(['Main bedroom', 'Sleeping room']);
    expect(summary.floors.map((f) => [f.id, f.level])).toEqual([
      ['first', 1],
      ['ground', 0],
    ]);
    expect(summary.devices.find((d) => d.id === 'dev_forecast')?.integrations).toEqual(['met']);
    expect(summary.devices.find((d) => d.id === 'dev_hue_bulb')?.nameByUser).toBe('Reading lamp');
    const telegrams = summary.entities.find((e) => e.entity === 'sensor.knx_interface_telegrams');
    expect([telegrams?.disabled, telegrams?.category, telegrams?.device]).toEqual([
      true,
      'diagnostic',
      'dev_knx_interface',
    ]);
    expect(summary.entities.map((e) => e.entity)).toEqual([...summary.entities.map((e) => e.entity)].sort());
    expect(summary.integrations).toEqual([
      { domain: 'hue', entries: 2 },
      { domain: 'knx', entries: 1 },
      { domain: 'met', entries: 1 },
      { domain: 'sun', entries: 1 },
    ]);
    expect([summary.automations, summary.scenes]).toEqual([2, 1]);
  });

  it('needs an administrator', async () => {
    expect(await problemOf(readHa({ diagnosticsStatus: 403 }))).toBe('not_admin');
    expect(await problemOf(readHa({ admin: false }))).toBe('not_admin');
  });

  it('needs a loaded KNX integration', async () => {
    expect(await problemOf(readHa({ withKnx: false }))).toBe('no_knx');
    expect(await problemOf(readHa({ knxState: 'setup_error' }))).toBe('no_knx');
  });

  it('says when the token is turned away', async () => {
    expect(await problemOf(readHa({}, 'another-token'))).toBe('refused');
  });

  it('keeps the KNX entities made in Home Assistant’s screens, without credentials', async () => {
    const summary = await readHa({
      configStore: {
        entities: {
          light: {
            knx_es_01: {
              entity: { name: 'Pantry', device_info: null },
              knx: { ga_switch: { write: '1/2/3' } },
              secure_password: 'fixture-ui-value',
            },
          },
        },
      },
    });
    const ui = summary.knx.ui as { entities: { light: Record<string, Record<string, unknown>> } };
    expect(Object.keys(ui.entities.light)).toEqual(['knx_es_01']);
    expect(ui.entities.light.knx_es_01).not.toHaveProperty('secure_password');
    expect(JSON.stringify(summary)).not.toContain('fixture-ui-value');
    expect((await readHa({ configStore: { entities: { light: {} } } })).knx.ui).toBeNull();
  });
});
