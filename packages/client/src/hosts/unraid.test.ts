import { type HostGuest, HostServerDetail } from '@whombat/core/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { createHostsFixtures } from './fixtures';
import {
  arrayGroups,
  arrayStopWords,
  canUpdateContainer,
  fsWords,
  guestWebUi,
  hasAutostart,
  parityRunWords,
  parityView,
  pluginRows,
  poolWords,
  shareWhere,
  unraidAbilities,
  unraidChangeWords,
  unraidDiskName,
  unraidDiskRow,
  unraidHintFixes,
  unraidPageUrl,
  unraidVersionView,
} from './unraid';

const NOW = Date.parse('2026-10-17T12:00:00Z');

function world(scenario?: string) {
  const store = globalThis as { localStorage?: unknown };
  if (scenario) store.localStorage = { getItem: () => scenario };
  const { handle } = createHostsFixtures(NOW);
  const get = (path: string, query: Record<string, string> = {}) =>
    handle({ method: 'GET', path, query, body: {} });
  const detail = () => HostServerDetail.parse(get('/servers/blackbox')?.body);
  return { detail };
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe('Unraid words', () => {
  const real = () => {
    const d = world().detail();
    const u = d.unraid;
    if (!u) throw new Error('no Unraid detail');
    return { d, u };
  };

  it('name slots and file systems as Unraid does', () => {
    expect(['parity', 'parity2', 'disk1', 'apps3', 'flash'].map(unraidDiskName)).toEqual([
      'Parity',
      'Parity 2',
      'Disk 1',
      'Apps 3',
      'Flash',
    ]);
    expect(fsWords('luks:btrfs')).toBe('btrfs, encrypted');
    expect(fsWords('auto')).toBe('—');
  });

  it('read the array table like Unraid’s Main page', () => {
    const { u } = real();
    const { parity, data } = arrayGroups(u.array);
    expect(parity.map((x) => unraidDiskRow(x).status.text)).toEqual([
      'Disabled, no disk',
      'Disabled, no disk',
    ]);
    const d1 = unraidDiskRow(data[0] as never);
    expect(d1).toMatchObject({
      label: 'Disk 1',
      device: 'sdi',
      tempText: '31\u00a0°C',
      fsText: 'xfs',
      spin: 'SSD',
    });
    expect(d1.sizeText).toBe('2\u00a0TB');
    const data2 = u.pools[1]?.disks[1];
    expect(data2 && unraidDiskRow(data2)).toMatchObject({ label: 'Data 2', spin: 'Spinning', canSpin: true });
    expect(poolWords(u.pools[0] as never)).toBe('btrfs raid10, encrypted · 4 disks');
  });

  it('say when parity can’t protect the array', () => {
    const { u } = real();
    expect(parityView(u.array, NOW)).toMatchObject({ title: 'Parity is disabled', tone: 'bad' });
    expect(unraidAbilities(u)).toMatchObject({
      start: false,
      stop: true,
      checkParity: false,
      checkReason: 'Parity is disabled, so there’s nothing to check.',
      moverReason: 'No share moves files between a pool and the array.',
    });
    const running = world('parity-running').detail().unraid;
    expect(running && parityView(running.array, NOW)).toMatchObject({
      title: 'Parity check · 42\u00a0%',
      running: true,
    });
    expect(
      parityRunWords({
        at: '',
        durationS: 1,
        speedMbs: null,
        errors: 0,
        result: 'ok',
        action: 'recon D1 D2',
      }),
    ).toMatchObject({ action: 'Rebuild', result: 'No errors' });
  });

  it('say what stopping the array stops', () => {
    const { d, u } = real();
    const guests = [...(d.workloads?.docker?.guests ?? []), ...(d.workloads?.libvirt?.guests ?? [])];
    const words = arrayStopWords(u, guests, 'blackbox');
    expect(words).toContain('12 running containers');
    expect(words).toContain('1 running VM');
    expect(words).toContain('blackbox');
  });

  it('read shares, plugins and the version line', () => {
    const { d, u } = real();
    expect(shareWhere({ primary: 'cache', secondary: 'array', moverAction: 'to_array' })).toBe(
      'cache → Array',
    );
    expect(shareWhere({ primary: 'cache', secondary: 'array', moverAction: 'to_pool' })).toBe(
      'Array → cache',
    );
    const rows = pluginRows(u);
    expect(rows.slice(0, 2).map((p) => p.name)).toEqual(['community.applications', 'fix.common.problems']);
    expect(rows.some((p) => p.file === 'unRAIDServer.plg')).toBe(false);
    expect(unraidVersionView(u)).toEqual({
      text: 'Unraid 7.3.1 · Pro',
      update: 'Unraid 7.3.2 is available — update it in Unraid.',
    });
    expect(unraidPageUrl(d, 'Tools/Update')).toBe('http://10.100.1.30/Tools/Update');
    expect(unraidPageUrl({ server: { ...d.server, address: null } }, 'Main')).toBeNull();
  });

  it('give Docker on Unraid its update, autostart and web page', () => {
    const { d } = real();
    const docker = d.workloads?.docker?.guests ?? [];
    const plex = docker.find((g) => g.name === 'plex') as HostGuest;
    const ml = docker.find((g) => g.name === 'immich_machine_learning') as HostGuest;
    expect(canUpdateContainer(plex, true)).toBe(true);
    expect(canUpdateContainer(ml, true)).toBe(false);
    expect(canUpdateContainer(plex, false)).toBe(false);
    expect(hasAutostart(plex, true)).toBe(true);
    expect(guestWebUi(plex)).toBe('http://10.100.1.30:32400/web');
    expect(guestWebUi({ ...plex, webUi: 'javascript:alert(1)' })).toBeNull();
  });

  it('give every hint its way out', () => {
    const { d } = real();
    const guests = d.workloads?.docker?.guests ?? [];
    const ctx = { guests, updateUrl: 'http://10.100.1.30/Tools/Update', canManage: true };
    const fixes = (kind: string) => {
      const h = d.hints.find((x) => x.kind === kind);
      if (!h) throw new Error(`no ${kind}`);
      return unraidHintFixes(h, ctx);
    };
    expect(fixes('unraid.plugin_updates').map((f) => f.label)).toEqual(['Update all', 'Open Plugins']);
    expect(fixes('unraid.os_update')).toEqual([
      { kind: 'link', href: 'http://10.100.1.30/Tools/Update', label: 'Update in Unraid' },
    ]);
    expect(fixes('docker.update_available')).toEqual([
      { kind: 'update_container', guestId: 'docker:plex', label: 'Update plex' },
      { kind: 'guest', guestId: 'docker:immich_machine_learning', label: 'Open immich_machine_learning' },
    ]);
    expect(fixes('unraid.notification')[0]).toMatchObject({ kind: 'archive', label: 'Archive' });
    const stopped = { kind: 'unraid.array_stopped', entity: 'array', detail: '', section: 'array' };
    expect(unraidHintFixes(stopped, ctx)).toEqual([{ kind: 'start_array', label: 'Start the array' }]);
    expect(unraidHintFixes(stopped, { ...ctx, canManage: false })).toEqual([
      { kind: 'tab', tab: 'array', label: 'Open Array' },
    ]);
    // An alert about the disks (section storage on other servers) opens Array.
    expect(
      unraidHintFixes({ kind: 'raid.degraded', entity: 'md1', detail: '', section: 'storage' }, ctx),
    ).toEqual([{ kind: 'tab', tab: 'array', label: 'Open Array' }]);
  });

  it('say what each change does in plain words', () => {
    expect(unraidChangeWords('array.start', 'blackbox')).toEqual({
      what: 'Starting the array on blackbox',
      started: 'Starting the array on blackbox.',
      finished: 'The array on blackbox is started.',
    });
    expect(unraidChangeWords('container.update', 'blackbox', { target: 'plex' }).finished).toBe(
      'plex on blackbox is up to date now.',
    );
  });
});
