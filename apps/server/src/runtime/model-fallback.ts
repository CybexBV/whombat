/**
 * An agent's last turn on its tool's default model (docs/decisions/model-effort.md ME-05): a runner says the agent's model
 * wasn't available for a turn (`CompleteBody.modelFallback`) and ran it again on the default; the agent keeps that (its
 * model, where, when) for Configure → Model's quiet note (`AgentProfile.modelFallback`, `modelFallbackText`), never in a
 * conversation. Where: the AI gateway the turn went through, the person whose sign-in it ran on, or the organization's
 * key. A later completed turn that ran on the agent's model clears it, and so does a change of model (`update_agent`).
 */
import { localModelName, type ModelFallbackReport, type ModelFallbackWhere, quietTurn } from '@whombat/core';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { burrows, principals, type StoredModelFallback } from '../db/schema/index';
import { gatewayName, isGatewayCatalogId, switchedGateway } from '../gateway/store';
import { signInPerson } from '../managed/providers/credential-owner';
import { agentRuntimeOf, loadPrincipalRow, type PrincipalRow } from '../read/principals';
import type { DispatchRow } from './context';

const NAME_MAX = 80;

/**
 * Where a dispatch's turn ran (ME-05): through the AI gateway it started on (its name while it is still the switched
 * one), else on the person's own sign-in (one-person.md OP-S09).
 */
export async function fallbackWhere(
  db: Db,
  row: Pick<DispatchRow, 'burrowId' | 'gatewayProvider' | 'onBehalfOfAccountId'>,
  agent: PrincipalRow,
): Promise<ModelFallbackWhere> {
  if (row.gatewayProvider) {
    const switched = await switchedGateway(db, row.burrowId, row.gatewayProvider);
    const connection = switched?.connection;
    return {
      kind: 'gateway',
      name: connection && isGatewayCatalogId(connection.catalogId) ? gatewayName(connection) : null,
    };
  }
  if (agentRuntimeOf(agent.runtime).provider === 'local') {
    const [burrow] = await db
      .select({ localModel: burrows.localModel })
      .from(burrows)
      .where(eq(burrows.id, row.burrowId));
    const name = burrow?.localModel ? localModelName(burrow.localModel).slice(0, NAME_MAX) : null;
    return { kind: 'local', name };
  }
  // The person's sign-in (one-person.md OP-S09).
  const person = await signInPerson(db, agent.burrowId);
  return { kind: 'account', name: person ? person.name.slice(0, NAME_MAX) : null };
}

/**
 * What a completed turn says about its agent's model (in the completion's transaction): a fallback is kept (only while
 * the agent still has that model), a turn that finished on the agent's own model clears the last one. Turns running on
 * a thread override or background model (`row.runtime`) and background Look turns never set or clear the agent's
 * main-model fallback warning. Returns the stored fallback, if one was kept.
 */
export async function noteModelFallback(
  tx: Tx,
  row: Pick<DispatchRow, 'agentId' | 'burrowId' | 'gatewayProvider' | 'onBehalfOfAccountId'> &
    Partial<Pick<DispatchRow, 'runtime' | 'trigger'>>,
  body: {
    outcome: string;
    modelFallback?: ModelFallbackReport | undefined;
    ran?: { model?: string | null } | undefined;
  },
  now: Date,
): Promise<StoredModelFallback | null> {
  if (row.runtime) return null;
  const report = body.modelFallback;
  if (!report) {
    if (body.outcome === 'done') {
      // A turn on the background model (a look, a Looks ahead check, an update note) says nothing about the main model.
      if (row.trigger === 'look' || (row.trigger && quietTurn(row.trigger))) return null;
      if (body.ran && body.ran.model !== undefined) {
        const agent = await loadPrincipalRow(tx, row.agentId);
        if (agent?.kind !== 'agent') return null;
        if ((agentRuntimeOf(agent.runtime).model ?? null) !== (body.ran.model ?? null)) return null;
      }
      await tx
        .update(principals)
        .set({ modelFallback: null })
        .where(and(eq(principals.id, row.agentId), isNotNull(principals.modelFallback)));
    }
    return null;
  }
  const agent = await loadPrincipalRow(tx, row.agentId);
  if (agent?.kind !== 'agent') return null;
  // Its model changed while the turn ran: what the turn found is about a model it no longer has.
  if (agentRuntimeOf(agent.runtime).model !== report.model) return null;
  const stored: StoredModelFallback = {
    model: report.model,
    where: await fallbackWhere(tx, row, agent),
    at: now.toISOString(),
    detail: report.detail,
  };
  await tx.update(principals).set({ modelFallback: stored }).where(eq(principals.id, agent.id));
  return stored;
}
