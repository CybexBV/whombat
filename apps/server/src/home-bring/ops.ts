/**
 * Whombat's answer to `homeBox.call` for bringing existing connections along to Whombat Home:
 * `bring.candidates`, `bring.begin` and `bring.handOver`.
 *
 * Answered for the Whombat's owner alone — never a member, an admin, or the assistant. The Whombat and the Home box
 * never communicate directly; the owner's app carries signed locks and sealed logins between the two sessions.
 */
import { randomBytes } from 'node:crypto';
import {
  BRING_CALL_NAMES,
  type BringBeginInput,
  BringBegun,
  BringCandidates,
  BringHandedOver,
  type BringHandOverInput,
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
import type { SessionScope } from '../managed/claim';
import type { SessionOpContext } from '../managed/dispatcher';
import { SECURITY_NOTICES } from '../managed/security-push';
import { isMemberSession, type SessionPrincipal } from '../managed/trust';
import type { TrustService } from '../managed/trust-service';
import type { Services } from '../services';
import { type HandOverAuditEntry, recordHandOverAudit } from './audit';
import { type HandOverDeps, handOverItems } from './logins';
import { listBringCandidates } from './targets';
import { type BringPasskeyPort, beginBring, verifyBringTicketAndTouch } from './tickets';

/** The three bring-along calls a Whombat answers in `homeBox.call`. */
export const HOME_BRING_CALLS: ReadonlySet<string> = new Set(BRING_CALL_NAMES);

export interface HomeBringOptions extends HandOverDeps {
  /** Override owner burrow ids (used in unit tests). */
  readonly burrowIds?: readonly string[];
  /** Override passkey step-up port (used in unit tests). */
  readonly passkeys?: BringPasskeyPort;
  /** Override signed audit recording (used in unit tests without Postgres). */
  readonly recordAudit?: (services: Services, entry: HandOverAuditEntry) => Promise<void>;
}

const answerOk = (output: unknown): HomeAnswer => ({ ok: true, api: HOME_API, output });
const answerErr = (error: HomeError): HomeAnswer => ({ ok: false, api: HOME_API, error });

/** The Whombat's owner: an enrolled owner account, never a member, an admin or the assistant. */
function isOwner(principal: SessionPrincipal): boolean {
  return (
    !isMemberSession(principal) &&
    !principal.assistant &&
    Boolean(principal.account) &&
    Boolean(principal.endpoint)
  );
}

/** The burrows this owner account owns on this Whombat (non-member active person principals). */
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

/** Answers one `bring.*` call over `homeBox.call` for the Whombat's owner. */
export async function answerHomeBring(
  services: Services,
  trust: TrustService,
  principal: SessionPrincipal,
  session: SessionScope | null,
  call: HomeBoxCallInput,
  options: HomeBringOptions = {},
): Promise<HomeAnswer> {
  const agreed = homeApiAgreement(call.api, HOME_API);
  if (!agreed.ok) {
    return answerErr({
      code: 'unsupported_version',
      homeBox: HOME_API,
      whoMustUpdate: agreed.whoMustUpdate,
    });
  }
  const parsed = readCall('whombat', call.call, call.input, call.api.minor, HOME_API.minor);
  if (!parsed.ok) return answerErr(parsed.error);
  if (!HOME_BRING_CALLS.has(parsed.call)) return answerErr({ code: 'unknown_call', call: parsed.call });
  if (HOME_CALLS[parsed.call].whombatOwner && !isOwner(principal)) {
    return answerErr({ code: 'not_allowed', need: 'owner' });
  }
  if (!principal.account) return answerErr({ code: 'not_allowed', need: 'owner' });

  if (parsed.call === 'bring.candidates') {
    const burrowIds = options.burrowIds ?? (await ownerBurrowIds(services, principal.account.id));
    const listed = await listBringCandidates(services, burrowIds, options);
    return answerOk(BringCandidates.parse(listed));
  }

  if (parsed.call === 'bring.begin') {
    const res = await beginBring(
      services,
      trust,
      principal,
      session,
      parsed.input as BringBeginInput,
      options,
    );
    if (!res.ok) return answerErr({ code: 'bring', problem: res.problem });
    return answerOk(BringBegun.parse(res.output));
  }

  // `bring.handOver`
  const input = parsed.input as BringHandOverInput;
  const verified = await verifyBringTicketAndTouch(services, trust, principal, session, input, options);
  if (!verified.ok) return answerErr({ code: 'bring', problem: verified.problem });

  const burrowIds = options.burrowIds ?? (await ownerBurrowIds(services, principal.account.id));
  const outcomes = await handOverItems(
    services,
    burrowIds,
    {
      box: verified.ticket.box,
      home: verified.ticket.home,
      items: input.items,
    },
    options,
  );

  const recordAudit = options.recordAudit ?? recordHandOverAudit;
  const items: Array<
    | { status: 'sealed'; login: Extract<(typeof outcomes)[number], { status: 'sealed' }>['login'] }
    | { status: 'problem'; problem: Extract<(typeof outcomes)[number], { status: 'problem' }>['problem'] }
  > = [];
  let sealedCount = 0;

  for (const outcome of outcomes) {
    if (outcome.status === 'problem') {
      items.push({ status: 'problem', problem: outcome.problem });
      continue;
    }
    await recordAudit(services, {
      row: outcome.audit.row,
      accountId: principal.account.id,
      family: outcome.audit.family,
      loginKind: outcome.audit.loginKind,
      home: verified.ticket.home,
      box: verified.ticket.box,
      ...(outcome.audit.deviceName !== undefined ? { deviceName: outcome.audit.deviceName } : {}),
      lang: call.lang,
    });
    // Log only non-secret identifiers — never the ticket, login, password, username, key or sealed bytes.
    services.log.info(
      {
        connection: outcome.audit.row.id,
        family: outcome.audit.family,
        box: verified.ticket.box,
        login: outcome.audit.loginKind,
      },
      'home-bring: sealed a connection login for a Home box',
    );
    sealedCount += 1;
    items.push({ status: 'sealed', login: outcome.login });
  }

  // Once each yes: the app asks for one connection at a time.
  if (sealedCount > 0 && !verified.ticket.noticed) {
    verified.ticket.noticed = true;
    void trust.push
      ?.security(
        [principal.account.id],
        `bring-handed-over:${randomBytes(8).toString('hex')}`,
        SECURITY_NOTICES.connectionsShared,
      )
      .catch((err: unknown) => {
        // The next login that leaves with this yes tries again.
        verified.ticket.noticed = false;
        services.log.warn({ err: String(err) }, 'home-bring: the shared-connections notice was not pushed');
      });
  }

  return answerOk(BringHandedOver.parse({ items }));
}

export const HOME_BRING_SESSION_HANDLERS = {
  'homeBox.call': (c: SessionOpContext, input: HomeBoxCallInput) =>
    answerHomeBring(c.services, c.trust, c.principal, c.session, input),
} as const;
