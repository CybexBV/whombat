/**
 * Whombat's answer to `homeBox.call` (docs/decisions/home.md): the move from Home Assistant's own two calls, for the
 * Whombat's owner. `ha.candidates` lists the Home Assistants this Whombat's connections reach, each tested live, and
 * `ha.handOver` makes the Home box a token of its own in one of them, which the person's app gives the Home box. The
 * Whombat links no Home box and never reaches one: the dispatcher refuses every other `homeBox.call` before it gets
 * here.
 */
import {
  type HaHandOverInput,
  HOME_API,
  HOME_CALLS,
  type HomeAnswer,
  type HomeError,
  homeApiAgreement,
  readCall,
} from '@whombat/home-api/v2';
import type { HomeBoxCallInput } from '@whombat/protocol/session';
import { and, eq, isNull } from 'drizzle-orm';
import { principals } from '../db/schema/index';
import type { SessionOpContext } from '../managed/dispatcher';
import { isMemberSession, type SessionPrincipal } from '../managed/trust';
import type { Services } from '../services';
import { type HaHandoverOptions, handOverHomeAssistant, listHaCandidates } from './ha-handover';

/** The two calls a Whombat still answers in `homeBox.call`. */
export const HA_HANDOVER_CALLS: ReadonlySet<string> = new Set(['ha.candidates', 'ha.handOver']);

const answerOk = (output: unknown): HomeAnswer => ({ ok: true, api: HOME_API, output });
const answerErr = (error: HomeError): HomeAnswer => ({ ok: false, api: HOME_API, error });

/** The Whombat's owner: a person signed in with the account, not a member and not the assistant. */
function isOwner(principal: SessionPrincipal): boolean {
  return !isMemberSession(principal) && !principal.assistant && Boolean(principal.account);
}

/** The burrows this account owns on this Whombat (non-member, active person principals). */
async function ownerBurrowIds(services: Services, accountId: string): Promise<string[]> {
  const rows = await services.db
    .select({ burrowId: principals.burrowId })
    .from(principals)
    .where(
      and(
        eq(principals.accountId, accountId),
        eq(principals.kind, 'person'),
        isNull(principals.memberAccess),
        isNull(principals.memberRemovedAt),
      ),
    );
  return [...new Set(rows.map((r) => r.burrowId))];
}

/** Answers one `homeBox.call` for the move from Home Assistant. */
export async function answerHaHandOver(
  services: Services,
  principal: SessionPrincipal,
  call: HomeBoxCallInput,
  options: HaHandoverOptions = {},
): Promise<HomeAnswer> {
  const agreed = homeApiAgreement(call.api, HOME_API);
  if (!agreed.ok)
    return answerErr({ code: 'unsupported_version', homeBox: HOME_API, whoMustUpdate: agreed.whoMustUpdate });
  const parsed = readCall('whombat', call.call, call.input, call.api.minor, HOME_API.minor);
  if (!parsed.ok) return answerErr(parsed.error);
  if (!HA_HANDOVER_CALLS.has(parsed.call)) return answerErr({ code: 'unknown_call', call: parsed.call });
  if (HOME_CALLS[parsed.call].whombatOwner && !isOwner(principal))
    return answerErr({ code: 'not_allowed', need: 'owner' });

  const scoped: HaHandoverOptions =
    options.burrowIds !== undefined || !principal.account
      ? options
      : { ...options, burrowIds: await ownerBurrowIds(services, principal.account.id) };

  if (parsed.call === 'ha.candidates') return answerOk(await listHaCandidates(services, scoped));
  const input = parsed.input as HaHandOverInput;
  const res = await handOverHomeAssistant(services, input.connection, input.box, input.home ?? '', scoped);
  return res.ok ? answerOk(res.output) : answerErr(res.error);
}

export const HA_HANDOVER_SESSION_HANDLERS = {
  'homeBox.call': (c: SessionOpContext, input: HomeBoxCallInput) =>
    answerHaHandOver(c.services, c.principal, input),
} as const;
