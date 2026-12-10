/**
 * The battery's charge limit (docs/decisions/battery-care.md): the level a plugged-in battery stops charging at, 80 %
 * unless the owner chose another. The box's manager keeps the choice and root gives it to the firmware; the runtime
 * only passes the owner's choice on and signs it into the appliance's audit log once the manager took it. The next
 * `host.metrics` sample (10 s) shows it in `power.chargeControl`, and the firmware's own limit in `power.chargeLimit`.
 *
 * - `host.battery.set {chargeLimit}` → `{chargeLimit}`: the level the manager now keeps.
 * A manager that keeps no choice (404) answers `not_implemented`; a machine whose battery takes no limit (409) `conflict`.
 */
import { LOCAL_API_VERSION, MANAGER_PATHS } from '@whombat/control-contracts/local';
import type {
  BatteryAuditPayload,
  HostBatterySetInput,
  HostBatterySetOutput,
} from '@whombat/protocol/session';
import { tServer } from '../i18n/catalog';
import { accountLocale } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import { appendApplianceEvent } from './audit';
import type { SessionOpContext } from './dispatcher';
import { ManagerCallError } from './ports';
import { SessionOpError } from './session-error';

/** How long the runtime waits for the manager: it writes one small file. */
export const HOST_BATTERY_TIMEOUT_MS = 5_000;

async function localeOf(c: SessionOpContext, accountId: string): Promise<string | null> {
  return accountLocale(c.services, accountId).catch(() => null);
}

/** The manager's answer, or a refusal in the person's words. */
async function keep(
  c: SessionOpContext,
  accountId: string,
  chargeLimit: number,
): Promise<HostBatterySetOutput['chargeLimit']> {
  const manager = c.manager;
  if (!manager?.hostBattery)
    throw new SessionOpError(
      'not_implemented',
      tServer(await localeOf(c, accountId), 'managed.battery.unavailable'),
    );
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ManagerCallError(MANAGER_PATHS.hostBattery, 0, 'unreachable', 'battery: timed out')),
      HOST_BATTERY_TIMEOUT_MS,
    );
  });
  try {
    const answer = await Promise.race([manager.hostBattery({ v: LOCAL_API_VERSION, chargeLimit }), timeout]);
    return answer.chargeLimit;
  } catch (err) {
    const locale = await localeOf(c, accountId);
    if (err instanceof ManagerCallError && err.status === 404)
      throw new SessionOpError('not_implemented', tServer(locale, 'managed.battery.unavailable'));
    if (err instanceof ManagerCallError && err.status === 409)
      throw new SessionOpError('conflict', tServer(locale, 'managed.battery.noLimit'), {
        code: 'no_charge_limit',
      });
    c.services.log.warn(
      { err: String(err).slice(0, 200) },
      'battery: the owner’s charge limit didn’t get through',
    );
    throw new SessionOpError('unavailable', tServer(locale, 'managed.battery.noAnswer'));
  } finally {
    clearTimeout(timer);
  }
}

export async function hostBatterySetOp(
  c: SessionOpContext,
  input: HostBatterySetInput,
): Promise<HostBatterySetOutput> {
  const account = c.principal.account;
  if (!account) throw new ApiError('unauthorized', 'Enroll this device first.');
  const chargeLimit = await keep(c, account.id, input.chargeLimit);
  const payload: BatteryAuditPayload = { byAccountId: account.id, chargeLimit };
  try {
    await c.services.pipeline.transactAccount(async (tx) => {
      await appendApplianceEvent(tx, c.services.custody, {
        type: 'battery.charge_limit_set',
        actorAccountId: account.id,
        endpointId: c.principal.endpoint?.id ?? null,
        payload,
        at: c.services.clock(),
      });
    });
  } catch (err) {
    // A lost record is logged: the change holds either way.
    c.services.log.error(
      { err: String(err).slice(0, 200), type: 'battery.charge_limit_set' },
      'battery: the owner’s choice wasn’t recorded in the audit log',
    );
  }
  c.services.log.info({ chargeLimit }, 'battery: the owner chose the charge limit');
  return { chargeLimit };
}
