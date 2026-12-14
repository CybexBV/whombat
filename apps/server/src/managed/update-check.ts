/**
 * The owner's “Check for updates” (docs/decisions/check-for-updates.md): the box looks for a newer release now instead
 * of at its next hourly look. The manager does the looking and offers what it finds as any update: a release still
 * waits for the owner where “Ask before updating” is on. The runtime only asks and says what came of it; the manager
 * then pushes its facts, which move This Whombat's updates.
 *
 * - `appliance.update.check {}` → `{outcome}`: `found`, `upToDate`, `nothingNewer` or `refused`.
 * A manager that can't check on demand (none here, or 404) answers `not_implemented`; one that couldn't read the release
 * list or reach control, `unavailable`.
 *
 * The box asks the same of its own accord while one of its projects' steps has landed and waits for Beta
 * (`askOwnUpdateCheck`, docs/decisions/projects.md); the manager still decides whether and when it installs.
 */
import type { UpdateCheckResponse, UpdateFacts } from '@whombat/control-contracts/local';
import type { ApplianceUpdateCheckInput, ApplianceUpdateCheckOutput } from '@whombat/protocol/session';
import { tServer } from '../i18n/catalog';
import { accountLocale } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import type { SessionOpContext } from './dispatcher';
import { ManagerCallError } from './ports';
import { SessionOpError } from './session-error';

/** A refusal in the owner's language. */
async function refusal(
  c: SessionOpContext,
  accountId: string,
  code: 'not_implemented' | 'unavailable',
): Promise<SessionOpError> {
  const locale = await accountLocale(c.services, accountId).catch(() => null);
  const key = code === 'not_implemented' ? 'managed.updateCheck.unavailable' : 'managed.updateCheck.noAnswer';
  return new SessionOpError(code, tServer(locale, key));
}

/**
 * What came of a check, from the manager's answer and its last facts: a release it started or queued was found; one it
 * won't take was refused; otherwise nothing newer — up to date unless an update is already under way.
 */
export function updateCheckOutcome(
  res: Pick<UpdateCheckResponse, 'decision'>,
  update: Pick<UpdateFacts, 'candidate'> | null | undefined,
): ApplianceUpdateCheckOutput['outcome'] {
  if (res.decision === 'started' || res.decision === 'queued') return 'found';
  if (res.decision === 'refused') return 'refused';
  return update?.candidate ? 'nothingNewer' : 'upToDate';
}

export const UPDATE_CHECK_SESSION_HANDLERS = {
  'appliance.update.check': async (
    c: SessionOpContext,
    _input: ApplianceUpdateCheckInput,
  ): Promise<ApplianceUpdateCheckOutput> => {
    const account = c.principal.account;
    if (!account) throw new ApiError('unauthorized', 'Enroll this device first.');
    const manager = c.manager;
    if (!manager?.updateCheck) throw await refusal(c, account.id, 'not_implemented');
    let res: UpdateCheckResponse;
    try {
      res = await manager.updateCheck();
    } catch (err) {
      if (err instanceof ManagerCallError && err.status === 404)
        throw await refusal(c, account.id, 'not_implemented');
      c.services.log.warn({ err: String(err).slice(0, 200) }, 'update: the owner’s check didn’t get through');
      throw await refusal(c, account.id, 'unavailable');
    }
    const outcome = updateCheckOutcome(res, c.facts.update);
    c.services.log.info(
      { result: res.result, decision: res.decision ?? null, outcome },
      'update: the owner checked',
    );
    return { outcome };
  },
};

type OwnCheck = () => Promise<Pick<UpdateCheckResponse, 'result' | 'decision'>>;

const ownChecks = new WeakMap<Services, OwnCheck>();

/**
 * Remembers how this box asks its manager to look for an update of its own accord: only a real box's manager (a
 * development box's stand-in has nothing to look for), and only one that can check on demand.
 */
export function useOwnUpdateCheck(
  services: Services,
  manager: { updateCheck?(): Promise<UpdateCheckResponse> } | null | undefined,
): void {
  const check = manager?.updateCheck?.bind(manager);
  if (check) ownChecks.set(services, check);
  else ownChecks.delete(services);
}

/** Whether this box can ask its manager to look for an update of its own accord. */
export const ownUpdateCheckOn = (services: Services): boolean => ownChecks.has(services);

/**
 * Asks the manager to look for an update now, as the owner's button does; what it does with what it finds stays its
 * own (the owner's update window and “Ask before updating” hold). Null when there is no manager to ask or it didn't
 * answer; a manager that can't check on demand isn't asked again until the next start.
 */
export async function askOwnUpdateCheck(
  services: Services,
): Promise<Pick<UpdateCheckResponse, 'result' | 'decision'> | null> {
  const check = ownChecks.get(services);
  if (!check) return null;
  try {
    return await check();
  } catch (err) {
    if (err instanceof ManagerCallError && err.status === 404) ownChecks.delete(services);
    services.log.warn(
      {
        err:
          err instanceof ManagerCallError
            ? `manager ${err.status}`
            : err instanceof Error
              ? err.name
              : 'error',
      },
      'update: the box’s own check didn’t get through',
    );
    return null;
  }
}
