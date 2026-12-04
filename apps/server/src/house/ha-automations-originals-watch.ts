/**
 * Home Assistant's own copies of brought-over automations, followed live. The bridge follows their `automation.*`
 * entities (`HomeAssistantBridgeEngine.followOriginals`) and hands over each one it sees on or off; this keeps the
 * brought-over record in step, as a fresh read would, and acts when Home Assistant turns one back on while Whombat's
 * copy runs: by itself (its start, a reload, another automation) Whombat switches it off there again with the same call
 * as “Switch off in Home Assistant”; a person's turn-on, one nobody can place, one that keeps coming back or one Home
 * Assistant won't switch off leaves both running. What one look (or one burst of changes) finds is one check: the
 * assistant tells the owner about it in one message for each kind (docs/decisions/house-ha-automations.md, “Home
 * Assistant turns one back on”).
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import { connectionRow } from '../connections/store';
import { houseHaAutomationImports, houseSources } from '../db/schema/index';
import { loadAgentRow } from '../read/principals';
import type { Services } from '../services';
import { haLivePoolFor } from '../things/kinds/ha-live';
import { houseHaOriginalSeen, houseHaOriginalsBackOn } from './commands-ha-originals';
import {
  type HaOriginalSeen,
  haStartsIn,
  LOGBOOK_CHANGE_PAD_MS,
  type OriginalSeenFacts,
  originalBackOn,
  originalStep,
  START_AFTER_MS,
  START_BEFORE_MS,
  SWITCH_BACK_GUARD_MS,
  startedAround,
  turnedOnBy,
  turnedOnByInLogbook,
} from './ha-automations-originals';
import { replacementStillOn, switchOffOriginalInHa } from './ha-automations-reads';

type ImportRow = typeof houseHaAutomationImports.$inferSelect;
type Source = { id: string; houseId: string; burrowId: string; connectionId: string | null };
type BackOn =
  | { whombatId: string; outcome: 'switched_back'; why: 'restart' | 'itself' }
  | {
      whombatId: string;
      outcome: 'runs_twice';
      why: 'person' | 'keeps_coming_back' | 'unreachable' | 'refused' | 'unknown';
    };

/** Changes this close together are one check: a restart or a reload brings many back at once. */
const BURST_MS = 3_000;
const LOGBOOK_MS = 10_000;

export interface HaOriginalsWatchOptions {
  /** How long a burst of changes is gathered before it is handled (tests use a short one). */
  burstMs?: number;
}

interface Pending {
  seen: HaOriginalSeen[];
  timer: ReturnType<typeof setTimeout>;
  done: Promise<void>;
  resolve: () => void;
}

export class HaOriginalsWatch {
  /** whombatId → when Whombat last switched its original off again by itself: the guard against a loop. */
  readonly #switchedBackAt = new Map<string, number>();
  readonly #pending = new Map<string, Pending>();
  readonly #burstMs: number;
  #queue: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(
    private readonly services: Services,
    options: HaOriginalsWatchOptions = {},
  ) {
    this.#burstMs = options.burstMs ?? BURST_MS;
  }

  /** Takes what the bridge saw; a burst for one source is handled together, in the order the bursts came. */
  seen(sourceId: string, seen: readonly HaOriginalSeen[]): void {
    if (seen.length === 0 || this.#closed) return;
    let pending = this.#pending.get(sourceId);
    if (!pending) {
      let resolve = () => {};
      const done = new Promise<void>((r) => {
        resolve = r;
      });
      const timer = setTimeout(() => this.#flush(sourceId), this.#burstMs);
      timer.unref?.();
      pending = { seen: [], timer, done, resolve };
      this.#pending.set(sourceId, pending);
    }
    pending.seen.push(...seen);
  }

  /** Settles once everything seen so far is handled. */
  async idle(): Promise<void> {
    for (;;) {
      const waiting = [...this.#pending.values()].map((p) => p.done);
      if (waiting.length === 0) break;
      await Promise.all(waiting);
    }
    await this.#queue;
  }

  /** Stops: what waits in a burst is dropped, and a fresh look after the next start sees it again. */
  close(): void {
    this.#closed = true;
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.resolve();
    }
    this.#pending.clear();
  }

  #flush(sourceId: string): void {
    const pending = this.#pending.get(sourceId);
    if (!pending) return;
    this.#pending.delete(sourceId);
    this.#queue = this.#queue
      .then(() => this.#handle(sourceId, pending.seen))
      .catch((err: unknown) => {
        this.services.log.warn(
          { sourceId, err: err instanceof Error ? err.message : String(err) },
          'house could not follow a Home Assistant original',
        );
      })
      .finally(() => pending.resolve());
  }

  async #handle(sourceId: string, seen: readonly HaOriginalSeen[]): Promise<void> {
    const [src] = await this.services.db
      .select({
        id: houseSources.id,
        houseId: houseSources.houseId,
        burrowId: houseSources.burrowId,
        engine: houseSources.engine,
        connectionId: houseSources.connectionId,
        pausedAt: houseSources.pausedAt,
      })
      .from(houseSources)
      .where(eq(houseSources.id, sourceId));
    // Paused in House since the burst came in: Home Assistant isn't read or asked anything.
    if (src?.engine !== 'homeassistant' || src.pausedAt) return;
    // What each one is now: the last of the burst.
    const last = new Map<string, HaOriginalSeen>();
    for (const one of seen) last.set(one.entityId.toLowerCase(), one);
    const rows = await this.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(
        and(
          eq(houseHaAutomationImports.houseId, src.houseId),
          eq(houseHaAutomationImports.sourceId, sourceId),
          eq(houseHaAutomationImports.itemKind, 'automation'),
          inArray(sql`lower(${houseHaAutomationImports.haEntityId})`, [...last.keys()]),
        ),
      );
    const facts = await this.#facts(src, rows, last);
    const backOn: BackOn[] = [];
    for (const row of rows) {
      const one = facts.get(row.id);
      if (!one) continue;
      const now = this.services.clock().getTime();
      const step = originalStep(row, one, now, this.#switchedBackAt.get(row.id) ?? null);
      if (step.kind === 'none') continue;
      if (step.kind === 'record') {
        await this.#record(src, row.id, one.on);
        continue;
      }
      if (step.kind === 'runs_twice') {
        backOn.push({ whombatId: row.id, outcome: 'runs_twice', why: step.why });
        continue;
      }
      // Asked again just before Home Assistant is: Whombat's copy may have been turned off since this look began, and
      // then Home Assistant's is the one that runs.
      if (!(await replacementStillOn(this.services, src.houseId, row.id))) {
        await this.#record(src, row.id, true);
        continue;
      }
      const outcome = await switchOffOriginalInHa(this.services, src.burrowId, src.houseId, row);
      if (outcome === 'switched_off') {
        this.#remember(row.id, this.services.clock().getTime());
        backOn.push({ whombatId: row.id, outcome: 'switched_back', why: step.why });
      } else {
        backOn.push({
          whombatId: row.id,
          outcome: 'runs_twice',
          why: outcome === 'ha_unreachable' ? 'unreachable' : 'refused',
        });
      }
    }
    if (backOn.length > 0) await this.#tell(src, backOn);
  }

  /**
   * Who turned each one on. A live change's context says who. A fresh look that would change something reads Home
   * Assistant's logbook for the line of each change it can't place by its context (`turnedOnBy`), and, for the words
   * only, whether Home Assistant started around it.
   */
  async #facts(
    src: Source,
    rows: readonly ImportRow[],
    last: ReadonlyMap<string, HaOriginalSeen>,
  ): Promise<Map<string, OriginalSeenFacts>> {
    const out = new Map<string, OriginalSeenFacts>();
    const deciding: { row: ImportRow; seen: HaOriginalSeen }[] = [];
    for (const row of rows) {
      const seen = last.get(row.haEntityId.toLowerCase());
      if (!seen) continue;
      out.set(row.id, { on: seen.on, fresh: seen.fresh, by: turnedOnBy(seen, null, false), started: false });
      if (seen.fresh && originalBackOn(row, seen)) deciding.push({ row, seen });
    }
    if (deciding.length === 0) return out;
    // One read around the earliest change: the lines of the changes near it, and Home Assistant's start. A filtered
    // read leaves the start out, so a change further on gets a small read of its own and neutral words.
    const times = deciding.flatMap((d) => (d.seen.changedAtMs !== null ? [d.seen.changedAtMs] : []));
    const from = times.length > 0 ? Math.min(...times) - START_BEFORE_MS : null;
    const to = from !== null ? from + START_BEFORE_MS + START_AFTER_MS : null;
    const around =
      from !== null && to !== null
        ? await this.#logbook(src, { start_time: iso(from), end_time: iso(to) })
        : null;
    const starts = haStartsIn(around ?? []);
    for (const { row, seen } of deciding) {
      const at = seen.changedAtMs;
      const placed = seen.userKnown && seen.userId !== null;
      let lines = around;
      if (
        !placed &&
        at !== null &&
        (from === null || to === null || at - LOGBOOK_CHANGE_PAD_MS < from || at + LOGBOOK_CHANGE_PAD_MS > to)
      ) {
        lines = await this.#logbook(src, {
          start_time: iso(at - LOGBOOK_CHANGE_PAD_MS),
          end_time: iso(at + LOGBOOK_CHANGE_PAD_MS),
          entity_ids: [seen.entityId],
        });
      }
      const inLogbook = placed ? null : turnedOnByInLogbook(lines, seen.entityId, at);
      const turnsBackOn = row.changes.some((c) => c.code === 'ha_turns_it_back_on');
      out.set(row.id, {
        on: seen.on,
        fresh: true,
        by: turnedOnBy(seen, inLogbook, turnsBackOn),
        started: inLogbook === 'no_line' && startedAround(starts, at),
      });
    }
    return out;
  }

  /** Home Assistant's logbook, on a read socket of its own; null when it can't be read. */
  async #logbook(src: Source, params: Record<string, unknown>): Promise<unknown[] | null> {
    const conn = src.connectionId ? await connectionRow(this.services.db, src.connectionId) : null;
    if (conn?.catalogId !== 'homeassistant' || conn.status !== 'active') return null;
    try {
      const res = await haLivePoolFor(this.services).withReadSocket(conn, LOGBOOK_MS, (ha) =>
        ha.call('logbook/get_events', params, LOGBOOK_MS),
      );
      return res.success && Array.isArray(res.result) ? (res.result as unknown[]) : null;
    } catch {
      return null;
    }
  }

  async #record(src: Source, whombatId: string, on: boolean): Promise<void> {
    const actorId = await smartHomePrincipal.ensure(this.services, src.burrowId);
    await this.#commit(() =>
      this.services.pipeline.commit(
        houseHaOriginalSeen,
        { whombatId, on },
        { burrowId: src.burrowId, actorId },
      ),
    );
  }

  /** The records, and what the assistant tells the owner; without an assistant, only the records. */
  async #tell(src: Source, backOn: BackOn[]): Promise<void> {
    const agent = await loadAgentRow(this.services.db, src.burrowId);
    if (!agent) {
      for (const b of backOn) await this.#record(src, b.whombatId, b.outcome === 'runs_twice');
      return;
    }
    await this.#commit(() =>
      this.services.pipeline.commit(
        houseHaOriginalsBackOn,
        { sourceId: src.id, items: backOn },
        { burrowId: src.burrowId, actorId: agent.id },
      ),
    );
  }

  #remember(whombatId: string, at: number): void {
    for (const [id, when] of this.#switchedBackAt)
      if (at - when >= SWITCH_BACK_GUARD_MS) this.#switchedBackAt.delete(id);
    this.#switchedBackAt.set(whombatId, at);
  }

  async #commit(run: () => Promise<{ status: string }>): Promise<void> {
    const res = await run();
    if (res.status !== 'ok') this.services.log.warn({ status: res.status }, 'house original not recorded');
  }
}

const iso = (ms: number) => new Date(ms).toISOString();

const watches = new WeakMap<Services, HaOriginalsWatch>();

/** The one follower of Home Assistant's originals for `services`. */
export function haOriginalsWatchFor(services: Services, options?: HaOriginalsWatchOptions): HaOriginalsWatch {
  let watch = watches.get(services);
  if (!watch) {
    watch = new HaOriginalsWatch(services, options);
    watches.set(services, watch);
  }
  return watch;
}

/** Drops the follower of `services` (it is closed first), so the next start makes a new one. */
export function closeHaOriginalsWatch(services: Services): void {
  watches.get(services)?.close();
  watches.delete(services);
}
