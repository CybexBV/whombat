/**
 * The hourly comparison (docs/decisions/security-watch.md): a home job every five minutes that
 *
 * 1. reads the public lists when an hour has passed (the first time over a few passes);
 * 2. then reads what runs here, compares, and keeps what matches (`security.record`). Also right after an update the
 *    person said yes to, so the page doesn't keep showing what is fixed;
 * 3. gives checks that ended without a verdict one more try, and ends update plans whose problems went;
 * 4. has the assistant judge the serious findings nobody judged yet, in one quiet turn: at most `CHECKS_PER_DAY` a day,
 *    between 08:00 and 22:00 unless attackers already use one.
 *
 * On until the person ignores a finding: a known hole in what runs here is a security opening Whombat can act on
 * (watch-defaults.md).
 */
import { SECURITY_ITEMS_MAX } from '@whombat/core';
import { zonedParts } from '@whombat/core/text';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  burrowColumns,
  burrows,
  dispatches,
  type SecurityFindingRow,
  securityPasses,
} from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { startOfLocalDay } from '../home/time';
import { burrowLocale } from '../i18n/locale';
import { hostPaths } from '../lib/host-paths';
import { plansDoneSince, waitingSecurityPlans } from '../looks/reads';
import { settleResearch } from '../looks/research';
import { agentRuntimeOf, loadAgentRow, type PrincipalRow } from '../read/principals';
import { providerReadiness } from '../runtime/readiness';
import type { Services } from '../services';
import { checkStartsOn, registerChecks } from '../things/quiet/defaults';
import { CHECKING_MAX_MS, recordSecurity, startSecurityCheck, tidySecurity } from './commands';
import { debianFixes, exploitedIds, readFeeds } from './feeds';
import { toJudge } from './findings';
import { type InventoryRead, readInventory } from './inventory';
import { debianRelease, type Lists, matchInventory } from './match';
import { liveFindings } from './reads';
import { FeedStore } from './store';

/** How often the job looks whether something is due. */
export const SECURITY_WATCH_MS = 5 * 60_000;
/** How often the lists are read, and what runs here is compared with them. */
export const COMPARE_EVERY_MS = 60 * 60_000;
/** At most this many checks by the assistant a day. */
export const CHECKS_PER_DAY = 6;
/** Without an AI for this long, Whombat tells what is critical in its own words. */
export const PLAIN_AFTER_MS = 24 * 60 * 60_000;
const DAY_FROM = 8;
const DAY_UNTIL = 22;

/** The check behind it all (watch-defaults.md). */
export const SECURITY_CHECK = 'security.known';
registerChecks([{ check: SECURITY_CHECK, startsOn: true }]);

export interface SecurityWatchOptions {
  /** Tests: whether a turn of the person's could run now (else the provider's readiness). */
  ready?: (agent: PrincipalRow, person: PrincipalRow) => Promise<boolean>;
  /** Tests: the lists are there already. */
  offline?: boolean;
}

export class SecurityWatcher {
  readonly store: FeedStore;
  /** What the last pass read of each Whombat's things, for a question about one CVE. */
  readonly inventories = new Map<string, InventoryRead>();
  #listsAt = Number.NEGATIVE_INFINITY;
  #failed = false;
  #more = false;
  readonly #comparedAt = new Map<string, number>();

  constructor(
    private readonly services: Services,
    private readonly options: SecurityWatchOptions = {},
  ) {
    const home = services.config.WHOMBAT_HOME;
    this.store = new FeedStore(
      home && services.config.NODE_ENV !== 'test'
        ? `${hostPaths({ WHOMBAT_HOME: home }).whombatHome}/security`
        : null,
    );
  }

  async pass(): Promise<void> {
    if (!checkStartsOn(SECURITY_CHECK)) return;
    const now = this.services.clock();
    await this.store.load();
    const listsDue = this.#more || now.getTime() - this.#listsAt >= COMPARE_EVERY_MS;
    if (listsDue && !this.options.offline) {
      const read = await readFeeds(this.services, this.store, now);
      this.#failed = read.failed.length > 0;
      this.#more = read.more;
      this.#listsAt = now.getTime();
    }
    // Nothing is judged from half a list: the first comparison waits until the last weeks are read.
    if (this.#more) return;
    const rows = await this.services.db.select({ id: burrows.id }).from(burrows);
    for (const { id } of rows)
      await this.#burrow(id, now, listsDue).catch((err) =>
        this.services.log.warn({ err: String(err).slice(0, 200), burrowId: id }, 'security: the pass failed'),
      );
  }

  /** Reads the lists and compares now, instead of at the hour (support; the first read takes a few passes). */
  async compareNow(): Promise<void> {
    this.#listsAt = Number.NEGATIVE_INFINITY;
    this.#comparedAt.clear();
    await this.pass();
    for (let i = 0; this.#more && !this.#failed && i < 8; i++) await this.pass();
  }

  /** What to compare with now. */
  async lists(releases: ReadonlySet<string>): Promise<Lists> {
    const [exploited, debian] = await Promise.all([
      exploitedIds(this.store),
      debianFixes(this.store, releases),
    ]);
    return {
      known: this.store.known.values(),
      exploited,
      debian,
      scoreOf: (id) => this.store.scoreOf(id)?.score ?? this.store.known.get(id)?.score ?? null,
    };
  }

  /** The inventory of the last pass, read now when there was none yet. */
  async inventory(burrowId: string): Promise<InventoryRead> {
    const kept = this.inventories.get(burrowId);
    if (kept) return kept;
    const read = await readInventory(this.services, burrowId, this.services.clock());
    this.inventories.set(burrowId, read);
    return read;
  }

  async #burrow(burrowId: string, now: Date, listsRead: boolean): Promise<void> {
    const { services } = this;
    const [burrow] = await services.db.select(burrowColumns).from(burrows).where(eq(burrows.id, burrowId));
    const agent = await loadAgentRow(services.db, burrowId);
    const person = await thePerson(services.db, burrowId);
    if (!burrow || !agent || !person?.accountId) return;
    const as = { burrowId, actorId: agent.id };
    let live = await liveFindings(services.db, burrowId);
    const comparedAt = this.#comparedAt.get(burrowId) ?? Number.NEGATIVE_INFINITY;
    if (
      listsRead ||
      now.getTime() - comparedAt >= COMPARE_EVERY_MS ||
      (await this.#updatedSince(live, comparedAt))
    ) {
      const inventory = await readInventory(services, burrowId, now);
      this.inventories.set(burrowId, inventory);
      const releases = new Set(inventory.servers.flatMap((s) => debianRelease(s) ?? []));
      const matches = matchInventory(inventory, await this.lists(releases));
      const out = await services.pipeline.commit(
        recordSecurity,
        {
          matches,
          unread: inventory.unread.slice(0, 500),
          places: inventory.places.slice(0, 199).concat(
            inventory.services.length
              ? [
                  {
                    thing: 'connections',
                    name: '',
                    state: 'read' as const,
                    why: 'services',
                    count: inventory.services.length,
                  },
                ]
              : [],
          ),
          readAt: this.store.state.readAt ? new Date(this.store.state.readAt) : null,
          failed: this.#failed,
        },
        as,
      );
      if (out.status === 'ok') this.#comparedAt.set(burrowId, now.getTime());
      live = await liveFindings(services.db, burrowId);
    }
    await this.#endPlans(live, burrowId, as);

    const ready = this.options.ready
      ? await this.options.ready(agent, person)
      : (await providerReadiness(services, agent, agentRuntimeOf(agent.runtime).provider, person)).ok;
    const locale = await burrowLocale(services, burrowId);
    const { ended, waiting } = await this.#checks(live, now);
    const plain = ready
      ? []
      : live
          .filter(
            (f) =>
              f.state === 'open' &&
              !f.ignoredAt &&
              (f.exploited || f.severity === 'critical') &&
              now.getTime() - f.foundAt.getTime() >= PLAIN_AFTER_MS,
          )
          .slice(0, SECURITY_ITEMS_MAX)
          .map((f) => f.id);
    if (ended.length || plain.length) {
      await services.pipeline.commit(tidySecurity, { ended, plain, personId: person.id, locale }, as);
      return;
    }
    if (waiting || !ready) return;
    const next = toJudge(live, SECURITY_ITEMS_MAX);
    if (!next.length) return;
    const hour = zonedParts(now.toISOString(), burrow.timeZone).hour;
    if (!next.some((f) => f.exploited) && (hour < DAY_FROM || hour >= DAY_UNTIL)) return;
    if ((await this.#checksToday(burrowId, startOfLocalDay(now, burrow.timeZone))) >= CHECKS_PER_DAY) return;
    await services.pipeline.commit(
      startSecurityCheck,
      { findingIds: next.map((f) => f.id), personId: person.id },
      as,
    );
  }

  /** Whether an update plan of these findings was carried out since: what it fixed goes from the page at once. */
  async #updatedSince(live: readonly SecurityFindingRow[], since: number): Promise<boolean> {
    const ids = [...new Set(live.flatMap((f) => (f.researchId ? [f.researchId] : [])))];
    if (!ids.length || !Number.isFinite(since)) return false;
    return plansDoneSince(this.services.db, ids, new Date(since));
  }

  /** Ends the plans that still wait while nothing they were about is there any more (updated by other means). */
  async #endPlans(
    live: readonly SecurityFindingRow[],
    burrowId: string,
    as: { burrowId: string; actorId: string },
  ): Promise<void> {
    const still = new Set(live.flatMap((f) => (f.researchId ? [f.researchId] : [])));
    const waiting = await waitingSecurityPlans(this.services.db, burrowId);
    const gone = waiting.filter((id) => !still.has(id));
    if (gone.length)
      await this.services.pipeline.commit(
        settleResearch,
        { gone: gone.slice(0, 100), unreported: [], revive: [] },
        as,
      );
  }

  /** The checks under way: those that ended without a verdict or took too long, and whether one still runs. */
  async #checks(
    live: readonly SecurityFindingRow[],
    now: Date,
  ): Promise<{ ended: string[]; waiting: boolean }> {
    const checking = live.filter((f) => f.state === 'checking' && f.dispatchId);
    const ids = [...new Set(checking.map((f) => f.dispatchId as string))];
    if (!ids.length) return { ended: [], waiting: false };
    const done = new Set(
      (
        await this.services.db
          .select({ id: dispatches.id })
          .from(dispatches)
          .where(and(inArray(dispatches.id, ids), inArray(dispatches.state, ['done', 'failed', 'cancelled'])))
      ).map((d) => d.id),
    );
    const late = (id: string) =>
      checking.some((f) => f.dispatchId === id && now.getTime() - f.changedAt.getTime() >= CHECKING_MAX_MS);
    const ended = ids.filter((id) => done.has(id) || late(id));
    return { ended, waiting: ended.length < ids.length };
  }

  async #checksToday(burrowId: string, since: Date): Promise<number> {
    const [row] = await this.services.db
      .select({ n: sql<number>`count(*)::int` })
      .from(dispatches)
      .where(
        and(
          eq(dispatches.burrowId, burrowId),
          eq(dispatches.trigger, 'security'),
          gte(dispatches.createdAt, since),
        ),
      );
    return row?.n ?? 0;
  }
}

const watchers = new WeakMap<Services, SecurityWatcher>();

/** The box's one watcher: its lists and its last read of what runs here. */
export function securityFor(services: Services): SecurityWatcher {
  let w = watchers.get(services);
  if (!w) {
    w = new SecurityWatcher(services);
    watchers.set(services, w);
  }
  return w;
}

/** Tests: a watcher with its own options for these services. */
export function useSecurityWatcherForTests(
  services: Services,
  options: SecurityWatchOptions,
): SecurityWatcher {
  const w = new SecurityWatcher(services, options);
  watchers.set(services, w);
  return w;
}

/** The last pass kept for a burrow. */
export async function lastPass(services: Services, burrowId: string) {
  const [row] = await services.db.select().from(securityPasses).where(eq(securityPasses.burrowId, burrowId));
  return row ?? null;
}
