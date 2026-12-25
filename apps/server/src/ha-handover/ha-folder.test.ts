/**
 * Home Assistant's folder for Home's Bring in (docs/decisions/home.md HOM-275): which files the Whombat reads, how it
 * finds the folder, and its commands run by a real shell over SSH against a folder made for the test, names with
 * quotes and `$(…)` in them included. The sign-in and the trusted host key are `ha-folder.int.test.ts`'s.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HA_FOLDER_FILES_MAX, HA_FOLDER_TOTAL_MAX_BYTES } from '@whombat/home-api/v2';
import { strFromU8, unzipSync } from 'fflate';
import ssh2, { type Client } from 'ssh2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sshKeyPair } from '../test/ssh-keys';
import { SshFailure } from '../vault/ssh';
import { sshKeyForms } from '../vault/ssh-keys';
import { type FakeSsh, fakeSsh } from '../vault/testing/ssh-fake';
import {
  findHaFolder,
  type HaFolderHost,
  type HaPlaceHint,
  haFolderZip,
  includesOf,
  joinInclude,
  placeOfCoreConfig,
  readHaFolderFiles,
  SH,
  safeAbsoluteFolder,
  samePlace,
  scrubConfigEntries,
  shellWord,
  sshFolderHost,
} from './ha-folder';

const USER = '0123456789abcdef0123456789abcdef';
const enc = new TextEncoder();

/** A machine in memory: files by absolute path, and the containers' folders. */
function memoryHost(
  files: Record<string, string>,
  containers: string[] = [],
): HaFolderHost & { reads: string[] } {
  const reads: string[] = [];
  const all = new Map(Object.entries(files).map(([p, t]) => [p, enc.encode(t)]));
  return {
    reads,
    async findFolders(candidates) {
      return candidates.filter(
        (d) =>
          all.has(`${d}/configuration.yaml`) && [...all.keys()].some((p) => p.startsWith(`${d}/.storage/`)),
      );
    },
    async containerFolders() {
      return containers;
    },
    async list(root, rel, depth) {
      const prefix = `${root}/${rel}/`;
      return [...all.keys()]
        .filter((p) => p.startsWith(prefix) && p.slice(prefix.length).split('/').length <= depth)
        .map((p) => p.slice(prefix.length))
        .sort();
    },
    async read(root, rel, max) {
      const path = `${root}/${rel}`;
      reads.push(path);
      const got = all.get(path);
      if (!got) return null;
      return got.byteLength > max ? 'too_big' : got;
    },
  };
}

const storage = (key: string, data: unknown) => JSON.stringify({ version: 1, key, data });

const PLACE_DATA = { location_name: 'Home', latitude: 52.1, longitude: 5.1, time_zone: 'Europe/Amsterdam' };
const PLACE: HaPlaceHint = { name: 'Home', latitude: 52.1, longitude: 5.1, timeZone: 'Europe/Amsterdam' };

/** A folder like a real one: includes of every kind, packages, secrets, logins, a database, other `.storage` files. */
function homeFolder(root: string): Record<string, string> {
  return {
    [`${root}/configuration.yaml`]: [
      'homeassistant:',
      '  packages: !include_dir_named packages',
      'automation: !include automations.yaml',
      "script: !include 'scripts.yaml'",
      'template: !include_dir_merge_list templates/',
      'group: !include groups.yaml',
      'http: !include secrets.yaml',
      'mqtt: !include mqtt.yaml',
      'knx: !include ../outside.yaml',
      '# cover: !include commented.yaml',
      'mqtt:',
      '  password: !secret mqtt_password',
    ].join('\n'),
    [`${root}/automations.yaml`]: '- alias: Gate at dusk\n',
    [`${root}/scripts.yaml`]: 'open_gate:\n  sequence: []\n',
    [`${root}/groups.yaml`]: 'downstairs:\n  entities: [light.hall]\n',
    [`${root}/secrets.yaml`]: 'mqtt_password: hunter2\n',
    [`${root}/mqtt.yaml`]: 'password: written-in-place\n',
    [`${root}/commented.yaml`]: 'never: read\n',
    [`${root}/packages/garden.yaml`]: 'cover: !include ../covers/gate.yaml\n',
    [`${root}/packages/deep/heating.yml`]: 'climate: []\n',
    [`${root}/packages/secrets.yaml`]: 'x: y\n',
    [`${root}/packages/.hidden.yaml`]: 'x: y\n',
    [`${root}/packages/notes.txt`]: 'not yaml\n',
    [`${root}/covers/gate.yaml`]: '- platform: template\n',
    [`${root}/templates/switches.yaml`]: '- switch: []\n',
    [`${root}/zigbee2mqtt/configuration.yaml`]: 'network_key: [1, 2, 3]\n',
    [`${root}/home-assistant_v2.db`]: 'SQLite format 3',
    [`${root}/.storage/core.config_entries`]: storage('core.config_entries', {
      entries: [
        {
          entry_id: 'k1',
          domain: 'knx',
          title: 'KNX',
          data: { host: '192.168.1.40', knxkeys_password: 'pw' },
        },
        {
          entry_id: 'c1',
          domain: 'cloudlogin',
          title: 'Cloud',
          data: { username: 'u', password: 'hunter3' },
        },
        {
          entry_id: 'g1',
          domain: 'group',
          title: 'Hall',
          options: { group_type: 'light', entities: ['light.a'] },
        },
      ],
    }),
    [`${root}/.storage/core.config`]: storage('core.config', PLACE_DATA),
    [`${root}/.storage/core.entity_registry`]: storage('core.entity_registry', { entities: [] }),
    [`${root}/.storage/lovelace.dashboard_home`]: storage('lovelace.dashboard_home', { config: {} }),
    [`${root}/.storage/lovelace.dashboard_home.bak`]: 'old',
    [`${root}/.storage/frontend.user_data_${USER}`]: storage('frontend.user_data', { core: {} }),
    [`${root}/.storage/auth`]: storage('auth', { users: [] }),
    [`${root}/.storage/auth_provider.homeassistant`]: storage('auth_provider', { users: [] }),
    [`${root}/.storage/core.uuid`]: storage('core.uuid', { uuid: '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7' }),
    [`${root}/.storage/onboarding`]: storage('onboarding', {}),
  };
}

const EXPECTED = [
  '.storage/core.config',
  '.storage/core.config_entries',
  '.storage/core.entity_registry',
  `.storage/frontend.user_data_${USER}`,
  '.storage/lovelace.dashboard_home',
  'automations.yaml',
  'configuration.yaml',
  'covers/gate.yaml',
  'groups.yaml',
  'packages/deep/heating.yml',
  'packages/garden.yaml',
  'scripts.yaml',
  'templates/switches.yaml',
];

describe('what the Whombat reads of the folder', () => {
  it('finds the includes of every kind, outside comments, quoted or not', () => {
    expect(
      includesOf(
        'a: !include x.yaml # !include inline.yaml\n  # b: !include y.yaml\nc: [!include z.yaml]\nd: !include_dir_named "p q"',
      ),
    ).toEqual([
      { tag: 'include', target: 'x.yaml', place: 'section' },
      { tag: 'include', target: 'z.yaml', place: 'section' },
      { tag: 'include_dir_named', target: 'p q', place: 'section' },
    ]);
  });

  it('follows an include only in a part Bring in reads, and Home Assistant’s packages', () => {
    const configuration = [
      'homeassistant:',
      '  customize: !include customize.yaml',
      '  packages:',
      '    lights: !include pkg/lights.yaml',
      'automation ui: !include automations.yaml',
      'light:',
      '  - !include lights/hall.yaml',
      'http: !include http.yaml',
      'mqtt:',
      '  broker: !include mqtt.yaml',
      "alias: Mara's lamp # !include comment.yaml",
    ].join('\n');
    expect(includesOf(configuration, 'configuration')).toEqual([
      { tag: 'include', target: 'pkg/lights.yaml', place: 'package' },
      { tag: 'include', target: 'automations.yaml', place: 'section' },
      { tag: 'include', target: 'lights/hall.yaml', place: 'section' },
    ]);
    // `homeassistant:` in a file of its own, and packages however they are included.
    expect(includesOf('homeassistant: !include core.yaml', 'configuration')).toEqual([
      { tag: 'include', target: 'core.yaml', place: 'core' },
    ]);
    expect(
      includesOf('customize: !include c.yaml\npackages: !include_dir_merge_named packages', 'core'),
    ).toEqual([{ tag: 'include_dir_merge_named', target: 'packages', place: 'packages' }]);
    expect(includesOf('packages: !include_dir_named packages', 'core')).toEqual([
      { tag: 'include_dir_named', target: 'packages', place: 'package' },
    ]);
    expect(
      includesOf('garden:\n  cover: !include gate.yaml\n  recorder: !include db.yaml', 'packages'),
    ).toEqual([{ tag: 'include', target: 'gate.yaml', place: 'section' }]);
    expect(includesOf('script: !include s.yaml\nsensor: !include x.yaml', 'package')).toEqual([
      { tag: 'include', target: 's.yaml', place: 'section' },
    ]);
    expect(includesOf('automation ui :  !include a.yaml', 'configuration')).toEqual([
      { tag: 'include', target: 'a.yaml', place: 'section' },
    ]);
  });

  it('reads a long line of spaces at once', () => {
    const started = Date.now();
    expect(includesOf(`a${' '.repeat(1 << 20)}`, 'configuration')).toEqual([]);
    expect(includesOf(`a${'\t'.repeat(1 << 20)}b`, 'configuration')).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('joins an include to its file’s folder, never out of the folder', () => {
    expect(joinInclude('packages/garden.yaml', '../covers/gate.yaml')).toBe('covers/gate.yaml');
    expect(joinInclude('configuration.yaml', 'templates/')).toBe('templates');
    expect(joinInclude('configuration.yaml', '../outside.yaml')).toBeNull();
    expect(joinInclude('a/b.yaml', '../../x.yaml')).toBeNull();
    expect(joinInclude('configuration.yaml', '/etc/passwd')).toBeNull();
    expect(joinInclude('configuration.yaml', '.')).toBeNull();
  });

  it('reads configuration.yaml, what it includes and the named .storage files, and nothing else', async () => {
    const host = memoryHost(homeFolder('/srv/ha'));
    const read = await readHaFolderFiles(host, '/srv/ha', null);
    expect([...read.files.keys()].sort()).toEqual(EXPECTED);
    expect(read.leftOut).toBe(0);
    // Never opened, not even to look: secrets, logins, the database, another program's settings, a comment's include.
    for (const never of [
      'secrets.yaml',
      'mqtt.yaml',
      '.storage/auth',
      'home-assistant_v2.db',
      'zigbee2mqtt',
      'commented.yaml',
      'outside',
    ])
      expect(
        host.reads.filter((p) => p.includes(never)),
        never,
      ).toEqual([]);
  });

  it('leaves out a file too big, and one that holds the Vault key itself', async () => {
    const key = sshKeyPair('ed25519');
    const files = homeFolder('/srv/ha');
    files['/srv/ha/groups.yaml'] = `downstairs: [light.hall]\n# ${key.private}\n`;
    files['/srv/ha/scripts.yaml'] = 'x'.repeat(1024 * 1024 + 1);
    const read = await readHaFolderFiles(memoryHost(files), '/srv/ha', sshKeyForms('ve_test', key.private));
    expect(read.files.has('groups.yaml')).toBe(false);
    expect(read.files.has('scripts.yaml')).toBe(false);
    expect(read.leftOut).toBe(2);
    expect(read.files.has('configuration.yaml')).toBe(true);
  });

  it('keeps of the integrations only what Bring in reads, never their logins', async () => {
    const files = homeFolder('/srv/ha');
    const entries = JSON.parse(files['/srv/ha/.storage/core.config_entries'] as string);
    entries.data.entries.push(
      {
        entry_id: 't1',
        domain: 'template',
        title: 'Gate',
        options: { template_type: 'cover', name: 'Gate' },
      },
      {
        entry_id: 't2',
        domain: 'template',
        title: 'Rate',
        options: { template_type: 'sensor', state: '{{ 1 }}' },
      },
    );
    files['/srv/ha/.storage/core.config_entries'] = JSON.stringify(entries);
    const read = await readHaFolderFiles(memoryHost(files), '/srv/ha', null);
    const kept = JSON.parse(strFromU8(read.files.get('.storage/core.config_entries') as Uint8Array));
    expect(kept).toEqual({
      version: 1,
      key: 'core.config_entries',
      data: {
        entries: [
          { entry_id: 'k1', domain: 'knx', title: 'KNX', data: { host: '192.168.1.40' } },
          { entry_id: 'c1', domain: 'cloudlogin', title: 'Cloud' },
          {
            entry_id: 'g1',
            domain: 'group',
            title: 'Hall',
            options: { group_type: 'light', entities: ['light.a'] },
          },
          // A template helper's settings only when it is a cover.
          {
            entry_id: 't1',
            domain: 'template',
            title: 'Gate',
            options: { template_type: 'cover', name: 'Gate' },
          },
          { entry_id: 't2', domain: 'template', title: 'Rate' },
        ],
      },
    });
    expect(scrubConfigEntries(enc.encode('not json'))).toBeNull();
    expect(scrubConfigEntries(enc.encode('{"data":{}}'))).toBeNull();
  });

  it('reads no more files than it may, and stops when its time is up', async () => {
    const files = homeFolder('/srv/ha');
    for (let i = 0; i < HA_FOLDER_FILES_MAX + 50; i++) files[`/srv/ha/packages/many/p${i}.yaml`] = 'x: 1\n';
    const host = memoryHost(files);
    const read = await readHaFolderFiles(host, '/srv/ha', null);
    expect(read.files.size).toBeLessThanOrEqual(HA_FOLDER_FILES_MAX);
    expect(host.reads.length).toBeLessThanOrEqual(HA_FOLDER_FILES_MAX + 1);
    expect(read.files.has('configuration.yaml')).toBe(true);
    await expect(
      readHaFolderFiles(memoryHost(homeFolder('/srv/ha')), '/srv/ha', null, { until: Date.now() - 1 }),
    ).rejects.toBeInstanceOf(SshFailure);
    const stopped = new AbortController();
    stopped.abort();
    await expect(
      readHaFolderFiles(memoryHost(homeFolder('/srv/ha')), '/srv/ha', null, { signal: stopped.signal }),
    ).rejects.toBeInstanceOf(SshFailure);
  });

  it('never holds or reads more than its total at once, however many reads start together', async () => {
    const files = homeFolder('/srv/ha');
    for (let i = 0; i < 8; i++)
      files[`/srv/ha/.storage/lovelace.dash_${i}`] = storage('lovelace', { views: [] });
    const inner = memoryHost(files);
    let reading = 0;
    let most = 0;
    const host: HaFolderHost = {
      ...inner,
      async read(root, rel, max) {
        reading += max;
        most = Math.max(most, reading);
        await new Promise((resolve) => setTimeout(resolve, 5));
        reading -= max;
        return inner.read(root, rel, max);
      },
    };
    const read = await readHaFolderFiles(host, '/srv/ha', null);
    expect(read.files.has('.storage/lovelace.dash_7')).toBe(true);
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(HA_FOLDER_TOTAL_MAX_BYTES);
  });

  it('lists a folder an include names once, never a dot folder or ssh_keys, and at most 64', async () => {
    const files = homeFolder('/srv/ha');
    const dirs = Array.from({ length: 80 }, (_, i) => `d${i}`);
    files['/srv/ha/configuration.yaml'] = [
      'automation a: !include_dir_named .git',
      'automation b: !include_dir_list ssh_keys',
      'automation c: !include_dir_list packages',
      'automation d: !include_dir_list packages',
      ...dirs.map((d, i) => `automation e${i}: !include_dir_list ${d}`),
    ].join('\n');
    files['/srv/ha/.git/config.yaml'] = 'x: 1\n';
    for (const d of dirs) files[`/srv/ha/${d}/f.yaml`] = 'y: 1\n';
    const host = memoryHost(files);
    const listed: string[] = [];
    const list = host.list.bind(host);
    host.list = async (root, rel, depth) => {
      listed.push(rel);
      return list(root, rel, depth);
    };
    await readHaFolderFiles(host, '/srv/ha', null);
    const included = listed.filter((rel) => rel !== '.storage');
    expect(included).not.toContain('.git');
    expect(included).not.toContain('ssh_keys');
    expect(included.filter((rel) => rel === 'packages')).toHaveLength(1);
    expect(included.length).toBe(64);
  });

  it('packs them into a zip by their paths in the folder', async () => {
    const read = await readHaFolderFiles(memoryHost(homeFolder('/srv/ha')), '/srv/ha', null);
    const zip = unzipSync(await haFolderZip(read.files));
    expect(Object.keys(zip).sort()).toEqual(EXPECTED);
    expect(strFromU8(zip['automations.yaml'] as Uint8Array)).toBe('- alias: Gate at dusk\n');
  });
});

describe('finding Home Assistant’s folder', () => {
  it('takes where Home Assistant says it is, else a usual place, else its container’s', async () => {
    expect(
      await findHaFolder(memoryHost(homeFolder('/data/ha')), { configDir: '/data/ha', place: null }),
    ).toBe('/data/ha');
    expect(
      await findHaFolder(memoryHost(homeFolder('/homeassistant')), { configDir: '/config', place: null }),
    ).toBe('/homeassistant');
    const container = memoryHost(homeFolder('/var/docker/ha/config'), ['/var/docker/ha/config']);
    expect(await findHaFolder(container, { configDir: '/config', place: PLACE })).toBe(
      '/var/docker/ha/config',
    );
    expect(await findHaFolder(memoryHost({}), { configDir: null, place: null })).toBeNull();
  });

  it('reads a folder only when its place is that Home Assistant’s, where it keeps one', async () => {
    const files = { ...homeFolder('/homeassistant'), ...homeFolder('/opt/homeassistant/config') };
    files['/homeassistant/.storage/core.config'] = storage('core.config', {
      ...PLACE_DATA,
      location_name: 'Cabin',
      latitude: 60.4,
      longitude: 10.2,
    });
    expect(await findHaFolder(memoryHost(files), { configDir: null, place: PLACE })).toBe(
      '/opt/homeassistant/config',
    );
    // Another Home Assistant's place only: none of them.
    expect(
      await findHaFolder(memoryHost(homeFolder('/config')), {
        configDir: null,
        place: { ...PLACE, timeZone: 'America/New_York' },
      }),
    ).toBeNull();
    // A folder without its place can't say: taken when no folder says it is the one.
    const unsure = homeFolder('/config');
    delete unsure['/config/.storage/core.config'];
    expect(await findHaFolder(memoryHost(unsure), { configDir: null, place: PLACE })).toBe('/config');
    // …but it doesn't hide a container's folder that says it is.
    const container = memoryHost({ ...unsure, ...homeFolder('/srv/docker/ha') }, ['/srv/docker/ha']);
    expect(await findHaFolder(container, { configDir: null, place: PLACE })).toBe('/srv/docker/ha');
    expect(placeOfCoreConfig(enc.encode('not json'))).toBeNull();
    expect(samePlace({ ...PLACE, latitude: 0, longitude: 0 }, PLACE)).toBe(true);
    expect(samePlace({ ...PLACE, name: 'Other' }, PLACE)).toBe(true);
    expect(samePlace({ ...PLACE, name: 'Other', latitude: 0 }, PLACE)).toBe(false);
    // Two homes that kept Home Assistant's own name are told apart by where they are.
    expect(samePlace({ ...PLACE, latitude: 51.9, longitude: 4.5 }, PLACE)).toBe(false);
  });
});

describe('its commands, run by a shell over SSH', () => {
  let fake: FakeSsh;
  let client: Client;
  let dir: string;
  let root: string;
  const shellOut: string[] = [];

  /** Runs a command the way an SSH server's login shell does: `sh -c`, here in a folder of the test's own. */
  const runSh = (command: string, stdin: string) =>
    new Promise<{ stdout: Buffer; code: number }>((resolve) => {
      const child = spawn('/bin/sh', ['-c', command], { cwd: dir, env: { PATH: '/usr/bin:/bin' } });
      const out: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => out.push(d));
      child.on('close', (code) => resolve({ stdout: Buffer.concat(out), code: code ?? 1 }));
      child.stdin.end(stdin);
    });

  beforeAll(async () => {
    dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), 'ha-folder-'));
    root = join(dir, "home assistant's $(touch PWNED)");
    for (const [path, text] of Object.entries(homeFolder(root))) {
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, text);
    }
    await writeFile(join(root, 'packages', "it's `touch PWNED2`.yaml"), 'x: 1\n');
    await mkdir(join(dir, 'elsewhere'), { recursive: true });
    await writeFile(join(dir, 'elsewhere', 'linked.yaml'), 'y: 2\n');
    await writeFile(join(dir, 'elsewhere', 'secrets.yaml'), 'z: 3\n');
    // Links out of the folder, to a folder and to a file, and inside it: to a folder, to the secrets, and to the
    // integrations' logins under a name Bring in reads.
    await symlink(join(dir, 'elsewhere'), join(root, 'linked'));
    await symlink(join(dir, 'elsewhere', 'secrets.yaml'), join(root, 'escape.yaml'));
    await symlink(join(root, 'packages'), join(root, 'pkglink'));
    await symlink(join(root, 'secrets.yaml'), join(root, 'scenes.yaml'));
    await symlink(join(root, '.storage', 'core.config_entries'), join(root, 'packages', 'entries.yaml'));
    // The folder itself may be a link (Home Assistant OS's `/config`).
    await symlink(root, join(dir, 'ha-link'));
    // A folder whose configuration.yaml is a link: never read, so not offered either.
    await mkdir(join(dir, 'linkedha', '.storage'), { recursive: true });
    await symlink(join(root, 'configuration.yaml'), join(dir, 'linkedha', 'configuration.yaml'));
    await writeFile(
      join(root, 'configuration.yaml'),
      `${homeFolder(root)[`${root}/configuration.yaml`]}\nautomation x: !include escape.yaml\nscript y: !include_dir_named linked\nscene: !include scenes.yaml\nlight: !include_dir_list pkglink\nzone: !include packages/entries.yaml\n`,
    );
    fake = await fakeSsh();
    fake.exec = async (command, stdin) => {
      shellOut.push(stdin);
      return runSh(command, stdin);
    };
    const key = sshKeyPair('ed25519');
    fake.authorized.add(key.public.trim().split(' ').slice(0, 2).join(' '));
    client = new ssh2.Client();
    await new Promise<void>((resolve, reject) => {
      client.once('ready', () => resolve());
      client.once('error', reject);
      client.connect({ host: '127.0.0.1', port: fake.port, username: 'root', privateKey: key.private });
    });
    // Each command opens a channel and immediately sends its input. Avoid waiting for delayed TCP acknowledgements.
    client.setNoDelay(true);
  });

  afterAll(async () => {
    client?.end();
    await fake?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('quotes every path as one word', () => {
    expect(shellWord("it's")).toBe(`'it'\\''s'`);
    expect(safeAbsoluteFolder('/homeassistant')).toBe(true);
    for (const bad of ['config', '/', '/a/../b', '/a/./b', '/a//b', '/a\nb', ''])
      expect(safeAbsoluteFolder(bad), JSON.stringify(bad)).toBe(false);
  });

  it('finds the folder, lists and reads it, and runs nothing a name holds', async () => {
    const host = sshFolderHost(client, { docker: false });
    expect(await host.findFolders([join(dir, 'nowhere'), join(dir, 'linkedha'), root])).toEqual([root]);
    expect(await host.list(root, 'packages', 8)).toEqual([
      '.hidden.yaml',
      'deep/heating.yml',
      'garden.yaml',
      "it's `touch PWNED2`.yaml",
      'notes.txt',
      'secrets.yaml',
    ]);
    // No link is followed: out of the folder, to a folder or to a file, nor inside it.
    expect(await host.list(root, 'linked', 8)).toEqual([]);
    expect(await host.read(root, 'escape.yaml', 1024)).toBeNull();
    expect(await host.list(root, 'pkglink', 1)).toEqual([]);
    expect(await host.read(root, 'scenes.yaml', 1024)).toBeNull();
    expect(await host.read(root, 'packages/entries.yaml', 1 << 20)).toBeNull();
    expect(await host.list(root, 'missing', 8)).toEqual([]);
    const linked = join(dir, 'ha-link');
    expect(await host.findFolders([linked])).toEqual([linked]);
    expect(await host.list(linked, 'packages', 1)).toContain('garden.yaml');
    expect(new TextDecoder().decode((await host.read(linked, 'groups.yaml', 1024)) as Uint8Array)).toContain(
      'downstairs',
    );
    expect(new TextDecoder().decode((await host.read(root, 'groups.yaml', 1024)) as Uint8Array)).toContain(
      'downstairs',
    );
    expect(await host.read(root, 'groups.yaml', 5)).toBe('too_big');
    expect(await host.read(root, 'missing.yaml', 1024)).toBeNull();
    expect(await host.read(root, 'packages', 1024)).toBeNull();
    expect(await host.containerFolders()).toEqual([]);

    const read = await readHaFolderFiles(host, root, null);
    expect([...read.files.keys()].sort()).toEqual([...EXPECTED, "packages/it's `touch PWNED2`.yaml"].sort());
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(dir)).filter((n) => n.startsWith('PWNED'))).toEqual([]);
    expect(shellOut.every((c) => !c.includes('secrets.yaml'))).toBe(true);
    // The login shell only ever reads one fixed line: no name reaches a shell other than `sh` (fish reads quotes
    // otherwise).
    expect(new Set(fake.commands)).toEqual(new Set([SH]));
  });
});
