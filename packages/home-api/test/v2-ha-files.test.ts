import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import {
  HA_FOLDER_STORAGE_FILES,
  HaCandidate,
  HaCandidates,
  HaFiles,
  HOME_API,
  HOME_CALLS,
  HOME_HA_FILES_MINOR,
  haFolderFileAllowed,
  haFolderMaxBytes,
  haFolderPathSafe,
  haFolderStorageAllowed,
  haFolderYamlAllowed,
} from '../src/v2/index.js';

const CHECKED = '2026-12-15T10:00:00+01:00';
const candidate = {
  connection: 'con_ha1',
  name: 'Home Assistant',
  url: 'http://10.100.30.5:8123',
  ha: null,
  version: null,
  test: { state: 'cant_use', checked: CHECKED, problem: 'unreachable' },
} as const;

describe('Home API 2.19: a Whombat reads Home Assistant’s folder for Bring in', () => {
  it('is minor 19, and the candidates’ example says it', () => {
    expect(HOME_HA_FILES_MINOR).toBe(19);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_HA_FILES_MINOR);
    const out = HaCandidates.parse(CALL_EXAMPLES['ha.candidates'].output);
    expect(out.candidates.map((c) => c.files?.state ?? null)).toEqual(['ready', null]);
    expect(HOME_CALLS['ha.candidates'].output.safeParse(CALL_EXAMPLES['ha.candidates'].output).success).toBe(
      true,
    );
  });

  it('keeps an older Whombat’s candidate, without files, and says null for no server', () => {
    expect(HaCandidate.parse(candidate)).not.toHaveProperty('files');
    expect(HaCandidate.parse({ ...candidate, files: null }).files).toBeNull();
  });

  it('names the server and says why it can’t read, in its own words only', () => {
    for (const problem of ['unreachable', 'refused', 'host_key', 'no_folder'] as const)
      expect(HaFiles.safeParse({ state: 'cant_read', server: 'HA', checked: CHECKED, problem }).success).toBe(
        true,
      );
    expect(
      HaFiles.safeParse({ state: 'cant_read', server: 'HA', checked: CHECKED, problem: 'denied' }).success,
    ).toBe(false);
    expect(HaFiles.safeParse({ state: 'ready', server: '', checked: CHECKED }).success).toBe(false);
  });

  it('lets in configuration.yaml, the YAML it includes and the named .storage files', () => {
    for (const path of [
      'configuration.yaml',
      'automations.yaml',
      'packages/garden/gate.yaml',
      'templates/covers.yml',
      ...HA_FOLDER_STORAGE_FILES,
      '.storage/lovelace.dashboard_home',
      '.storage/frontend.user_data_0123456789abcdef0123456789abcdef',
    ])
      expect(haFolderFileAllowed(path), path).toBe(true);
  });

  it('never lets in secrets, logins, the database, keys, other .storage files or a path that steps out', () => {
    for (const path of [
      'secrets.yaml',
      'packages/Secrets.YML',
      '.storage/auth',
      '.storage/auth_provider.homeassistant',
      '.storage/core.uuid',
      '.storage/onboarding',
      '.storage/lovelace.home.bak',
      '.storage/frontend.user_data_xyz',
      '.storage/frontend.user_data_0123456789ABCDEF0123456789ABCDEF',
      'home-assistant_v2.db',
      'home-assistant.log',
      'ssh_keys/id_ed25519.yaml',
      '.cloud/config.yaml',
      'zigbee2mqtt/.hidden.yaml',
      '../configuration.yaml',
      'packages/../secrets.yaml',
      '/config/configuration.yaml',
      'packages//gate.yaml',
      'packages/./gate.yaml',
      'packages\\gate.yaml',
      'packages/gate\n.yaml',
      'C:/config/configuration.yaml',
      'www/card.js',
      '',
    ])
      expect(haFolderFileAllowed(path), JSON.stringify(path)).toBe(false);
    expect(haFolderPathSafe('a/b.yaml')).toBe(true);
    expect(haFolderYamlAllowed('.storage/core.config_entries')).toBe(false);
    expect(haFolderStorageAllowed('configuration.yaml')).toBe(false);
  });

  it('reads a .storage file up to 32 MiB and a YAML file up to 1 MiB', () => {
    expect(haFolderMaxBytes('.storage/core.entity_registry')).toBe(32 * 1024 * 1024);
    expect(haFolderMaxBytes('configuration.yaml')).toBe(1024 * 1024);
  });
});
