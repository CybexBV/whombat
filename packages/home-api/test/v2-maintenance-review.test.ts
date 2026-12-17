import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, MEDIA_ANSWERS, MEDIA_REFS } from '../src/v2/examples.js';
import {
  askerRefusal,
  HOME_CALLS,
  HOME_MAINTENANCE_MINOR,
  HOME_MAINTENANCE_REVIEW_MINOR,
  MAINTENANCE_CALL_ROUTES,
  MAINTENANCE_REASON_TERMS,
  MaintenanceConfirmOutput,
  MaintenanceOutput,
  MaintenanceRow,
  MaintenanceStep,
  MaintenanceTotals,
  maintenanceView,
  readCall,
} from '../src/v2/index.js';

const AT = HOME_MAINTENANCE_REVIEW_MINOR;
const review = CALL_EXAMPLES['migration.maintenance'].output;
const [purge, backup, shell] = review.rows;

/**
 * Home's maintenance rules as Bring in judges them (`home-import`'s `automations/maintenance.ts`): service, effect,
 * outcome. Each must have a reason with the same effect and outcome.
 */
const HOME_RULES = [
  ['recorder.purge', 'history_kept', 'obsolete', 'own_history'],
  ['recorder.purge_entities', 'history_kept', 'stays', 'chosen_history'],
  ['recorder.disable', 'history_kept', 'stays', 'history_pause'],
  ['automation.reload', 'none', 'obsolete', 'applied_on_save'],
  ['logger.set_level', 'none', 'obsolete', 'own_logs'],
  ['homeassistant.save_persistent_states', 'none', 'obsolete', 'saves_state'],
  ['homeassistant.restart', 'system_restarted', 'obsolete', 'self_restarting'],
  ['hassio.host_reboot', 'system_restarted', 'stays', 'host_power'],
  ['backup.create', 'backup_made', 'home_feature', 'own_backups'],
  ['hassio.restore_full', 'unknown', 'stays', 'never_restores'],
  ['homeassistant.update_entity', 'reading_refreshed', 'home_feature', 'read_schedule'],
  ['persistent_notification.dismiss_all', 'notifications_cleared', 'obsolete', 'no_notification_list'],
  ['update.skip', 'software_updated', 'obsolete', 'own_updates'],
  ['update.install', 'device_updated', 'stays', 'device_firmware'],
  ['shell_command.*', 'unknown', 'stays', 'runs_code'],
] as const;

describe('Home API 2.35: the maintenance review', () => {
  it('is read by owners and admins and confirmed by the owner at home or on the box’s own Link', () => {
    expect(HOME_MAINTENANCE_REVIEW_MINOR).toBe(35);
    expect(HOME_MAINTENANCE_REVIEW_MINOR).not.toBe(HOME_MAINTENANCE_MINOR);
    expect(askerRefusal('migration.maintenance', { who: 'person', role: 'member' })).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
    expect(askerRefusal('migration.maintenance', { who: 'person', role: 'admin' })).toBeNull();
    expect(askerRefusal('migration.maintenance.confirm', { who: 'person', role: 'admin' })).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(HOME_CALLS['migration.maintenance.confirm'].changes).toBe('home_records');
    expect(MAINTENANCE_CALL_ROUTES['migration.maintenance.confirm']).toEqual(['home_network', 'own_link']);
    expect(maintenanceView(AT, { role: 'owner', route: 'whombat' })).toEqual({ read: true, confirm: false });
    expect(maintenanceView(AT, { role: 'owner', route: 'home_network' })).toEqual({
      read: true,
      confirm: true,
    });
    expect(maintenanceView(AT, { role: 'member', route: 'home_network' })).toEqual({
      read: false,
      confirm: false,
    });
    expect(maintenanceView(AT - 1, { role: 'owner', route: 'home_network' })).toEqual({
      read: false,
      confirm: false,
    });
  });

  it('gives each of Home’s rules a reason with the same effect and outcome', () => {
    for (const [service, effect, outcome, reason] of HOME_RULES) {
      expect(MAINTENANCE_REASON_TERMS[reason], service).toEqual({ effect, outcome });
      expect(
        MaintenanceStep.safeParse({ path: 'actions[0]', service, effect, outcome, reason }).success,
      ).toBe(true);
    }
    const used = new Set(HOME_RULES.map((r) => r[3]));
    expect(Object.keys(MAINTENANCE_REASON_TERMS).filter((r) => !used.has(r as never))).toEqual([]);
    // A reason never goes with another effect or outcome.
    expect(
      MaintenanceStep.safeParse({
        path: 'actions[0]',
        service: 'recorder.purge',
        effect: 'history_kept',
        outcome: 'obsolete',
        reason: 'chosen_history',
      }).success,
    ).toBe(false);
  });

  it('copies no value, entity, template or file: only places, services and codes', () => {
    const step = purge.steps[0];
    for (const path of [
      'actions[0].data.entity_id',
      "actions[0]{{ states('x') }}",
      '/config/automations.yaml',
    ])
      expect(MaintenanceStep.safeParse({ ...step, path }).success, path).toBe(false);
    for (const service of ['shell_command.wipe_disk --all', 'rest_command', 'Recorder.Purge'])
      expect(MaintenanceStep.safeParse({ ...step, service }).success, service).toBe(false);
    expect(MaintenanceStep.safeParse({ ...step, path: 'sequence[2].choose[1].sequence[0]' }).success).toBe(
      true,
    );
    expect(MaintenanceRow.safeParse({ ...purge, id: 'automation.nightly_purge' }).success).toBe(false);
    expect(MaintenanceRow.safeParse({ ...purge, sourceFile: 'automations.yaml' }).success).toBe(false);
  });

  it('counts every source and every job once', () => {
    const totals = review.totals;
    expect(MaintenanceTotals.parse(totals)).toEqual(totals);
    expect(MaintenanceTotals.safeParse({ ...totals, notMaintenance: 37 }).success).toBe(false);
    expect(MaintenanceTotals.safeParse({ ...totals, obsolete: 2 }).success).toBe(false);
    expect(MaintenanceTotals.safeParse({ ...totals, confirmed: 3 }).success).toBe(false);
    expect(MaintenanceOutput.parse({ status: 'none' })).toEqual({ status: 'none' });
  });

  it('keeps an obsolete job until the owner confirms it, and a job that stays never needs it', () => {
    expect(MaintenanceRow.safeParse({ ...purge, needsOwner: false }).success).toBe(false);
    expect(MaintenanceRow.safeParse({ ...shell, needsOwner: true }).success).toBe(false);
    expect(
      MaintenanceRow.safeParse({ ...shell, confirmed: { at: '2026-12-17T20:15:00+01:00' } }).success,
    ).toBe(false);
    expect(MaintenanceConfirmOutput.parse(MEDIA_ANSWERS.confirmStays)).toEqual(MEDIA_ANSWERS.confirmStays);
    const confirm = CALL_EXAMPLES['migration.maintenance.confirm'];
    expect(MaintenanceConfirmOutput.parse(confirm.output)).toEqual(confirm.output);
    expect(MaintenanceConfirmOutput.safeParse({ ...confirm.output, row: { ...shell } }).success).toBe(false);
    const { revision: _revision, ...unnamed } = confirm.input;
    expect(readCall('home_box', 'migration.maintenance.confirm', unnamed, AT, AT).ok).toBe(false);
  });

  it('reads its outcome from its strongest step, mixed when it does more', () => {
    expect(MaintenanceRow.parse(backup)).toEqual(backup);
    expect(
      MaintenanceRow.safeParse({ ...backup, maintenance: 'obsolete', outcome: 'obsolete' }).success,
    ).toBe(false);
    expect(MaintenanceRow.safeParse({ ...backup, outcome: 'mixed' }).success).toBe(true);
    expect(MaintenanceRow.safeParse({ ...backup, outcome: 'stays' }).success).toBe(false);
    expect(MaintenanceRow.safeParse({ ...backup, effects: ['backup_made'] }).success).toBe(false);
    // A script is a part of the ledger, an automation an original.
    expect(MaintenanceRow.safeParse({ ...shell, ref: MEDIA_REFS.purge }).success).toBe(false);
    expect(MaintenanceRow.safeParse({ ...purge, source: 'script' }).success).toBe(false);
  });
});
