/**
 * Serialized dispatch claim transaction with keyset pagination over skipped candidate batches.
 */
import type { AgentEngine, AgentProvider } from '@whombat/core';
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { burrows, dispatches, principals, runs } from '../db/schema/index';
import { loadMessageRow } from '../read/messages';
import type { Services } from '../services';
import { publishDispatch } from './activity';
import { cappedAtClaim, hiddenAtClaim } from './asker';
import type { DispatchRow } from './context';
import {
  decideClaimEngine,
  diggerCandidateSql,
  diggerEligible,
  gatewayOnlySql,
  ownSignInProviders,
  type RunnerCapability,
  runnersForRoute,
} from './engine-claim';
import { requeueSuperseded } from './failure';
import { outsidersWrote } from './outsiders-marks';
import { holdsItsPlace, outsidersTurnsInFlight, placeKey } from './places';
import { retiredTurn } from './retired';
import { claimedSession } from './sessions';
import { turnProviderSql } from './turn-runtime';

const CLAIM_LOCK = 0x57484e52; // "WHNR": serializes claims so the in-flight invariant cannot race.
const CLAIM_BATCH = 20;
const CLAIM_MAX_PAGES = 10;

export interface ClaimTxParams {
  services: Services;
  leaseMs: number;
  runnerId: string;
  providers: readonly AgentProvider[];
  claimingEngines: readonly AgentEngine[];
  connectedRunners: readonly RunnerCapability[];
  status: RunnerCapability['status'];
}

export interface ClaimedPick {
  claimed: DispatchRow;
  queued: DispatchRow;
  choose: boolean;
}

export async function claimDispatchInTx(params: ClaimTxParams): Promise<ClaimedPick | null> {
  const { services, leaseMs, runnerId, providers, claimingEngines, connectedRunners } = params;
  return services.pipeline.transactAccount(async (tx, txSession) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${CLAIM_LOCK})`);
    const now = services.clock();
    const ownProviders = ownSignInProviders({ providers, engines: claimingEngines, status: params.status });
    const baseWhere = [
      eq(dispatches.state, 'queued'),
      or(isNull(dispatches.notBefore), lte(dispatches.notBefore, now)),
      inArray(turnProviderSql, [...providers]),
      ...(claimingEngines.includes('hermes') ? [] : [diggerCandidateSql()]),
      ...gatewayOnlySql(providers, ownProviders),
      sql`not exists (select 1 from ${dispatches} as inflight
            where inflight.agent_id = ${dispatches.agentId}
              and inflight.conversation_id = ${dispatches.conversationId}
              and (inflight.thread_root_id is not distinct from ${dispatches.threadRootId}
                or inflight.thread_root_id is null
                or ${dispatches.threadRootId} is null
                or inflight.run_id = ${dispatches.runId})
              and ${holdsItsPlace('inflight', now)}
              and not exists (select 1 from ${runs} as started
                where started.id = ${dispatches.runId} and started.dispatch_id = inflight.id))`,
      sql`(${dispatches.onBehalfOfAccountId} is not null
            or not exists (${outsidersTurnsInFlight(sql`${dispatches.runId}`, now)}))`,
      sql`(${dispatches.threadRootId} is null or not exists (select 1 from ${dispatches} as top
            where top.agent_id = ${dispatches.agentId}
              and top.conversation_id = ${dispatches.conversationId}
              and top.state = 'queued'
              and top.thread_root_id is null
              and (top.not_before is null or top.not_before <= ${now.toISOString()}::timestamptz)
              and (top.created_at, top.id) < (${dispatches.createdAt}, ${dispatches.id})))`,
    ];

    /** Ends a queued turn the claim won't run. */
    const cancelAtClaim = async (id: string, error: string) => {
      const [cancelled] = await tx
        .update(dispatches)
        .set({ state: 'cancelled', finishedAt: now, error })
        .where(and(eq(dispatches.id, id), eq(dispatches.state, 'queued')))
        .returning();
      if (cancelled) publishDispatch(txSession, cancelled);
    };

    // Oldest first within a place (agent, conversation, thread): a pass considers only its oldest candidate.
    const taken = new Set<string>();
    const fetchPage = (pageCursor: { createdAt: Date; id: string } | null) =>
      tx
        .select({
          d: dispatches,
          provider: turnProviderSql,
          aiGateway: burrows.aiGateway,
        })
        .from(dispatches)
        .innerJoin(burrows, eq(burrows.id, dispatches.burrowId))
        .innerJoin(principals, eq(principals.id, dispatches.agentId))
        .where(
          and(
            ...baseWhere,
            ...(pageCursor
              ? [
                  sql`(${dispatches.createdAt}, ${dispatches.id}) > (${pageCursor.createdAt.toISOString()}::timestamptz, ${pageCursor.id})`,
                ]
              : []),
          ),
        )
        .orderBy(asc(dispatches.createdAt), asc(dispatches.id))
        .limit(CLAIM_BATCH);
    let cursor: { createdAt: Date; id: string } | null = null;
    for (let page = 0; page < CLAIM_MAX_PAGES; page++) {
      const candidates = await fetchPage(cursor);
      if (candidates.length === 0) return null;
      for (const { d, provider, aiGateway } of candidates) {
        const pair = placeKey(d);
        if (taken.has(pair)) continue;
        taken.add(pair);
        if (d.runId) {
          const [run] = await tx.select({ status: runs.status }).from(runs).where(eq(runs.id, d.runId));
          if (run && run.status !== 'live') {
            const [cancelled] = await tx
              .update(dispatches)
              .set({ state: 'cancelled', finishedAt: now, error: `run_${run.status}` })
              .where(eq(dispatches.id, d.id))
              .returning();
            if (cancelled) publishDispatch(txSession, cancelled);
            continue;
          }
        }
        const source =
          d.messageId && (d.trigger === 'expand' || d.trigger === 'retry')
            ? await loadMessageRow(tx, d.messageId)
            : null;
        if (source && (source.outsidersRun || source.provenance || (await outsidersWrote(tx, source.id)))) {
          const [cancelled] = await tx
            .update(dispatches)
            .set({ state: 'cancelled', finishedAt: now, error: 'outside_message' })
            .where(and(eq(dispatches.id, d.id), eq(dispatches.state, 'queued')))
            .returning();
          if (cancelled) publishDispatch(txSession, cancelled);
          taken.delete(pair);
          continue;
        }
        const moot = d.requeuedFor ? await requeueSuperseded(tx, d) : null;
        if (moot) {
          await cancelAtClaim(d.id, moot);
          taken.delete(pair);
          continue;
        }
        const capped = await cappedAtClaim(tx, d, now, (row) => publishDispatch(txSession, row));
        if (capped === null) {
          taken.delete(pair);
          continue;
        }
        const hidden = await hiddenAtClaim(tx, d, capped, now, (row) => publishDispatch(txSession, row));
        if (hidden === null) {
          taken.delete(pair);
          continue;
        }
        const eligible = diggerEligible({
          mode: d.mode,
          trigger: d.trigger,
          provider: provider as AgentProvider,
        });
        const engine = decideClaimEngine({
          eligible,
          provider: provider as AgentProvider,
          claimingEngines,
          connectedRunners: runnersForRoute(connectedRunners, provider, aiGateway),
        });
        if (!engine) continue;
        // A turn of work Whombat no longer has, which a box rolled back to the release before may have queued, ends here:
        // checked last, for the one turn the claim would take, since it reads the most.
        if (await retiredTurn(tx, d)) {
          await cancelAtClaim(d.id, 'retired');
          taken.delete(pair);
          continue;
        }
        const ctx = { tx, services, background: txSession.background.bind(txSession), now };
        const session = await claimedSession(ctx, d, { capped, engine, hidden });
        const [claimed] = await tx
          .update(dispatches)
          .set({
            state: 'claimed',
            runnerId,
            engine,
            claimedAt: now,
            heartbeatAt: now,
            leaseExpiresAt: new Date(now.getTime() + leaseMs),
            attempts: d.attempts + 1,
            cancelReason: null,
            notBefore: null,
            providerSessionId: session,
            capped,
            hiddenChannels: hidden,
            contextForgottenAt: null,
            ...(d.trigger === 'feedback' ? { access: null } : {}),
          })
          .where(and(eq(dispatches.id, d.id), eq(dispatches.state, 'queued')))
          .returning();
        if (claimed) {
          publishDispatch(txSession, claimed);
          return {
            claimed,
            queued: d,
            choose: session === null && !d.providerSessionId && d.trigger !== 'feedback' && d.attempts === 0,
          };
        }
      }
      if (candidates.length < CLAIM_BATCH) return null;
      const last = candidates[candidates.length - 1]?.d;
      if (!last) return null;
      cursor = { createdAt: last.createdAt, id: last.id };
    }
    return null;
  });
}
