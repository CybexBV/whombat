import { HOME_API, HomeBackups } from '@whombat/home-api';
import type { HomeBoxSettings } from '@whombat/home-api/v2';
import { FAKE_RECOVERY_CODE, type FakeHomeBox } from '../homeBox/fake';

/** Share the fixture's archives and code with the fake that answers backup.restore. */
export async function fakeHomeBackups(home: FakeHomeBox) {
  const { body } = await home.call({ api: HOME_API, lang: 'en', call: 'backups', input: {} });
  const result = HomeBackups.parse((body as { output: unknown }).output);
  return { backups: result.backups.reverse() };
}

export const fakeRecoveryCheck = (input: Record<string, unknown>) => ({
  valid: input.recoveryCode === FAKE_RECOVERY_CODE,
});

/** The standalone and hosted apps see the same nightly backup and update in this scenario. */
export function fakeMaintenance(
  settings: HomeBoxSettings,
  now: Date,
  options?: { backupLate?: boolean; updateWentBack?: boolean },
) {
  const late = options?.backupLate && settings.backups.last;
  const clock = Math.min(now.getTime(), Date.parse(settings.backups.next));
  return {
    ...settings,
    updates: { ...settings.updates, ...(options?.updateWentBack && { state: 'went_back' as const }) },
    ...(late && {
      backups: {
        ...settings.backups,
        last: { ...late, at: new Date(clock - 60 * 3_600_000).toISOString() },
      },
    }),
  };
}
