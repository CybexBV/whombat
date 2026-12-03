import { HOST_WATCH_CHECKS } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { DEVICE_CHECKS } from '../../devices/home';
import '../../home/box-backup';
import { MAIL_CHECKS } from '../../home/mail-glance';
import { HOUSE_CHECKS } from '../../house/alerts';
import '../../managed/backup-key-inbox';
import '../../managed/link/notices';
import '../../managed/network-watch';
import '../../managed/own-address/notices';
import { spaceCheck } from '../accounts/mail';
import { KIND_MODULES } from '../kinds/index';
import { GENERIC_CHECKS } from '../panels';
import '../recipe/kind';
import { checkStartsOn, quietNow, reportUnregisteredChecks } from './defaults';
import { NO_QUIET } from './store';

const NOW = new Date('2026-10-30T10:00:00Z');

const lists = [
  GENERIC_CHECKS,
  DEVICE_CHECKS,
  MAIL_CHECKS,
  HOUSE_CHECKS,
  [spaceCheck('google'), spaceCheck('microsoft')],
  ...Object.values(KIND_MODULES).map((k) => k.checks ?? []),
  HOST_WATCH_CHECKS,
];

describe('checks that start off (watch-defaults.md)', () => {
  it('reads every list’s own decision', () => {
    expect(checkStartsOn('conn.answers')).toBe(true);
    expect(checkStartsOn('conn.read')).toBe(false);
    expect(checkStartsOn('fusebox.signin')).toBe(true);
    expect(checkStartsOn('fusebox.failing')).toBe(false);
    expect(checkStartsOn('fusebox.week_runs_out')).toBe(false);
    expect(checkStartsOn('device.readings')).toBe(false);
    expect(checkStartsOn('mail.count')).toBe(false);
    expect(checkStartsOn('files.space')).toBe(false);
    expect(checkStartsOn('host.disk.space_high')).toBe(true);
    expect(checkStartsOn('host.disk.wear_high')).toBe(false);
    expect(checkStartsOn('host.hint.system.updates')).toBe(false);
    expect(checkStartsOn('host.hint.guest.no_backup_job')).toBe(true);
    expect(checkStartsOn('qbittorrent.disconnected')).toBe(false);
    expect(checkStartsOn('frigate.camera_offline')).toBe(true);
    expect(checkStartsOn('hetzner.idle')).toBe(false);
    expect(checkStartsOn('cloudflare.domain_expiring')).toBe(false);
    expect(checkStartsOn('pbs.never_verified')).toBe(false);
    expect(checkStartsOn('house.leak')).toBe(true);
    expect(checkStartsOn('house.smoke')).toBe(true);
    expect(checkStartsOn('house.carbon_monoxide')).toBe(true);
    expect(checkStartsOn('house.gas_heat')).toBe(true);
    expect(checkStartsOn('house.cold_warm')).toBe(true);
    expect(checkStartsOn('house.source_down')).toBe(true);
    expect(checkStartsOn('house.low_battery')).toBe(false);
    expect(checkStartsOn('house.device_offline')).toBe(false);
    expect(checkStartsOn('house.door_open')).toBe(false);
    expect(checkStartsOn('house.warning')).toBe(false);
  });

  it('starts what nobody decided off and reports it once; servers’ checks follow the contract', () => {
    const report = vi.fn();
    reportUnregisteredChecks(report);
    try {
      expect(checkStartsOn('nope.unknown')).toBe(false);
      expect(checkStartsOn('nope.unknown')).toBe(false);
      expect(report.mock.calls).toEqual([['nope.unknown']]);
    } finally {
      reportUnregisteredChecks(null);
    }
    expect(checkStartsOn('host.some_new_rule')).toBe(true);
    expect(checkStartsOn('host.hint.some_new_kind')).toBe(false);
  });

  it('gives a check shared by several kinds one decision', () => {
    const seen = new Map<string, boolean>();
    for (const list of lists)
      for (const c of list) {
        const before = seen.get(c.check);
        if (before !== undefined) expect([c.check, c.startsOn]).toEqual([c.check, before]);
        seen.set(c.check, c.startsOn);
      }
  });

  it('starts most checks off', () => {
    const all = new Map(lists.flat().map((c) => [c.check, c.startsOn]));
    const on = [...all.values()].filter(Boolean).length;
    expect(on).toBeLessThan(all.size / 2);
  });

  it('is quiet by its rows until someone turns it on', () => {
    expect(quietNow(NO_QUIET, 'fusebox.used_up', 'tool:claude', NOW)).toBe(true);
    expect(quietNow(NO_QUIET, 'fusebox.signin', 'account:a', NOW)).toBe(false);
    const on = {
      ...NO_QUIET,
      ons: [{ ownerId: 'b', thingId: 'connection:c', checkId: 'fusebox.used_up', byId: null, at: NOW }],
    };
    expect(quietNow(on, 'fusebox.used_up', 'tool:claude', NOW)).toBe(false);
  });
});
