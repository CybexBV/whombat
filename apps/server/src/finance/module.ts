/**
 * Finance's switch and who may use it (docs/decisions/finance.md, docs/architecture/finance.md).
 *
 * Finance is the box owner's: every route checks the caller with `financeOwner` (a member or an admin is refused even
 * when a session lets the request through), and every command checks its actor with `financeActor` (the owner; an
 * agent only in the owner's own turn; Whombat's own signers for Finance's own background work). While the module is
 * off, only `finance.status` and `finance.setEnabled` answer; everything else is refused with `finance_off`, and no
 * command writes. `financeRoute` and `financeCommand` put these checks in front of every handler, so a later part of
 * Finance gets them by being written with them.
 */
import {
  type AnyEndpoint,
  type FinanceChangeArea,
  type FinanceErrorCode,
  type JsonValue,
  topics,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import { type ApplyContext, type CommandDef, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { financeModule, principals } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError } from '../lib/errors';
import { type Handler, type RouteDef, type RouteOptions, route } from '../routes/define';

/** The refusal Finance gives, with its code in `details.code` (the apps say it in their own words). */
export function financeError(
  code: FinanceErrorCode,
  message: string,
  details: Record<string, JsonValue> = {},
): ApiError {
  const status: ApiError['code'] =
    code === 'owner_only'
      ? 'not_allowed'
      : code === 'too_large'
        ? 'too_large'
        : code === 'not_built'
          ? 'not_implemented'
          : code === 'upload_mismatch'
            ? 'bad_request'
            : 'conflict';
  return code === 'owner_only'
    ? ownerOnlyError(message)
    : new ApiError(status, message, { details: { ...details, code } });
}

const OWNER_ONLY = 'Finance is for the owner of this Whombat only.';
const FINANCE_OFF = 'Finance is off on this Whombat. Turn it on in Settings → Finance.';

/** A change made against an older version: `conflict` with the object as it is now. */
export function staleError(current: JsonValue): ApiError {
  return financeError('stale', 'This changed on another device. Look at it again.', { current });
}

/** Whether Finance is on. No row means off: a box without Finance looks as it did. */
export async function financeEnabled(db: Db | Tx, burrowId: string): Promise<boolean> {
  const [row] = await db
    .select({ enabled: financeModule.enabled })
    .from(financeModule)
    .where(eq(financeModule.burrowId, burrowId));
  return row?.enabled ?? false;
}

/** Refuses with `finance_off` while Finance is off. */
export async function requireFinanceOn(db: Db | Tx, burrowId: string): Promise<void> {
  if (!(await financeEnabled(db, burrowId))) throw financeError('finance_off', FINANCE_OFF);
}

/**
 * The caller must be the box's owner: a person who is not a member (an admin is a member too) and who is the box's
 * person. Sessions already keep Finance from members and admins; this is the check that holds whatever reaches it.
 */
export async function financeOwner(db: Db | Tx, access: BurrowAccess): Promise<void> {
  const p = access.principal;
  if (p.kind !== 'person' || p.memberAccess !== null || p.system !== null)
    throw financeError('owner_only', OWNER_ONLY);
  const owner = await thePerson(db, access.burrow.id);
  if (owner?.id !== p.id) throw financeError('owner_only', OWNER_ONLY);
}

/**
 * A command's actor must be the owner; an agent only in the owner's own turn (on the owner's behalf, not asked by a
 * member); Whombat's own signers (a `system` principal) for Finance's own background work, such as mail intake.
 * Returns the owner's id, which Finance's realtime events go to.
 */
export async function financeActor(tx: Tx, ctx: ApplyContext): Promise<string> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner) throw financeError('owner_only', OWNER_ONLY);
  if (ctx.actor.kind === 'person') {
    if (ctx.actor.id !== owner.id) throw financeError('owner_only', OWNER_ONLY);
    return owner.id;
  }
  const [row] = await tx
    .select({ system: principals.system, burrowId: principals.burrowId })
    .from(principals)
    .where(eq(principals.id, ctx.actor.id));
  if (row?.burrowId !== ctx.burrow.id) throw financeError('owner_only', OWNER_ONLY);
  if (row.system !== null) return owner.id;
  if (ctx.onBehalfOf.principalId === owner.id && !ctx.onBehalfOf.askedById) return owner.id;
  throw financeError('owner_only', OWNER_ONLY);
}

/** What a Finance command's `apply` gets besides its input: the owner's id, for its realtime event. */
export interface FinanceApply {
  ownerId: string;
}

/**
 * A Finance command: the actor is checked (`financeActor`) and, unless `whileOff`, the module must be on; then
 * `apply` runs with the owner's id.
 */
export function financeCommand<S extends z.ZodType, R>(def: {
  name: string;
  schema: S;
  whileOff?: boolean;
  requiredKey?: CommandDef<S, R>['requiredKey'];
  apply: (tx: Tx, ctx: ApplyContext, input: z.output<S>, finance: FinanceApply) => Promise<R>;
}): CommandDef<S, R> {
  return defineCommand({
    name: def.name,
    schema: def.schema,
    ...(def.requiredKey ? { requiredKey: def.requiredKey } : {}),
    async apply(tx, ctx, input) {
      const ownerId = await financeActor(tx, ctx);
      if (!def.whileOff) await requireFinanceOn(tx, ctx.burrow.id);
      return def.apply(tx, ctx, input, { ownerId });
    },
  });
}

/**
 * A Finance route: the caller must be the owner and, unless `whileOff`, the module must be on. Every Finance endpoint
 * is registered through this.
 */
export function financeRoute<E extends AnyEndpoint>(
  endpoint: E,
  handler: Handler<E>,
  options: RouteOptions & { whileOff?: boolean } = {},
): RouteDef {
  const { whileOff, ...rest } = options;
  return route(
    endpoint,
    async (ctx) => {
      await financeOwner(ctx.services.db, ctx.access);
      if (!whileOff) await requireFinanceOn(ctx.services.db, ctx.access.burrow.id);
      return handler(ctx);
    },
    rest,
  );
}

/**
 * A part of Finance that a later build fills in: the owner and the switch are checked like everywhere, then it answers
 * `not_implemented` with `details.code: 'not_built'`.
 */
export function financeNotBuilt(endpoint: AnyEndpoint): RouteDef {
  return financeRoute(endpoint, async () => {
    throw financeError('not_built', 'This part of Finance isn’t ready yet.', { endpoint: endpoint.id });
  });
}

/** Tells the owner's apps which parts of Finance moved (on their own `me:` topic, never anyone else's). */
export function publishFinanceChanged(
  ctx: Pick<ApplyContext, 'publish'>,
  ownerId: string,
  administrationId: string | null,
  areas: readonly FinanceChangeArea[],
): void {
  ctx.publish(topics.me(ownerId), {
    type: 'finance.changed',
    administrationId: administrationId as never,
    areas: [...new Set(areas)],
  });
}
