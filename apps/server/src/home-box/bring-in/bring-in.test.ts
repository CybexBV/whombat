import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import type { HomeAssistantSummary } from '@whombat/home-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { type Stub, type StubSocket, startStub } from '../../connections/provision/testing-home';
import { type GhFileVersion, type GhTreeFile, GitHubError } from '../../github/adapter';
import { bufferMessages, haSession } from '../../things/kinds/ha-socket';
import { guardedFiles } from './files';
import {
  BringInError,
  githubConfigFiles,
  type HaConfigFiles,
  type HaReadAccess,
  HaReadError,
  openZipConfig,
  summaryFromFiles,
  summaryFromGithub,
  summaryFromHomeAssistant,
  summaryFromZip,
} from './index';
import { parseHaYaml, readKnxYaml } from './yaml';

const FIXTURE = join(__dirname, 'fixtures', 'ha-config');
const READ_AT = new Date('2026-12-07T10:00:00Z');
const TOKEN = 'ha-bring-in-test-token';

/** Every file of the fixture, by path relative to it. */
function fixtureFiles(dir = FIXTURE): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? fixtureFiles(full) : [relative(FIXTURE, full)];
  });
}
const ALL_FILES = fixtureFiles().sort();
const fixtureBytes = (path: string) => readFileSync(join(FIXTURE, path));
const registry = (name: string) => JSON.parse(fixtureBytes(`.storage/${name}`).toString('utf8')).data;
const plainYaml = (path: string) => parseHaYaml(fixtureBytes(path).toString('utf8'));

/** Files Bring in must never open, whichever way it reads. */
const FORBIDDEN = [
  'secrets.yaml',
  '.storage/auth',
  '.storage/auth_provider.homeassistant',
  '.storage/http.auth',
  'home-assistant_v2.db',
  'ssh_keys/id',
  'automations.yaml',
  'scenes.yaml',
  'http.yaml',
  'knx/lights/.hidden.yaml',
  'knx/lights/notes.txt',
];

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

/* A fake Home Assistant built from the same fixture ------------------------------------------------------------- */

/**
 * The `knx:` section as Home Assistant's KNX diagnostics show it: includes read in and, as Home Assistant does, the
 * `!secret` resolved. Assembled by hand from the fixture's files, not by the code under test.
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

/* A fake GitHub serving the same fixture --------------------------------------------------------------------------- */

function fakeGithub(over: { tree?: null | Error; tooLarge?: string } = {}) {
  const requested: string[] = [];
  const files: GhTreeFile[] = ALL_FILES.map((path) => ({
    path,
    size: fixtureBytes(path).length,
    sha: `sha-${path}`,
  }));
  return {
    requested,
    adapter: {
      async branchTree(_repo: string, _ref: string) {
        if (over.tree === null) return null;
        if (over.tree) throw over.tree;
        return { files, truncated: false };
      },
      async blobAt(_repo: string, sha: string, maxBytes: number): Promise<GhFileVersion | null> {
        const path = sha.replace(/^sha-/, '');
        requested.push(path);
        const bytes = fixtureBytes(path);
        if (path === over.tooLarge || bytes.length > maxBytes)
          return { kind: 'too_large', size: bytes.length };
        return { kind: 'file', bytes };
      },
    },
  };
}

/* Zips built at test time ------------------------------------------------------------------------------------------ */

interface ZipItem {
  name: string;
  data?: Buffer;
  stored?: boolean;
  /** Unix file type and permissions. */
  mode?: number;
  /** A size the central directory claims, unlike the data's. */
  claimedSize?: number;
}

function makeZip(items: ZipItem[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const data = item.data ?? Buffer.alloc(0);
    const body = item.stored ? data : deflateRawSync(data);
    const name = Buffer.from(item.name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(item.stored ? 0 : 8, 8);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(item.stored ? 0 : 8, 10);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(item.claimedSize ?? data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((item.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

let workDir: string;
const zipPath = (name: string, items: ZipItem[]) => {
  const path = join(workDir, name);
  writeFileSync(path, makeZip(items));
  return path;
};

/** The fixture zipped in a folder of its own, with names and entries a zip should never act on. */
function fixtureZipItems(): ZipItem[] {
  return [
    { name: 'my-home/', mode: 0o040755 },
    ...ALL_FILES.map((path) => ({
      name: `my-home/${path}`,
      data: fixtureBytes(path),
      stored: path === 'configuration.yaml',
    })),
    { name: '../configuration.yaml', data: Buffer.from('knx:\n  rate_limit: 1\n') },
    { name: '../evil.yaml', data: Buffer.from('evil: true\n') },
    { name: '/etc/configuration.yaml', data: Buffer.from('knx: {}\n') },
    { name: 'C:/configuration.yaml', data: Buffer.from('knx: {}\n') },
    { name: 'my-home/knx/sensors/link.yaml', data: Buffer.from('../../secrets.yaml'), mode: 0o120777 },
    { name: 'my-home\\knx\\..\\..\\slip.yaml', data: Buffer.from('slip: true\n') },
    { name: 'deeper/still/configuration.yaml', data: Buffer.from('knx:\n  rate_limit: 2\n') },
  ];
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'bring-in-'));
});
afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

/* The three ways give one summary ---------------------------------------------------------------------------------- */

describe('Bring in sums up one home alike from Home Assistant, GitHub and a zip', () => {
  it('gives deep-equal summaries apart from where it read them', async () => {
    const fromHa = await readHa();
    const github = fakeGithub();
    const fromGithub = await summaryFromGithub(github.adapter, 'example/ha-config', undefined, READ_AT);
    const fromZip = await summaryFromZip(zipPath('home.zip', fixtureZipItems()), READ_AT);

    expect([fromHa.from, fromGithub.from, fromZip.from]).toEqual(['home_assistant', 'github', 'upload']);
    expect({ ...fromGithub, from: 'home_assistant' }).toEqual(fromHa);
    expect({ ...fromZip, from: 'home_assistant' }).toEqual(fromHa);
    for (const summary of [fromHa, fromGithub, fromZip]) expectNoSecrets(summary);
  });

  it('carries the home’s facts', async () => {
    const summary = await summaryFromGithub(fakeGithub().adapter, 'example/ha-config', 'main', READ_AT);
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
    expect((yaml.climate as Record<string, unknown>[])[0]).not.toHaveProperty('comment');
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
});

/* Only allowed files are opened ------------------------------------------------------------------------------------ */

describe('Bring in opens only what it may', () => {
  it('never asks GitHub for a forbidden file', async () => {
    const github = fakeGithub();
    await githubConfigFiles(github.adapter, 'example/ha-config', undefined).then((files) =>
      summaryFromFiles(files, 'github', READ_AT),
    );
    for (const path of FORBIDDEN) expect(github.requested).not.toContain(path);
    expect(github.requested).toContain('knx/lights/ground.yaml');
    expect(github.requested).toContain('.storage/core.entity_registry');
  });

  it('never decompresses a forbidden zip entry, and leaves out unsafe names and links', async () => {
    const zip = await openZipConfig(zipPath('home-opened.zip', fixtureZipItems()));
    try {
      await summaryFromFiles(zip, 'upload', READ_AT);
      const opened = zip.opened.map((name) => name.replace(/^my-home\//, ''));
      for (const path of FORBIDDEN) expect(opened).not.toContain(path);
      expect(opened).toContain('configuration.yaml');
      expect(zip.opened.every((name) => name.startsWith('my-home/'))).toBe(true);
      expect(zip.opened).not.toContain('my-home/knx/sensors/link.yaml');
      expect(await zip.list('knx/sensors')).toEqual(['knx/sensors/hall.yaml', 'knx/sensors/outside.yaml']);
      expect(await zip.read('../evil.yaml')).toEqual({ kind: 'missing' });
      expect(await zip.read('secrets.yaml')).toEqual({ kind: 'missing' });
    } finally {
      await zip.close();
    }
  });

  it('turns !secret and unknown tags into null and follows includes only inside knx', async () => {
    const parsed = parseHaYaml('a: !secret x\nb: !env_var HOME\nc: !input y\nd: !made_up z\ne: plain\n');
    expect(parsed).toEqual({ a: null, b: null, c: null, d: null, e: 'plain' });

    const reads: string[] = [];
    const memory: Record<string, string> = {
      'knx.yaml':
        'self: !include knx.yaml\nup: !include ../outside.yaml\nsecret: !include secrets.yaml\n' +
        'store: !include .storage/core.config_entries\nkeys: !include ssh_keys/id.yaml\nok: !include ok.yaml\n',
      'ok.yaml': 'fine: 1\n',
      'secrets.yaml': 'x: 1\n',
      'automations.yaml': '[]\n',
      'ssh_keys/id.yaml': 'x: 1\n',
    };
    const files: HaConfigFiles = {
      async read(path) {
        reads.push(path);
        const text = memory[path];
        return text === undefined ? { kind: 'missing' } : { kind: 'file', bytes: Buffer.from(text) };
      },
      async list() {
        return null;
      },
    };
    const knx = await readKnxYaml(
      guardedFiles(files),
      'automation: !include automations.yaml\nknx: !include knx.yaml\n',
    );
    expect(knx).toEqual({ self: null, up: null, secret: null, store: null, keys: null, ok: { fine: 1 } });
    expect(reads.sort()).toEqual(['knx.yaml', 'ok.yaml']);
  });
});

/* Home Assistant's answers ----------------------------------------------------------------------------------------- */

describe('reading through the Home Assistant connection', () => {
  const problemOf = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (err: unknown) => (err instanceof HaReadError ? err.problem : err),
    );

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

/* File sources' errors --------------------------------------------------------------------------------------------- */

describe('file sources say what went wrong', () => {
  const problemOf = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (err: unknown) => (err instanceof BringInError ? [err.error.source, err.error.problem] : err),
    );

  it('GitHub: missing repository, other failures, too big', async () => {
    const read = (github: ReturnType<typeof fakeGithub>) =>
      summaryFromGithub(github.adapter, 'example/ha-config', undefined, READ_AT);
    expect(await problemOf(read(fakeGithub({ tree: null })))).toEqual(['github', 'not_found']);
    expect(await problemOf(read(fakeGithub({ tree: new GitHubError('Not Found', 404) })))).toEqual([
      'github',
      'not_found',
    ]);
    expect(await problemOf(read(fakeGithub({ tree: new GitHubError('Server error', 502) })))).toEqual([
      'github',
      'unreadable',
    ]);
    expect(await problemOf(read(fakeGithub({ tooLarge: '.storage/core.entity_registry' })))).toEqual([
      'github',
      'too_big',
    ]);
  });

  it('zip: no configuration, not a zip, too big', async () => {
    const noConfig = zipPath('no-config.zip', [
      { name: 'notes/readme.yaml', data: Buffer.from('a: 1\n') },
      { name: '../configuration.yaml', data: Buffer.from('knx: {}\n') },
    ]);
    expect(await problemOf(summaryFromZip(noConfig, READ_AT))).toEqual(['upload', 'no_config']);

    const notZip = join(workDir, 'not-a-zip.zip');
    writeFileSync(notZip, 'this is plain text, not a zip archive');
    expect(await problemOf(summaryFromZip(notZip, READ_AT))).toEqual(['upload', 'unreadable']);

    const oversized = zipPath('oversized.zip', [
      { name: 'configuration.yaml', data: Buffer.from('knx: {}\n') },
      { name: '.storage/core.entity_registry', data: Buffer.from('{}'), claimedSize: 40 * 1024 * 1024 },
    ]);
    expect(await problemOf(summaryFromZip(oversized, READ_AT))).toEqual(['upload', 'too_big']);

    const lying = zipPath('lying.zip', [
      { name: 'configuration.yaml', data: Buffer.from('knx: {}\n') },
      { name: '.storage/core.area_registry', data: Buffer.alloc(200_000, 32), claimedSize: 100 },
    ]);
    expect(await problemOf(summaryFromZip(lying, READ_AT))).toEqual(['upload', 'unreadable']);
  });
});
