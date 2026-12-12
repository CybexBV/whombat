import { HOME_API, HomeBackups } from '@whombat/home-api';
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
