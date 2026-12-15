/**
 * Home Assistant's folder for Home's Bring in (docs/decisions/home.md HOM-275): which files the Whombat reads, how it
 * finds the folder, and its commands run by a real shell over SSH against a folder made for the test, names with
 * quotes and `$(…)` in them included. The sign-in and the trusted host key are `ha-folder.int.test.ts`'s.
 */
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import ssh2, { type Client } from 'ssh2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sshKeyPair } from '../test/ssh-keys';
import { sshKeyForms } from '../vault/ssh-keys';
import { type FakeSsh, fakeSsh } from '../vault/testing/ssh-fake';
import {
  coreUuidOf,
  findHaFolder,
  type HaFolderHost,
  haFolderZip,
  includesOf,
  joinInclude,
  readHaFolderFiles,
  safeAbsoluteFolder,
  shellWord,
  sshFolderHost,
} from './ha-folder';

const HA_ID = '6d0c4e2a9b8f47c1a3e5d7f9b1c3e5a7';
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
    async list(dir, depth) {
      const prefix = `${dir}/`;
      return [...all.keys()]
        .filter((p) => p.startsWith(prefix) && p.slice(prefix.length).split('/').length <= depth)
        .map((p) => p.slice(prefix.length))
        .sort();
    },
    async read(path, max) {
      reads.push(path);
      const got = all.get(path);
      if (!got) return null;
      return got.byteLength > max ? 'too_big' : got;
    },
  };
}

const storage = (key: string, data: unknown) => JSON.stringify({ version: 1, key, data });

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
      'knx: !include ../outside.yaml',
      '# cover: !include commented.yaml',
      'mqtt:',
      '  password: !secret mqtt_password',
    ].join('\n'),
    [`${root}/automations.yaml`]: '- alias: Gate at dusk\n',
    [`${root}/scripts.yaml`]: 'open_gate:\n  sequence: []\n',
    [`${root}/groups.yaml`]: 'downstairs:\n  entities: [light.hall]\n',
    [`${root}/secrets.yaml`]: 'mqtt_password: hunter2\n',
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
    [`${root}/.storage/core.config_entries`]: storage('core.config_entries', { entries: [] }),
    [`${root}/.storage/core.entity_registry`]: storage('core.entity_registry', { entities: [] }),
    [`${root}/.storage/lovelace.dashboard_home`]: storage('lovelace.dashboard_home', { config: {} }),
    [`${root}/.storage/lovelace.dashboard_home.bak`]: 'old',
    [`${root}/.storage/frontend.user_data_${USER}`]: storage('frontend.user_data', { core: {} }),
    [`${root}/.storage/auth`]: storage('auth', { users: [] }),
    [`${root}/.storage/auth_provider.homeassistant`]: storage('auth_provider', { users: [] }),
    [`${root}/.storage/core.uuid`]: storage('core.uuid', { uuid: HA_ID }),
    [`${root}/.storage/onboarding`]: storage('onboarding', {}),
  };
}

const EXPECTED = [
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
        'a: !include x.yaml\n  # b: !include y.yaml\nc: [!include z.yaml]\nd: !include_dir_named "p q"',
      ),
    ).toEqual([
      { tag: 'include', target: 'x.yaml' },
      { tag: 'include', target: 'z.yaml' },
      { tag: 'include_dir_named', target: 'p q' },
    ]);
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

  it('packs them into a zip by their paths in the folder', async () => {
    const read = await readHaFolderFiles(memoryHost(homeFolder('/srv/ha')), '/srv/ha', null);
    const zip = unzipSync(haFolderZip(read.files));
    expect(Object.keys(zip).sort()).toEqual(EXPECTED);
    expect(strFromU8(zip['automations.yaml'] as Uint8Array)).toBe('- alias: Gate at dusk\n');
  });
});

describe('finding Home Assistant’s folder', () => {
  it('takes where Home Assistant says it is, else a usual place, else its container’s', async () => {
    expect(await findHaFolder(memoryHost(homeFolder('/data/ha')), { ha: null, configDir: '/data/ha' })).toBe(
      '/data/ha',
    );
    expect(
      await findHaFolder(memoryHost(homeFolder('/homeassistant')), { ha: null, configDir: '/config' }),
    ).toBe('/homeassistant');
    const container = memoryHost(homeFolder('/var/docker/ha/config'), ['/var/docker/ha/config']);
    expect(await findHaFolder(container, { ha: HA_ID, configDir: '/config' })).toBe('/var/docker/ha/config');
    expect(await findHaFolder(memoryHost({}), { ha: null, configDir: null })).toBeNull();
  });

  it('reads a folder only when its instance id is that Home Assistant’s', async () => {
    const files = { ...homeFolder('/homeassistant'), ...homeFolder('/opt/homeassistant/config') };
    files['/homeassistant/.storage/core.uuid'] = storage('core.uuid', { uuid: 'f'.repeat(32) });
    expect(await findHaFolder(memoryHost(files), { ha: HA_ID, configDir: null })).toBe(
      '/opt/homeassistant/config',
    );
    expect(
      await findHaFolder(memoryHost(homeFolder('/config')), { ha: 'e'.repeat(32), configDir: null }),
    ).toBeNull();
    expect(coreUuidOf(enc.encode(storage('core.uuid', { uuid: HA_ID.toUpperCase() })))).toBe(HA_ID);
    expect(coreUuidOf(enc.encode('not json'))).toBeNull();
  });
});

describe('its commands, run by a shell over SSH', () => {
  let fake: FakeSsh;
  let client: Client;
  let dir: string;
  let root: string;
  const shellOut: string[] = [];

  /** Runs a command the way an SSH server's login shell does: `sh -c`, here in a folder of the test's own. */
  const runSh = (command: string) =>
    new Promise<{ stdout: Buffer; code: number }>((resolve) => {
      const child = spawn('/bin/sh', ['-c', command], { cwd: dir, env: { PATH: '/usr/bin:/bin' } });
      const out: Buffer[] = [];
      child.stdout.on('data', (d: Buffer) => out.push(d));
      child.on('close', (code) => resolve({ stdout: Buffer.concat(out), code: code ?? 1 }));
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
    await symlink(join(dir, 'elsewhere'), join(root, 'linked'));
    fake = await fakeSsh();
    fake.exec = async (command) => {
      shellOut.push(command);
      return runSh(command);
    };
    const key = sshKeyPair('ed25519');
    fake.authorized.add(key.public.trim().split(' ').slice(0, 2).join(' '));
    client = new ssh2.Client();
    await new Promise<void>((resolve, reject) => {
      client.once('ready', () => resolve());
      client.once('error', reject);
      client.connect({ host: '127.0.0.1', port: fake.port, username: 'root', privateKey: key.private });
    });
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
    expect(await host.findFolders([join(dir, 'nowhere'), root])).toEqual([root]);
    expect(await host.list(join(root, 'packages'), 8)).toEqual([
      '.hidden.yaml',
      'deep/heating.yml',
      'garden.yaml',
      "it's `touch PWNED2`.yaml",
      'notes.txt',
      'secrets.yaml',
    ]);
    // A folder that is a link is followed; one that isn't there lists nothing.
    expect(await host.list(join(root, 'linked'), 8)).toEqual(['linked.yaml']);
    expect(await host.list(join(root, 'missing'), 8)).toEqual([]);
    expect(
      new TextDecoder().decode((await host.read(join(root, 'groups.yaml'), 1024)) as Uint8Array),
    ).toContain('downstairs');
    expect(await host.read(join(root, 'groups.yaml'), 5)).toBe('too_big');
    expect(await host.read(join(root, 'missing.yaml'), 1024)).toBeNull();
    expect(await host.containerFolders()).toEqual([]);

    const read = await readHaFolderFiles(host, root, null);
    expect([...read.files.keys()].sort()).toEqual([...EXPECTED, "packages/it's `touch PWNED2`.yaml"].sort());
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(dir)).filter((n) => n.startsWith('PWNED'))).toEqual([]);
    expect(shellOut.every((c) => !c.includes('secrets.yaml'))).toBe(true);
  });
});
