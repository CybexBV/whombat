/**
 * Benchmark worker implementations for Cluster D (Paths 4 & 10a: Realtime Ring & Server Postgres 17):
 * - Baseline vs Candidate + Ablation (with/without covering indexes, CTE vs prepared domain, prepared Drizzle)
 * - Runs untimed full deep-equality pre-checks against production before timing starts.
 */
import { deepStrictEqual } from 'node:assert';
import { listThreadsIn } from '../../../apps/server/src/chats/read.ts';
import { SessionEventLog } from '../../../apps/server/src/managed/events.ts';
import { withPreparedDrizzle } from '../experiments/pg-prepared-drizzle.ts';
import { SessionEventLogFast } from '../experiments/realtime-ring.ts';
import {
  applyPerfCoveringIndexes,
  commitSendMessageFast,
  listThreadsInCte,
  listThreadsInFast,
} from '../experiments/server-postgres.ts';
import { at, type BenchStats, measureAsync } from '../harness.ts';
import { createPgPerfContext, homeOverview, sendMessage } from '../pg-workloads.ts';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`benchmark assertion failed: ${msg}`);
}

export async function runClusterD(
  id: string,
  scale: 'typical' | 'large',
  variant: 'baseline' | 'candidate',
): Promise<{ stats: BenchStats; notes: string } | null> {
  switch (id) {
    /* 4. Realtime ring (16 MiB production cap + realistic fanout + replay + real GDPR erase) ----------------- */
    case 'realtime-ring-typical':
    case 'realtime-ring-large': {
      const pg = await createPgPerfContext('typical');
      try {
        const subCount = scale === 'typical' ? 5 : 20;
        const burstCount = scale === 'typical' ? 200 : 800;
        const opts = {
          maxAgeMs: 60 * 60_000,
          maxCount: 200_000,
          maxBytes: 16 * 1024 * 1024,
          sweepMs: 60 * 60_000,
        };
        const log =
          variant === 'baseline'
            ? new SessionEventLog(pg.services, opts)
            : new SessionEventLogFast(pg.services, opts);
        await log.start();
        await new Promise((r) => setTimeout(r, 30));

        const burrowTopic = `burrow:${pg.burrowId}`;
        const convTopic = `conv:${pg.conversationId}`;
        const eventPool = Array.from({ length: 16 }, (_, idx) => ({
          type: 'activity.updated' as const,
          activity: {
            id: `act_perf${String(idx).padStart(8, '0')}`,
            burrowId: pg.burrowId,
            conversationId: pg.conversationId,
            kind: 'run',
            state: 'running',
            title: `Checking services batch ${idx} — ${'x'.repeat(320)}`,
            updatedAt: `2026-12-14T12:${String(idx).padStart(2, '0')}:00.000Z`,
          },
        })) as unknown as Parameters<typeof pg.services.bus.publish>[0]['event'][];

        let fillSeq = 0;
        while (log.currentFloor === 0 && fillSeq < 45_000) {
          pg.services.bus.publish({
            topic: fillSeq % 4 === 0 ? convTopic : burrowTopic,
            event: at(eventPool, fillSeq % eventPool.length),
            eventId: null,
            at: '2026-12-14T12:00:00.000Z',
          });
          fillSeq += 1;
        }
        assert(log.currentFloor > 0, 'ring did not reach 16 MiB eviction threshold');

        let deliveredBytes = 0;
        let deliveredCount = 0;
        const handles: { close(): void }[] = [];
        for (let s = 0; s < subCount; s++) {
          const h = await log.subscribe(
            {
              accountId: pg.accountId,
              generation: 1,
              protocolMinor: s % 5 === 0 ? 100 : 134,
              send: (ev) => {
                deliveredCount += 1;
                deliveredBytes += (ev.cursor?.length ?? 0) + ev.topic.length + ev.event.type.length;
              },
              overflow: () => {
                throw new Error('unexpected subscriber overflow');
              },
            },
            { id: `sub_${s}`, topics: [burrowTopic, convTopic], after: null },
          );
          handles.push(h);
        }

        const stats = await measureAsync(
          id,
          async (iter) => {
            const beforeCount = deliveredCount;
            const beforeBytes = deliveredBytes;
            const cursorBefore = log.cursor(1);
            const liveRunId = `run_erase_${iter}`;
            for (let i = 0; i < burstCount; i++) {
              const isErasableRun = scale === 'large' && i % 40 === 1;
              const ev = isErasableRun
                ? ({
                    type: 'automation.run.updated' as const,
                    run: { id: liveRunId, burrowId: pg.burrowId, state: 'running' },
                  } as unknown as Parameters<typeof pg.services.bus.publish>[0]['event'])
                : at(eventPool, (iter + i) % eventPool.length);
              pg.services.bus.publish({
                topic: isErasableRun ? burrowTopic : i % 4 === 0 ? convTopic : burrowTopic,
                event: ev,
                eventId: null,
                at: '2026-12-14T12:05:00.000Z',
              });
            }
            await log.flushed();
            const got = deliveredCount - beforeCount;
            assert(got === burstCount * subCount, `delivered ${got} != ${burstCount * subCount}`);
            if (scale === 'large') {
              let replayed = 0;
              const rh = await log.subscribe(
                {
                  accountId: pg.accountId,
                  generation: 1,
                  protocolMinor: 134,
                  send: () => {
                    replayed += 1;
                  },
                  overflow: () => {},
                },
                { id: `replay_${iter}`, topics: [burrowTopic, convTopic], after: cursorBefore },
              );
              rh.close();
              assert(replayed === burstCount, `replayed ${replayed} != ${burstCount}`);
              const erased = log.erase({ burrowId: pg.burrowId, runIds: [liveRunId] });
              const expectedErased = Math.floor((burstCount + 38) / 40);
              assert(erased === expectedErased, `erased ${erased} != ${expectedErased}`);
              let afterErase = 0;
              const rh2 = await log.subscribe(
                {
                  accountId: pg.accountId,
                  generation: 1,
                  protocolMinor: 134,
                  send: () => {
                    afterErase += 1;
                  },
                  overflow: () => {},
                },
                { id: `replay_post_${iter}`, topics: [burrowTopic, convTopic], after: cursorBefore },
              );
              rh2.close();
              assert(
                afterErase === burstCount - expectedErased,
                `erase did not remove run events: ${afterErase} != ${burstCount - expectedErased}`,
              );
            }
            return deliveredBytes - beforeBytes;
          },
          { samples: 15, opsPerSample: 1 },
        );

        for (const h of handles) h.close();
        log.close();
        return {
          stats,
          notes: `fillSeq=${fillSeq}, floor=${log.currentFloor}, burst=${burstCount}, subs=${subCount}`,
        };
      } finally {
        await pg.close();
      }
    }

    /* 10a. Server Postgres 17 reads & durable commits -------------------------------------------------------- */
    case 'pg-chats-threads-large':
    case 'pg-chats-threads-no-idx':
    case 'pg-chats-threads-cte': {
      const pg = await createPgPerfContext('large');
      try {
        const place = {
          id: pg.conversationId,
          agentId: pg.agentId,
          burrowId: pg.burrowId,
          personId: pg.personId,
          room: 'chat' as const,
        };
        const useIndexes = variant === 'candidate' && id !== 'pg-chats-threads-no-idx';
        if (useIndexes) {
          await applyPerfCoveringIndexes(pg.services.sql);
          await pg.services.sql`ANALYZE`;
        }
        const services = variant === 'candidate' ? withPreparedDrizzle(pg.services) : pg.services;
        const readFn =
          variant === 'baseline'
            ? () => listThreadsIn(pg.services.db, place, { limit: 50, state: 'open' })
            : id === 'pg-chats-threads-cte'
              ? () => listThreadsInCte(services, place, { limit: 50, state: 'open' })
              : () => listThreadsInFast(services, place, { limit: 50, state: 'open' });

        if (variant === 'candidate') {
          const baseOut = await listThreadsIn(pg.services.db, place, { limit: 50, state: 'open' });
          const candOut = await readFn();
          deepStrictEqual(candOut, baseOut);
        }

        const stats = await measureAsync(
          id,
          async () => {
            const listed = await readFn();
            assert(listed.threads.length === 50 && (listed.settledCount ?? 0) > 0, 'listThreadsIn empty');
            return listed.threads.map((t) => t.rootId).join(',');
          },
          { samples: 15, opsPerSample: 1 },
        );
        return { stats, notes: `threads=360, replies=3600, idx=${useIndexes}, mode=${id}` };
      } finally {
        await pg.close();
      }
    }

    case 'pg-home-overview-large': {
      const pg = await createPgPerfContext('large');
      try {
        const services = variant === 'candidate' ? withPreparedDrizzle(pg.services) : pg.services;
        if (variant === 'candidate') {
          // Verify deep equality (normalizing only volatile serverTime/generatedAt/asOf timestamps).
          const normalize = (o: Awaited<ReturnType<typeof homeOverview>>) => ({
            ...o,
            generatedAt: '',
          });
          const baseOut = await homeOverview(pg.services, pg.viewer, { protocolMinor: 134 });
          const candOut = await homeOverview(services, pg.viewer, { protocolMinor: 134 });
          deepStrictEqual(normalize(candOut), normalize(baseOut));
        }
        const stats = await measureAsync(
          id,
          async () => {
            const ov = await homeOverview(services, pg.viewer, { protocolMinor: 134 });
            assert(
              ov.chats.length > 0 &&
                (ov.needsYouList?.length ?? 0) >= 4 &&
                at(ov.chats, 0).state === 'working',
              `homeOverview missing expected sections (needsYou=${ov.needsYouList?.length ?? 0}, chatState=${ov.chats[0]?.state})`,
            );
            return `${ov.summary.needsYou}:${ov.chats.length}:${ov.things.length}`;
          },
          { samples: 15, opsPerSample: 1 },
        );
        return {
          stats,
          notes:
            variant === 'candidate'
              ? 'preparedDrizzle(auto-prepare unsafe()), full seeded burrow'
              : 'seeded=360threads+approvals+runs+projects',
        };
      } finally {
        await pg.close();
      }
    }

    case 'pg-commit-send-message':
    case 'pg-commit-send-message-with-idx': {
      const pg = await createPgPerfContext('typical');
      let seq = 0;
      try {
        const withIdx = id === 'pg-commit-send-message-with-idx';
        if (withIdx) {
          // Measure commit write amplification honestly when covering read indexes are present!
          await applyPerfCoveringIndexes(pg.services.sql);
          await pg.services.sql`ANALYZE`;
        }
        const services = variant === 'candidate' ? withPreparedDrizzle(pg.services) : pg.services;
        const batch = 10;
        const stats = await measureAsync(
          id,
          async (iter) => {
            let committed = 0;
            for (let i = 0; i < batch; i++) {
              const rootId = at(pg.rootIds, (iter * batch + i) % pg.rootIds.length);
              const actorId = i % 2 === 0 ? pg.personId : pg.agentId;
              const payload = {
                conversationId: pg.conversationId,
                threadRootId: rootId,
                text: `Perf reply #${seq++}: status verified cleanly on node-${i}.`,
              };
              const r =
                variant === 'baseline'
                  ? await pg.services.pipeline.commit(sendMessage, payload, {
                      burrowId: pg.burrowId,
                      actorId,
                    })
                  : await commitSendMessageFast(services, payload, {
                      burrowId: pg.burrowId,
                      actorId,
                    });
              if (r.status === 'ok') committed += 1;
            }
            await pg.drainBackground();
            assert(committed === batch, `committed ${committed} != ${batch}`);
            return committed;
          },
          { fixedWarmupIters: 3, samples: 15, opsPerSample: 1 },
        );
        return {
          stats,
          notes: `batch=${batch} (5 person + 5 agent, drained bg, idx=${withIdx})`,
        };
      } finally {
        await pg.close();
      }
    }

    default:
      return null;
  }
}
