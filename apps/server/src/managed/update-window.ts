/**
 * When to update (docs/decisions/update-window.md): the hours in which the box installs updates. The box's manager
 * keeps them and holds every update until they open; the runtime only passes the owner's choice on, in the Whombat's
 * own time zone (the burrow's), and signs it into the appliance's audit log once the manager took it. The manager then
 * pushes its facts, which move This Whombat's updates. “Update now” for an update waiting for the hours is
 * `appliance.update.install` (`update-ask.ts`).
 *
 * - `appliance.update.window {anyTime, start, end}` → `{window}`: the setting the manager now keeps.
 * A manager that can't keep it (no `window` in its facts, or 404) answers `not_implemented`.
 */
import { LOCAL_API_VERSION } from '@whombat/control-contracts/local';
import type {
  ApplianceUpdateWindowInput,
  ApplianceUpdateWindowOutput,
  UpdateWindowAuditPayload,
} from '@whombat/protocol/session';
import { tServer } from '../i18n/catalog';
import { accountLocale } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import { appendApplianceEvent } from './audit';
import type { SessionOpContext } from './dispatcher';
import { hostTimeZone } from './host-metrics';
import { ManagerCallError } from './ports';
import { SessionOpError } from './session-error';

async function localeOf(c: SessionOpContext, accountId: string): Promise<string | null> {
  return accountLocale(c.services, accountId).catch(() => null);
}

export const UPDATE_WINDOW_SESSION_HANDLERS = {
  'appliance.update.window': async (
    c: SessionOpContext,
    input: ApplianceUpdateWindowInput,
  ): Promise<ApplianceUpdateWindowOutput> => {
    const account = c.principal.account;
    if (!account) throw new ApiError('unauthorized', 'Enroll this device first.');
    const manager = c.manager;
    // Only a manager that says it keeps the hours holds updates for them; offering the choice elsewhere would be a
    // promise nothing keeps.
    if (!manager?.updateWindow || c.facts.update?.window === undefined)
      throw new SessionOpError(
        'not_implemented',
        tServer(await localeOf(c, account.id), 'managed.updateWindow.unavailable'),
      );
    if (input.start === input.end)
      throw new ApiError(
        'bad_request',
        tServer(await localeOf(c, account.id), 'managed.updateWindow.sameHour'),
      );
    const timeZone = await hostTimeZone(c.services.db, account.id);
    let window: ApplianceUpdateWindowOutput['window'];
    try {
      ({ window } = await manager.updateWindow({
        v: LOCAL_API_VERSION,
        anyTime: input.anyTime,
        start: input.start,
        end: input.end,
        timeZone,
      }));
    } catch (err) {
      const locale = await localeOf(c, account.id);
      if (err instanceof ManagerCallError && err.status === 404)
        throw new SessionOpError('not_implemented', tServer(locale, 'managed.updateWindow.unavailable'));
      c.services.log.warn({ err: String(err).slice(0, 200) }, 'update: the owner’s hours didn’t get through');
      throw new SessionOpError('unavailable', tServer(locale, 'managed.updateWindow.noAnswer'));
    }
    const payload: UpdateWindowAuditPayload = { byAccountId: account.id, ...window };
    try {
      await c.services.pipeline.transactAccount(async (tx) => {
        await appendApplianceEvent(tx, c.services.custody, {
          type: 'update.window_set',
          actorAccountId: account.id,
          endpointId: c.principal.endpoint?.id ?? null,
          payload,
          at: c.services.clock(),
        });
      });
    } catch (err) {
      // A lost record is logged: the change holds either way.
      c.services.log.error(
        { err: String(err).slice(0, 200), type: 'update.window_set' },
        'update: the owner’s choice wasn’t recorded in the audit log',
      );
    }
    c.services.log.info(
      { anyTime: window.anyTime, start: window.start, end: window.end, timeZone: window.timeZone },
      'update: the owner changed When to update',
    );
    return { window };
  },
};
