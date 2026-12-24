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
import { debianFixes, exploitedIds, finishHistory, readFeeds } from './feeds';
import { toJudge } from './findings';
import { readHistory } from './history';
import { coverage, type InventoryRead, lookForNewImages, readInventory } from './inventory';
import { type Lists, matchInventory, releasesOf } from './match';
import { liveFindings } from './reads';
import { releasesFor } from './releases';
import { FeedStore } from './store';

/** How often the job looks whether something is due. */
export const SECURITY_WATCH_MS = 5 * 60_000;
/** How often the lists are read, and what runs here is compared with them. */
export const COMPARE_EVERY_MS = 60 * 60_000;
/** How often an Unraid server where a fix waits for a newer image looks for one. */
const LOOK_FOR_IMAGES_MS = 24 * 60 * 60_000;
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
  /** When each Unraid server was last asked to look for newer images. */
  readonly #lookedAt = new Map<string, number>();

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

  #running: Promise<void> | null = null;
  #archive: AbortController | null = null;
  #staged: Awaited<ReturnType<typeof readHistory>> | null = null;

  close() {
    this.#archive?.abort();
  }

  pass(): Promise<void> {
    this.#running ??= this.#pass().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  /** Import in the background. Only a normal pass can install the result, after applying any newer changes. */
  async #startHistory(now: Date) {
    const { tag, history, historyAttempt, revision } = this.store.state;
    if (
      this.options.offline ||
      this.#archive ||
      this.#staged ||
      history?.revision === revision ||
      !tag ||
      !/\d{4}Z$/.test(tag) ||
      (historyAttempt && now.getTime() - Date.parse(historyAttempt) < 6 * COMPARE_EVERY_MS)
    )
      return;
    this.store.state.historyAttempt = now.toISOString();
    await this.store.save(now);
    const needed = new Set(await exploitedIds(this.store));
    const debian = await debianFixes(this.store, new Set(['trixie', 'bookworm', 'bullseye', 'forky']));
    for (const f of debian) for (const id of f.cves) needed.add(id);
    for (const inventory of this.inventories.values()) {
      const { fixes } = await releasesFor(this.services, this.store, releasesOf(inventory), false);
      for (const f of fixes) for (const id of f.cves) needed.add(id);
    }
    this.#archive = new AbortController();
    const signal = AbortSignal.any([this.#archive.signal, AbortSignal.timeout(30 * 60_000)]);
    void readHistory(this.services, tag, needed, signal)
      .then((result) => {
        if (result.count < 400_000) throw new Error('incomplete CVE release');
        this.#staged = result;
        this.#listsAt = Number.NEGATIVE_INFINITY;
      })
      .catch(() => {
        if (!signal.aborted) this.services.log.warn('security: could not load older CVE records');
      })
      .finally(() => {
        this.#archive = null;
      });
  }

  async #pass(): Promise<void> {
    if (!checkStartsOn(SECURITY_CHECK)) return;
    const now = this.services.clock();
    await this.store.load();
    if (this.#staged) {
      const staged = this.#staged;
      this.#staged = null;
      await finishHistory(this.services, this.store, staged, now).catch(() => {
        this.services.log.warn('security: could not bring CVE history up to date');
      });
      this.#listsAt = Number.NEGATIVE_INFINITY;
    }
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
    if (listsDue) await this.#startHistory(now);
  }

  /** Reads the lists and compares now, instead of at the hour (support; the first read takes a few passes). */
  async compareNow(): Promise<void> {
    await this.#running;
    this.#listsAt = Number.NEGATIVE_INFINITY;
    this.#comparedAt.clear();
    await this.pass();
    for (let i = 0; this.#more && !this.#failed && i < 8; i++) await this.pass();
  }

  /** What to compare with now. */
  async lists(
    releases: ReadonlySet<string>,
    refresh = false,
  ): Promise<Lists & { available: Set<string>; stale: Set<string> }> {
    const names = new Set([...releases].filter((r) => r.startsWith('debian:')).map((r) => r.slice(7)));
    const [exploited, debian, other] = await Promise.all([
      exploitedIds(this.store),
      debianFixes(this.store, names),
      releasesFor(this.services, this.store, releases, refresh && !this.options.offline),
    ]);
    for (const f of debian) other.available.add('debian:' + f.release);
    return {
      available: other.available,
      stale: other.stale,
      distros: other.fixes,
      detailOf: (id) => this.store.known.get(id) ?? this.store.scoreOf(id),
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
      const lists = await this.lists(releasesOf(inventory), true);
      coverage(inventory, lists.available, lists.stale);
      if (!this.options.offline && this.store.state.history?.revision !== this.store.state.revision)
        inventory.places.unshift({ thing: 'history', name: '', state: 'partly', why: 'history' });
      const matches = matchInventory(inventory, lists);
      const out = await services.pipeline.commit(
        recordSecurity,
        {
          matches,
          unread: inventory.unread,
          places: inventory.places.slice(0, 200),
          readAt: this.store.state.readAt ? new Date(this.store.state.readAt) : null,
          failed: this.#failed || lists.stale.size > 0,
          locale: await burrowLocale(services, burrowId),
        },
        as,
      );
      if (out.status === 'ok') this.#comparedAt.set(burrowId, now.getTime());
      live = await liveFindings(services.db, burrowId);
      await this.#lookForImages(live, inventory, now);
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

  /** Once a day, an Unraid server where a fix waits for a newer image looks whether there is one. */
  async #lookForImages(live: readonly SecurityFindingRow[], inventory: InventoryRead, now: Date) {
    const waiting = new Set(
      live.flatMap((f) => (f.ignoredAt ? [] : f.targets.filter((t) => t.waits).map((t) => t.thing))),
    );
    for (const s of inventory.servers) {
      const last = this.#lookedAt.get(s.id) ?? Number.NEGATIVE_INFINITY;
      if (s.platform !== 'unraid' || !waiting.has(`server:${s.id}`)) continue;
      if (now.getTime() - last < LOOK_FOR_IMAGES_MS) continue;
      this.#lookedAt.set(s.id, now.getTime());
      await lookForNewImages(this.services, s.id).catch((err) =>
        this.services.log.debug(
          { err: String(err).slice(0, 200), serverId: s.id },
          'security: no image look',
        ),
      );
    }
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
