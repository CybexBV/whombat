/**
 * Whether the person's press on Update was already the yes for one call (docs/decisions/security-watch.md SEC-29). The
 * card names what is updated and where, so the turn their press woke may make exactly those updates without a second
 * card. Decided from the findings and the call's own arguments, never from what the assistant says: another server,
 * another container or package, a restart, or an update that has to ask by itself (a database, a new major version)
 * asks as always.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { type SecurityTargetRow, securityFindings } from '../db/schema/index';
import { securityPlanOfTurn } from '../looks/reads';
import { currentDispatchScope } from '../runtime/dispatch-scope';

export interface UpdateCall {
  tool: string;
  args: Readonly<Record<string, unknown>>;
  server: { id: string; hostsThisWhombat?: boolean } | null;
}

const names = (v: unknown): string[] =>
  Array.isArray(v) ? v.flatMap((x) => (typeof x === 'string' && x.trim() ? [x.trim()] : [])) : [];

/** Whether these places cover the call (pure). */
export function coversCall(targets: readonly SecurityTargetRow[], call: UpdateCall): boolean {
  // The server Whombat itself runs on always asks: an update there can stop Whombat.
  if (!call.server || call.server.hostsThisWhombat) return false;
  const here = targets.filter((t) => t.canUpdate && t.thing === `server:${call.server?.id}`);
  const container = (raw: string, via: 'unraid' | undefined) =>
    here.some(
      (t) =>
        t.how === 'container' && t.via === via && t.container === `docker:${raw.replace(/^docker:/, '')}`,
    );
  const { args } = call;
  switch (call.tool) {
    case 'container_update':
      return args.action === 'update' && typeof args.guest === 'string' && container(args.guest, 'unraid');
    case 'app_update': {
      const apps = names(args.apps);
      if (args.ask === true || names(args.reasons).length) return false;
      return apps.length > 0 && apps.every((a) => container(a, undefined));
    }
    case 'server_update': {
      const packages = names(args.packages);
      const known = new Set(here.flatMap((t) => (t.how === 'package' ? (t.packages ?? []) : [])));
      return args.action === 'install' && packages.length > 0 && packages.every((p) => known.has(p));
    }
    default:
      return false;
  }
}

/** Whether the turn acting now was woken by a press on Update that covers this call. */
export async function coveredByPress(db: Db | Tx, burrowId: string, call: UpdateCall): Promise<boolean> {
  const dispatchId = currentDispatchScope()?.dispatchId;
  if (!dispatchId || !['container_update', 'app_update', 'server_update'].includes(call.tool)) return false;
  const plan = await securityPlanOfTurn(db, dispatchId);
  if (!plan) return false;
  const rows = await db
    .select({ targets: securityFindings.targets })
    .from(securityFindings)
    .where(
      and(
        eq(securityFindings.burrowId, burrowId),
        eq(securityFindings.researchId, plan),
        isNull(securityFindings.goneAt),
      ),
    );
  return coversCall(
    rows.flatMap((r) => r.targets),
    call,
  );
}
