import { describe, expect, it } from 'vitest';
import { createMockPixelSession } from './_testHarness';
import {
  listPixelApps,
  PIXEL_MAX_APPS_LIMIT,
  parseAppInventoryOutput,
  parseAppResourcesOutput,
} from './apps';
import { createPixelMaintenanceClient } from './client';
import { isPixelMaintenanceError } from './errors';

const SAMPLE_INVENTORY = [
  'L3=com.example.chat:120',
  'L3=com.example.notes:45',
  'L3=org.example.link.gateway:210',
  'LS=com.android.settings:37',
  'LS=com.google.android.gms:26481000',
  'LD=com.example.notes',
  'P=com.example.chat',
  'V=120',
  'N=2.4.1',
  'F=HAS_CODE ALLOW_BACKUP',
  'Ui=true',
  'Us=false',
  'Ux=false',
  'Ue=0',
  'P=com.example.notes',
  'V=45',
  'N=1.0.3',
  'F=HAS_CODE',
  'Ui=true',
  'Us=true',
  'Ux=false',
  'Ue=3',
  'P=org.example.link.gateway',
  'V=210',
  'N=0.21.0',
  'F=HAS_CODE',
  'Ui=true',
  'Us=false',
  'Ux=false',
  'Ue=1',
  'P=com.google.android.gms',
  'V=26481000',
  'N=26.48.10',
  'F=SYSTEM UPDATED_SYSTEM_APP HAS_CODE',
  'Ui=true',
  'Us=false',
  'Ux=false',
  'Ue=0',
  'P=com.android.settings',
  'V=37',
  'N=17',
  'F=SYSTEM HAS_CODE',
  'Ui=true',
  'Us=false',
  'Ux=false',
  'Ue=0',
  'P=com.evil;rm -rf /',
  'N=bad version with space',
].join('\n');

const SAMPLE_RESOURCES = [
  'sys.cores=8',
  'sys.ld=1.25,0.95,0.80',
  'sys.mem.MemTotal=16252928',
  'sys.mem.MemAvailable=7340032',
  'sys.mem.SwapTotal=4194304',
  'sys.mem.SwapFree=3145728',
  'sys.df=250000000,180000000,28',
  'sys.low=false',
  'M.hdr=1',
  'M=com.google.android.gms:180,200',
  'M=com.google.android.gms:40,100',
  'M=com.example.chat:65,536',
  'M=org.example.link.gateway:32,000',
  'C.tot=14',
  'C=com.google.android.gms:3.4',
  'C=com.google.android.gms:1.1',
  'C=com.example.chat:0.7',
  'D.pkg=["com.example.chat","com.example.notes","com.google.android.gms"]',
  'D.app=[50000000,10000000,120000000]',
  'D.dat=[25000000,500000,80000000]',
  'D.cac=[5000000,100000,10000000]',
].join('\n');

describe('Pixel bounded application inventory and resource metrics (Items 11 & 12)', () => {
  it('parses user/system/updated-system apps, sums multi-process memory & CPU, and maps diskstats', async () => {
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('cmd package list packages')) {
        return { stdout: SAMPLE_INVENTORY };
      }
      return { stdout: SAMPLE_RESOURCES };
    });

    const result = await listPixelApps(mock.session, {
      filter: 'all',
      sortBy: 'memory',
      nowMs: 1_700_000_000_000,
    });

    expect(result.totalInstalled).toBe(5);
    expect(result.totalMatched).toBe(5);
    expect(result.truncated).toBe(false);
    expect(result.metricsAvailable).toEqual({ memory: true, cpu: true, storage: true });
    expect(result.system).toMatchObject({
      cpuCores: 8,
      cpuUsagePercent: 14,
      load1m: 1.25,
      memoryTotalMb: 15_872,
      memoryAvailableMb: 7_168,
      storageFreeMb: Math.floor(180_000_000 / 1024),
      lowStorage: false,
    });

    // Sorted by memory descending: gms (220,300) -> chat (65,536) -> gateway (32,000) -> rest alphabetically
    expect(result.apps[0]).toMatchObject({
      packageName: 'com.google.android.gms',
      category: 'system',
      updatedSystemApp: true,
      memoryPssKb: 220_300,
      processCount: 2,
      cpuPercent: 4.5,
      storageBytes: 210_000_000,
      running: true,
    });
    expect(result.apps[1]).toMatchObject({
      packageName: 'com.example.chat',
      category: 'user',
      versionName: '2.4.1',
      versionCode: 120,
      memoryPssKb: 65_536,
      cpuPercent: 0.7,
      storageBytes: 80_000_000,
    });
    // Non-matching `.link.gateway` fixture must not spoof Gateway digest
    const gw = result.apps.find((a) => a.packageName === 'org.example.link.gateway');
    expect(gw?.isLinkGateway).toBe(false);
    // Disabled user app
    const notes = result.apps.find((a) => a.packageName === 'com.example.notes');
    expect(notes).toMatchObject({
      enabled: false,
      stopped: true,
      running: false,
      memoryPssKb: null,
      cpuPercent: null,
      storageBytes: 10_600_000,
    });
  });

  it('filters by category, clamps limit, sorts before truncating, and keeps unmeasured metrics null', async () => {
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('cmd package list packages')) {
        return { stdout: SAMPLE_INVENTORY };
      }
      // Simulate unavailable meminfo/cpuinfo/diskstats
      return { stdout: 'sys.cores=8\n' };
    });

    const userOnly = await listPixelApps(mock.session, {
      filter: 'user',
      sortBy: 'name',
      limit: 2,
    });
    expect(userOnly.totalInstalled).toBe(5);
    expect(userOnly.totalMatched).toBe(3);
    expect(userOnly.truncated).toBe(true);
    expect(userOnly.apps.map((a) => a.packageName)).toEqual(['com.example.chat', 'com.example.notes']);
    expect(userOnly.metricsAvailable).toEqual({ memory: false, cpu: false, storage: false });
    expect(userOnly.apps[0]?.memoryPssKb).toBeNull();
    expect(userOnly.apps[0]?.cpuPercent).toBeNull();
    expect(userOnly.apps[0]?.storageBytes).toBeNull();
    expect(userOnly.apps[0]?.running).toBeNull();

    const clamped = await listPixelApps(mock.session, { limit: 99_999, includeResources: false });
    expect(clamped.limit).toBe(PIXEL_MAX_APPS_LIMIT);
  });

  it('ignores malformed diskstats arrays and invalid package names safely', () => {
    const pkgs = parseAppInventoryOutput('L3=bad package:1\nL3=../etc/passwd:2\nL3=com.example.ok:3\n');
    expect([...pkgs.keys()]).toEqual(['com.example.ok']);

    const res = parseAppResourcesOutput(
      'D.pkg=["com.example.ok"]\nD.app=[100,200]\nD.dat=[50]\nD.cac=[10]\n',
    );
    expect(res.storageAvailable).toBe(false);
    expect(res.storageByPackage.size).toBe(0);
  });

  it('kills the subprocess and fails with output_limit_exceeded if Android streams unbounded output', async () => {
    const bigChunk = new Uint8Array(128 * 1024).fill(0x41);
    const mock = createMockPixelSession(() => ({
      stdout: [bigChunk, bigChunk, bigChunk],
    }));
    const client = createPixelMaintenanceClient(mock.session);

    try {
      await client.listApps();
      expect.unreachable('expected output_limit_exceeded');
    } catch (err) {
      expect(isPixelMaintenanceError(err) && err.code).toBe('output_limit_exceeded');
    }
    expect(mock.killedCount()).toBeGreaterThanOrEqual(1);
    client.dispose();
  });
});
