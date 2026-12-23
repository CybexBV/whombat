/**
 * The schedules' ticker (docs/decisions/resourceful-agents.md RA-30, RA-DS36): every 30 seconds, while this process runs
 * and isn't held for maintenance, each active schedule that is due queues one `schedule` turn —
 * in its conversation and thread, for its person, its own turn (never merged with a queued one), carrying
 * `DispatchContext.schedule` — and moves to its next run. Runs missed while nothing ticked collapse into one. A one-off
 * that ran ends `done`; a repeating one whose next run falls after its 90 days ends `expired` (Resume renews it) — both
 * keep the turn they just queued, which runs (RA-DS43); one whose agent is gone ends `cancelled`. Each schedule moves in its own transaction holding its burrow's lock, after locking its
 * row and checking it is still due, so two servers never run one twice.
 *
 * A schedule with a check (docs/decisions/schedule-checks.md) starts no turn at its time: it moves to its next run, then
 * Whombat reads the check beside the tick, outside the transaction, and queues the turn only when there is something to
 * do. A look lost to a restart is made again at the next run.
 */
import {
  canonicalJson,
  type DispatchContext,
  describeScheduleCheck,
  nextScheduleRun,
  REPORT_CONTEXT_POINTS,
} from '@whombat/core';
import { and, asc, eq, isNotNull, lte, or } from 'drizzle-orm';
import type { TxSession } from '../commit/types';
import type { Db } from '../db/client';
import { agentSchedules, type dispatches } from '../db/schema/index';
import { enqueueInSession } from '../domain/dispatch';
import { askedFrom } from '../domain/wake';
import { isoOrNull } from '../lib/time';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { type CheckWake, judge, lookAt } from './check';
import { endSchedule } from './commands';
import { liveRunOfSchedule, lockSchedule, type ScheduleRow } from './store';

/** How often the ticker looks (a schedule runs at most this late). */
export const SCHEDULE_TICK_MS = 30_000;
/** Due schedules one tick takes at most (the rest wait for the next). */
const TICK_BATCH = 200;
/** Checks read at the same time: a slow service holds up a few looks, never the tick. */
const LOOKS_AT_ONCE = 4;

export class ScheduleTicker {
  #timer: ReturnType<typeof setInterval> | null = null;
  #first: ReturnType<typeof setTimeout> | null = null;
  #running: Promise<number> | null = null;
  /** Schedules whose check is being read or waits to be, by id. */
  readonly #looking = new Map<string, Promise<void>>();
  #reading = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(private readonly services: Services) {}

  /** One pass: queues the due turns and ends what has ended. Returns the turns queued. */
  async tick(now = this.services.clock()): Promise<number> {
    const { maintenance } = this.services;
    if (maintenance.held || maintenance.draining) return 0;
    const due = await this.services.db
      .select()
      .from(agentSchedules)
      .where(
        and(
          eq(agentSchedules.status, 'active'),
          or(
            and(isNotNull(agentSchedules.nextAt), lte(agentSchedules.nextAt, now)),
            and(isNotNull(agentSchedules.endsAt), lte(agentSchedules.endsAt, now)),
          ),
        ),
      )
      .orderBy(asc(agentSchedules.nextAt))
      .limit(TICK_BATCH);
    let queued = 0;
    for (const row of due) {
      try {
        const ran = await this.runOne(row, now);
        queued += ran.queued;
        if (ran.look) this.look(ran.look);
      } catch (err) {
        this.services.log.warn({ err: String(err), scheduleId: row.id }, 'schedules: a run failed');
      }
    }
    return queued;
  }

  /** Reads a schedule's check beside the tick, a few at a time; one still being read isn't read again. */
  private look(row: ScheduleRow): void {
    if (this.#looking.has(row.id)) return;
    const reading = (async () => {
      if (this.#reading >= LOOKS_AT_ONCE) await new Promise<void>((next) => this.#waiting.push(next));
      this.#reading++;
      try {
        await this.lookOne(row);
      } catch (err) {
        this.services.log.warn({ err: String(err), scheduleId: row.id }, 'schedules: a check failed');
      } finally {
        this.#reading--;
        this.#looking.delete(row.id);
        this.#waiting.shift()?.();
      }
    })();
    this.#looking.set(row.id, reading);
  }

  /** Waits for the checks being read (tests, and a server that stops). */
  async looked(): Promise<void> {
    while (this.#looking.size) await Promise.all(this.#looking.values());
  }

  /** One look: what the check reads now against what it read last, and a turn when that is worth one. */
  private async lookOne(due: ScheduleRow): Promise<void> {
    if (!due.check) return;
    const reading = await lookAt(this.services, due, due.check);
    await this.services.pipeline.transact(due.burrowId, async (session) => {
      const row = await lockSchedule(session.tx, due.id);
      // Paused, ended or given another check while it was read: this look is nobody's any more.
      if (row?.status !== 'active' || !row.check || canonicalJson(row.check) !== canonicalJson(due.check))
        return;
      const now = this.services.clock();
      const { state, wake } = judge(row.check, row.checkState, reading, now);
      const ran = wake ? await this.queueTurn(session, row, now) : false;
      await session.tx
        .update(agentSchedules)
        .set({
          checkState: state,
          ...(ran ? { runs: row.runs + 1, lastRunAt: now, updatedAt: now } : {}),
        })
        .where(eq(agentSchedules.id, row.id));
    });
  }

  /** Queues a schedule's turn, in its burrow's transaction; false when the agent can't be woken there. */
  private async queueTurn(session: TxSession, row: ScheduleRow, now: Date): Promise<boolean> {
    // Made in a run that is still live (it waits on a CI run, a build): the turn continues that run (RC-15).
    const runId = await liveRunOfSchedule(session.tx, row);
    // A schedule made in a capped turn runs capped, for the same asker (such a turn isn't served `schedule`).
    const asked = await askedFrom(session.tx, { dispatchId: row.createdByDispatchId });
    const queued = await enqueueInSession(session, {
      ...asked,
      burrowId: row.burrowId,
      causedById: row.agentId,
      conversationId: row.conversationId,
      messageId: null,
      threadRootId: row.threadRootId,
      requests: [{ agentId: row.agentId, trigger: 'schedule', ...(runId ? { mode: 'run' as const } : {}) }],
      at: now,
      onBehalfOfAccountId: row.forAccountId,
      scheduleId: row.id,
      ...(runId ? { runId } : {}),
    });
    return queued.length > 0;
  }

  /** One due schedule, in its burrow's transaction: its turn queued, or the check to read before there is one. */
  private async runOne(due: ScheduleRow, now: Date): Promise<{ queued: number; look?: ScheduleRow }> {
    const { result } = await this.services.pipeline.transact(due.burrowId, async (session) => {
      const tx = session.tx;
      const row = await lockSchedule(tx, due.id);
      // Another server (or a person) moved it since it was read.
      if (row?.status !== 'active' || row.nextAt?.getTime() !== due.nextAt?.getTime()) return { queued: 0 };
      const agent = await loadPrincipalRow(tx, row.agentId);
      if (agent?.kind !== 'agent') {
        await endSchedule(session, row, 'cancelled', { signerId: row.agentId, text: null, at: now });
        return { queued: 0 };
      }
      // Its days ran out before its next run.
      if (row.endsAt && row.endsAt <= now && (!row.nextAt || row.nextAt >= row.endsAt)) {
        await endSchedule(session, row, 'expired', { signerId: agent.id, text: null, at: now });
        return { queued: 0 };
      }
      if (!row.nextAt || row.nextAt > now) return { queued: 0 };
      const following =
        row.when.kind === 'at' ? null : nextScheduleRun(row.when, now, { anchor: row.anchorAt });
      const last =
        following === null || (row.endsAt !== null && Date.parse(following) >= row.endsAt.getTime());
      // With a check, only its last run starts a turn by itself: nobody looks after that, and the agent should know.
      const ending: CheckWake | null =
        row.check && last ? { why: 'ending', was: row.checkState?.shown ?? null, now: null } : null;
      const ran = !row.check || ending ? await this.queueTurn(session, row, now) : false;
      const [moved] = await tx
        .update(agentSchedules)
        .set({
          nextAt: last ? null : new Date(following as string),
          runs: row.runs + (ran ? 1 : 0),
          lastRunAt: ran ? now : row.lastRunAt,
          ...(ending && row.checkState ? { checkState: { ...row.checkState, woke: ending } } : {}),
          updatedAt: now,
        })
        .where(eq(agentSchedules.id, row.id))
        .returning();
      if (last)
        await endSchedule(session, moved ?? row, following === null ? 'done' : 'expired', {
          signerId: agent.id,
          text: null,
          at: now,
        });
      return { queued: ran ? 1 : 0, ...(row.check && !last ? { look: moved ?? row } : {}) };
    });
    return result;
  }

  /** Every 30 seconds while the process runs (the first look 5 seconds after start). */
  start(): void {
    if (this.#timer) return;
    const run = () => {
      if (this.#running) return;
      this.#running = this.tick()
        .catch((err) => {
          this.services.log.warn({ err: String(err) }, 'schedules: tick failed');
          return 0;
        })
        .finally(() => {
          this.#running = null;
        });
    };
    this.#first = setTimeout(run, 5_000);
    this.#timer = setInterval(run, SCHEDULE_TICK_MS);
    this.#first.unref?.();
    this.#timer.unref?.();
  }

  close(): void {
    if (this.#timer) clearInterval(this.#timer);
    if (this.#first) clearTimeout(this.#first);
    this.#timer = null;
    this.#first = null;
  }
}

const tickers = new WeakMap<Services, ScheduleTicker>();

/** Stops this server's schedule ticker, if it has one (closing never makes one). */
export function closeSchedules(services: Services): void {
  tickers.get(services)?.close();
}

/** This server's schedule ticker. */
export function schedulesFor(services: Services): ScheduleTicker {
  let t = tickers.get(services);
  if (!t) {
    t = new ScheduleTicker(services);
    tickers.set(services, t);
  }
  return t;
}

/**
 * `DispatchContext.schedule` for a `schedule` turn (RA-30, RA-DC13): the prompt the agent wrote itself, when it runs,
 * how many turns it started and its next run (also for a retry of one). Null for every other turn, and when the
 * schedule is gone.
 */
export async function scheduleContextOf(
  db: Db,
  row: Pick<typeof dispatches.$inferSelect, 'trigger' | 'scheduleId' | 'agentId'>,
): Promise<DispatchContext['schedule']> {
  if ((row.trigger !== 'schedule' && row.trigger !== 'retry') || !row.scheduleId) return null;
  const [schedule] = await db.select().from(agentSchedules).where(eq(agentSchedules.id, row.scheduleId));
  if (!schedule || schedule.agentId !== row.agentId) return null;
  return {
    id: schedule.id,
    prompt: schedule.prompt,
    when: schedule.when,
    runs: schedule.runs,
    nextAt: isoOrNull(schedule.nextAt),
    // Whether Whombat looks first, and why it started this turn (schedule-checks.md).
    ...(schedule.check
      ? {
          check: {
            reads: describeScheduleCheck(schedule.check),
            why: schedule.checkState?.woke?.why ?? null,
            was: schedule.checkState?.woke?.was ?? null,
            now: schedule.checkState?.woke?.now ?? null,
          },
        }
      : {}),
    // A report's title (report-threads.md); absent for any other schedule.
    ...(schedule.reportTitle ? { report: schedule.reportTitle } : {}),
    // What its earlier runs recorded, so the run needn't look it up.
    ...(schedule.reportTitle && schedule.reportNumbers
      ? {
          recorded: {
            bars: schedule.reportNumbers.bars,
            line: schedule.reportNumbers.line,
            points: schedule.reportNumbers.points.slice(-REPORT_CONTEXT_POINTS),
          },
        }
      : {}),
  };
}
