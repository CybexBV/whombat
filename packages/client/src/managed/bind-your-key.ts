/**
 * Binds an `app.whombat.com` personal passkey hint to the signed-in account (`PUT /v1/auth/your-key`).
 * Kept in its own leaf module so callers that do not classify Home boxes avoid pulling `@whombat/home-api`.
 */
import { type ControlApi, ControlError, type SetYourKeyBody, type YourKeyHint } from './control';

const BIND_YOUR_KEY_DELAYS_MS = [250, 500, 1000, 1500, 2000] as const;

/**
 * Binds an `app.whombat.com` personal passkey hint to the signed-in account (`PUT /v1/auth/your-key`).
 * Because a Whombat forwards a brand-new list to Control asynchronously (`passkey.record.put`), retries briefly on
 * `passkey_unknown` so the binding still lands as soon as the box's record reaches Control. Never throws.
 */
export async function bindYourKey(
  control: Partial<Pick<ControlApi, 'setYourKey'>> | null | undefined,
  bind: SetYourKeyBody | null | undefined,
  options?: {
    delaysMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<YourKeyHint | null> {
  if (!control?.setYourKey || !bind) return null;
  const delays = options?.delaysMs ?? BIND_YOUR_KEY_DELAYS_MS;
  const sleep = options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await control.setYourKey(bind);
    } catch (error) {
      const unknown = error instanceof ControlError && error.reason === 'passkey_unknown';
      const delay = delays[attempt];
      if (!unknown || delay === undefined) return null;
      await sleep(delay);
    }
  }
  return null;
}
