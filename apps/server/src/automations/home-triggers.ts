/**
 * Home Assistant and UniFi Protect as triggers (docs/decisions/direct-automations.md). Only what live automations name is
 * followed: for each Home Assistant connection one lasting socket subscribed to exactly the entities their `home_state`
 * triggers name (never every entity), and of Protect's event stream (which the box follows anyway) only the connections
 * a `protect` trigger listens to. Each change that matters is signed through the commit pipeline as the burrow's smart
 * home signer (`home.state_changed`, `protect.detected`, no text: they show in no feed), and the trigger scan starts
 * runs on them. Everything stays on the box and needs no internet: Home Assistant and Protect are on the person's
 * network.
 */
import {
  ConnectionId,
  HOME_STATE_CHANGED,
  HomeStateChanged,
  PROTECT_DETECTED,
  ProtectDetected,
  type ProtectEvent,
  protectEventsOf,
} from '@whombat/core';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { callTarget } from '../connections/call-target';
import { onConnectionLifecycle } from '../connections/lifecycle';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import { automations, automationVersions, catalogConnections } from '../db/schema/index';
import { burrowSystemPrincipal } from '../domain/system-principals';
import { forbidden } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { haLivePoolFor } from '../things/kinds/ha-live';
import type { Detection } from '../things/kinds/home/protect-events';

/** `principals.system` of the smart home signer. */
export const SYSTEM_SMART_HOME = 'smart_home';

/** The burrow's smart home signer: signs what Home Assistant and Protect saw, for the automations that listen. */
export const smartHomePrincipal = burrowSystemPrincipal({
  system: SYSTEM_SMART_HOME,
  name: 'Smart home',
  handle: 'smart-home',
  doing: 'Notices what Home Assistant and UniFi Protect see, for the automations that listen to them.',
  job: 'Notices when something your automations name changes in Home Assistant, or when UniFi Protect rings or sees something, so those automations can start.',
  line: { type: 'home.system_principal', where: 'Smart home' },
});

/* What live automations listen to ----------------------------------------------------------------------------------- */

/** What the live automations listen to. */
export interface Listened {
  /** Home Assistant connections: for each entity a trigger names, the states (lower case) a trigger changes it to. */
  home: Map<string, Map<string, Set<string>>>;
  /** UniFi Protect connections: the events a trigger names. */
  protect: Map<string, Set<ProtectEvent>>;
}

const lower = (s: string) => s.trim().toLowerCase();

/** What a set of live definitions listens to (pure). */
export function listenedOf(definitions: readonly unknown[]): Listened {
  const out: Listened = { home: new Map(), protect: new Map() };
  for (const definition of definitions) {
    const triggers = (definition as { triggers?: unknown } | null)?.triggers;
    if (!Array.isArray(triggers)) continue;
    for (const raw of triggers) {
      const t = raw as Record<string, unknown> | null;
      if (!t || typeof t.connectionId !== 'string') continue;
      if (t.kind === 'home_state' && typeof t.entity === 'string' && typeof t.to === 'string') {
        const entities = out.home.get(t.connectionId) ?? new Map<string, Set<string>>();
        const states = entities.get(t.entity) ?? new Set<string>();
        states.add(lower(t.to));
        entities.set(t.entity, states);
        out.home.set(t.connectionId, entities);
      } else if (t.kind === 'protect' && typeof t.event === 'string') {
        const events = out.protect.get(t.connectionId) ?? new Set<ProtectEvent>();
        events.add(t.event as ProtectEvent);
        out.protect.set(t.connectionId, events);
      }
    }
  }
  return out;
}

/** What the published, switched-on automations listen to now. */
export async function listenedHome(db: Db | Tx): Promise<Listened> {
  const rows = await db
    .select({ definition: automationVersions.definition })
    .from(automations)
    .innerJoin(
      automationVersions,
      and(
        eq(automationVersions.automationId, automations.id),
        eq(automationVersions.n, automations.currentVersion),
      ),
    )
    .where(
      and(
        eq(automations.status, 'published'),
        isNull(automations.deletedAt),
        sql`exists (select 1 from jsonb_array_elements(${automationVersions.definition} -> 'triggers') as t
          where t ->> 'kind' in ('home_state', 'protect'))`,
      ),
    );
  return listenedOf(rows.map((r) => r.definition));
}

/* Home Assistant's entity messages ------------------------------------------------------------------------------------ */

/** One change of state to sign. */
export type HomeChange = Omit<HomeStateChanged, 'connectionId'>;

/** What Whombat last heard of an entity: its state, its friendly name and when Home Assistant says it last changed. */
export interface KnownEntity {
  state: string;
  name: string | null;
  /** Home Assistant's `last_changed` (seconds since 1970); null when it didn't say. */
  changedAt?: number | null;
}

const STATE_MAX = 64;

/** A change Whombat only hears of when it follows again (after Home Assistant was away) starts nothing after this. */
export const HOME_CHANGE_FRESH_MS = 2 * 60_000;

const timeOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * What one `subscribe_entities` event changes (pure): `known` (each entity's last state, name and time of change) is
 * brought up to date and the changes that matter come back. Home Assistant sends every followed entity once (`a`) when
 * the subscription starts and then only what changed (`c`, the new state under `+.s`, its time under `+.lc`). An entity
 * seen for the first time invents no change; one seen again after a reconnect with another state did change meanwhile,
 * but only a change younger than two minutes by its own `lc` is signed: a door opened while Home Assistant was away for
 * an hour is no news at reconnect. `now` is Home Assistant's own time now (its clock, not the box's, as `lc` is), null
 * when it didn't say: then no change heard only at a reconnect is signed. A change matters when it goes to a state a
 * trigger names, or leaves one (a wait for `forMinutes` ends then). Attributes alone change nothing.
 */
export function homeChangesOf(
  known: Map<string, KnownEntity>,
  watched: ReadonlyMap<string, ReadonlySet<string>>,
  event: unknown,
  now: number | null = Date.now(),
): HomeChange[] {
  const e = (event ?? {}) as Record<string, unknown>;
  const changes: HomeChange[] = [];
  const seen = (entity: string, state: unknown, attributes: unknown, lc: unknown, again: boolean) => {
    const states = watched.get(entity);
    if (!states || typeof state !== 'string' || !state.trim()) return;
    const before = known.get(entity);
    const friendly = (attributes as { friendly_name?: unknown } | null)?.friendly_name;
    const name =
      typeof friendly === 'string' && friendly.trim()
        ? friendly.trim().slice(0, 120)
        : (before?.name ?? null);
    const to = state.trim().slice(0, STATE_MAX);
    const changedAt = timeOf(lc) ?? before?.changedAt ?? null;
    known.set(entity, { state: to, name, changedAt });
    if (!before || lower(before.state) === lower(to)) return;
    if (!states.has(lower(to)) && !states.has(lower(before.state))) return;
    // Heard again after a reconnect: only when Home Assistant says, by its own clock, that it changed just now.
    if (
      again &&
      (now === null || timeOf(lc) === null || now - (timeOf(lc) as number) * 1000 > HOME_CHANGE_FRESH_MS)
    )
      return;
    changes.push({ entity, name, from: before.state, to, ...(changedAt !== null ? { changedAt } : {}) });
  };
  const added = e.a && typeof e.a === 'object' ? (e.a as Record<string, Record<string, unknown> | null>) : {};
  for (const [entity, v] of Object.entries(added)) seen(entity, v?.s, v?.a, v?.lc, true);
  const changed =
    e.c && typeof e.c === 'object' ? (e.c as Record<string, Record<string, unknown> | null>) : {};
  for (const [entity, v] of Object.entries(changed)) {
    const plus = (v?.['+'] ?? null) as Record<string, unknown> | null;
    if (plus && 's' in plus) seen(entity, plus.s, plus.a, plus.lc, false);
    else if (plus?.a) {
      const before = known.get(entity);
      if (before) seen(entity, before.state, plus.a, plus.lc, false);
    }
  }
  return changes;
}

/**
 * The followed entities one `subscribe_entities` event says are gone (pure): those Home Assistant removed (`r`), and,
 * for `full` (the first event after subscribing, which lists every followed entity there is), those it doesn't list.
 * They are forgotten in `known`: one that comes back is a first sight, not a change from before it went.
 */
export function homeGoneOf(
  known: Map<string, KnownEntity>,
  watched: ReadonlyMap<string, unknown>,
  event: unknown,
  full: boolean,
): string[] {
  const e = (event ?? {}) as Record<string, unknown>;
  const gone = new Set<string>();
  if (Array.isArray(e.r)) for (const id of e.r) if (typeof id === 'string' && watched.has(id)) gone.add(id);
  const listed = e.a && typeof e.a === 'object' ? (e.a as Record<string, unknown>) : null;
  if (full && listed) for (const id of watched.keys()) if (!(id in listed)) gone.add(id);
  for (const id of gone) known.delete(id);
  return [...gone];
}

/**
 * Forgets what was heard of entities no longer followed: followed again later, an entity's first state is a first
 * sight, not a change from a state long gone.
 */
export function forgetUnwatched(
  heard: { keys(): Iterable<string>; delete(entity: string): boolean },
  watched: ReadonlyMap<string, unknown>,
): void {
  for (const entity of [...heard.keys()]) if (!watched.has(entity)) heard.delete(entity);
}

/* Signing ------------------------------------------------------------------------------------------------------------ */

async function requireSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!smartHomePrincipal.is(row)) throw forbidden('Only Whombat’s smart home signer notes these.');
}

/**
 * Signs what a Home Assistant or Protect connection saw: one `home.state_changed` per change, one `protect.detected`
 * per sighting. Nothing for a connection that is gone, or isn't Home Assistant or Protect.
 */
export const noteSmartHome = defineCommand({
  name: 'home.noted',
  schema: z.object({
    connectionId: ConnectionId,
    changes: z
      .array(HomeStateChanged.omit({ connectionId: true }))
      .max(50)
      .default([]),
    detections: z
      .array(ProtectDetected.omit({ connectionId: true }))
      .max(20)
      .default([]),
  }),
  async apply(tx, ctx, input) {
    await requireSigner(tx, ctx.actor.id);
    const [row] = await tx
      .select({ catalogId: catalogConnections.catalogId })
      .from(catalogConnections)
      .where(
        and(eq(catalogConnections.id, input.connectionId), eq(catalogConnections.burrowId, ctx.burrow.id)),
      );
    if (!row) return { signed: 0 };
    let signed = 0;
    if (row.catalogId === 'homeassistant')
      for (const c of input.changes) {
        await ctx.emit({
          type: HOME_STATE_CHANGED,
          kind: 'System',
          text: null,
          where: null,
          payload: HomeStateChanged.parse({ connectionId: input.connectionId, ...c }),
        });
        signed++;
      }
    if (row.catalogId === 'unifi_protect')
      for (const d of input.detections) {
        await ctx.emit({
          type: PROTECT_DETECTED,
          kind: 'System',
          text: null,
          where: null,
          payload: ProtectDetected.parse({ connectionId: input.connectionId, ...d }),
        });
        signed++;
      }
    const services = ctx.services;
    if (signed) ctx.after(async () => services.automations.nudge());
    return { signed };
  },
});

export const SMART_HOME_COMMANDS = [noteSmartHome];

/** An entity's state now, as Home Assistant's socket last said it, and its `last_changed` (null when it didn't say). */
export interface HomeEntityNow {
  state: string;
  changedAt: number | null;
}

/* Following Home Assistant -------------------------------------------------------------------------------------------- */

/** A sensor that flaps signs at most this many changes per entity in `FLAP_WINDOW_MS`; the rest only update its state. */
const FLAP_MAX = 20;
const FLAP_WINDOW_MS = 10 * 60_000;
const TRIGGERS_SUB_KEY = 'triggers';
const TRIGGERS_REG_SUB_KEY = 'triggers:reg:entity';
const TRIGGER_EXCLUSION_RETRY_MS = 24 * 60 * 60_000;
const TRIGGER_EXCLUSION_ERROR_BACKOFF_MS = 60 * 60_000;

function parseTriggerRegistryEvent(event: unknown): { action: string | null; entityIds: string[] } {
  const rec = (event ?? {}) as Record<string, unknown>;
  const data = rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : rec;
  const action = typeof data.action === 'string' ? data.action : null;
  const ids = new Set<string>();
  if (typeof data.entity_id === 'string' && data.entity_id.includes('.')) ids.add(data.entity_id);
  if (typeof data.old_entity_id === 'string' && data.old_entity_id.includes('.')) {
    ids.add(data.old_entity_id);
  }
  return { action, entityIds: [...ids] };
}

interface TriggerBatch {
  key: string;
  entities: string[];
  /** True once this batch has received its initial snapshot event on the current socket. */
  live: boolean;
}

/** One Home Assistant connection's trigger subscriptions on the shared live socket pool. */
class HomeFollower {
  #closed = false;
  /** How far Home Assistant's clock is ahead of the box's, as the shared socket's answer said; null when it didn't. */
  #clockAhead: number | null = null;
  readonly #known = new Map<string, KnownEntity>();
  /** Followed entities Home Assistant removed, or didn't list when their batch started. */
  readonly #gone = new Set<string>();
  readonly #signedAt = new Map<string, number[]>();
  /** Single entities proven too large for the 4 MiB live socket on their own (entityId → excludedAtMs), kept across unwatch. */
  readonly #excluded: Map<string, number>;
  readonly #probing = new Set<string>();
  #watchingRegistry = false;
  readonly #batches = new Map<string, TriggerBatch>();
  #nextBatchId = 1;
  #watched: Map<string, Set<string>>;
  #key: string;
  #row: CatalogConnectionRow;

  constructor(
    private readonly watch: SmartHomeTriggers,
    private readonly services: Services,
    row: CatalogConnectionRow,
    readonly version: string,
    watched: Map<string, Set<string>>,
    excluded: Map<string, number>,
  ) {
    this.#row = row;
    this.#watched = watched;
    this.#excluded = excluded;
    this.#key = [...watched.keys()].sort().join(',');
  }

  get row(): CatalogConnectionRow {
    return this.#row;
  }

  excludedEntities(): string[] {
    return [...this.#excluded.keys()].sort();
  }

  /** Updates the cached connection row when only non-target metadata (such as an OAuth token refresh) changed. */
  updateRow(row: CatalogConnectionRow): void {
    this.#row = row;
  }

  start(): void {
    this.#syncRegistrySub();
    const entities = [...this.#watched.keys()].filter((e) => !this.#excluded.has(e)).sort();
    if (entities.length === 0) return;
    const batch: TriggerBatch = { key: TRIGGERS_SUB_KEY, entities, live: false };
    this.#batches.set(batch.key, batch);
    this.#subscribeBatch(batch);
  }

  /** Follows these entities now: unchanged sets keep their batches; changes update only affected batches. */
  follow(watched: Map<string, Set<string>>): void {
    this.#watched = watched;
    forgetUnwatched(this.#known, watched);
    forgetUnwatched(this.#signedAt, watched);
    forgetUnwatched(this.#gone, watched);
    // Keep exclusions of entities nobody watches right now; prune only when HA removes them or a 4 MiB probe succeeds.
    const key = [...watched.keys()].sort().join(',');
    if (key === this.#key) return;
    this.#key = key;
    this.#reconcileBatches();
  }

  #reconcileBatches(): void {
    const watched = this.#watched;
    const pool = haLivePoolFor(this.services);
    const assigned = new Set<string>();
    const dirty: TriggerBatch[] = [];

    for (const [bKey, batch] of [...this.#batches.entries()]) {
      const kept = batch.entities.filter((eid) => watched.has(eid) && !this.#excluded.has(eid));
      if (kept.length === 0) {
        this.#batches.delete(bKey);
        pool.removeSubscription(this.row.id, bKey);
        continue;
      }
      if (kept.length !== batch.entities.length) {
        batch.entities = kept;
        batch.live = false;
        dirty.push(batch);
      }
      for (const eid of kept) assigned.add(eid);
    }

    const added = [...watched.keys()].filter((eid) => !this.#excluded.has(eid) && !assigned.has(eid)).sort();
    if (added.length > 0) {
      if (this.#batches.size === 0) {
        const batch: TriggerBatch = { key: TRIGGERS_SUB_KEY, entities: added, live: false };
        this.#batches.set(batch.key, batch);
        dirty.push(batch);
      } else if (this.#batches.size === 1) {
        const single = this.#batches.values().next().value;
        if (single) {
          single.entities = [...single.entities, ...added].sort();
          single.live = false;
          if (!dirty.includes(single)) dirty.push(single);
        }
      } else {
        const batch: TriggerBatch = {
          key: `${TRIGGERS_SUB_KEY}:b${++this.#nextBatchId}`,
          entities: added,
          live: false,
        };
        this.#batches.set(batch.key, batch);
        dirty.push(batch);
      }
    }

    for (const batch of dirty) this.#subscribeBatch(batch);
  }

  /** Keeps an `entity_registry_updated` subscription active whenever this connection has excluded trigger entities. */
  #syncRegistrySub(): void {
    if (this.#closed) return;
    const pool = haLivePoolFor(this.services);
    if (this.#excluded.size > 0 && !this.#watchingRegistry) {
      this.#watchingRegistry = true;
      pool.setSubscription(this.#row, TRIGGERS_REG_SUB_KEY, {
        type: 'subscribe_events',
        data: { event_type: 'entity_registry_updated' },
        onEvent: (ev) => {
          const { action, entityIds } = parseTriggerRegistryEvent(ev);
          if (action === 'remove') {
            for (const eid of entityIds) this.#excluded.delete(eid);
            this.#syncRegistrySub();
          } else {
            const matched = entityIds.filter((eid) => this.#excluded.has(eid));
            if (matched.length > 0) this.retryExclusions(matched);
          }
        },
      });
    } else if (this.#excluded.size === 0 && this.#watchingRegistry) {
      this.#watchingRegistry = false;
      pool.removeSubscription(this.row.id, TRIGGERS_REG_SUB_KEY);
    }
  }

  /** Tests excluded trigger entities on a short-lived 4 MiB socket so the shared socket never drops. */
  retryExclusions(entityIds?: readonly string[]): boolean {
    if (this.#closed || this.#excluded.size === 0) return false;
    const targets = (
      entityIds ? entityIds.filter((eid) => this.#excluded.has(eid)) : [...this.#excluded.keys()]
    ).filter((eid) => !this.#probing.has(eid));
    if (targets.length === 0) return false;
    for (const eid of targets) {
      this.#probing.add(eid);
      void this.#probeExcluded(eid);
    }
    return true;
  }

  retryDueExclusions(): boolean {
    const nowMs = this.services.clock().getTime();
    const due: string[] = [];
    for (const [eid, atMs] of this.#excluded.entries()) {
      if (nowMs - atMs >= TRIGGER_EXCLUSION_RETRY_MS) due.push(eid);
    }
    return due.length > 0 ? this.retryExclusions(due) : false;
  }

  async #probeExcluded(entityId: string): Promise<void> {
    try {
      if (this.#closed || !this.#excluded.has(entityId)) return;
      const pool = haLivePoolFor(this.services);
      const res = await pool.probeEntityWithinLimit(this.#row, entityId);
      if (this.#closed || !this.#excluded.has(entityId)) return;
      if (res.status === 'oversized') {
        this.#excluded.set(entityId, this.services.clock().getTime());
        return;
      }
      if (res.status !== 'ok') {
        // Back off ~1 hour on transient probe errors so the 30 s tick doesn't open a new 4 MiB socket every tick while HA is down.
        this.#excluded.set(
          entityId,
          this.services.clock().getTime() - TRIGGER_EXCLUSION_RETRY_MS + TRIGGER_EXCLUSION_ERROR_BACKOFF_MS,
        );
        return;
      }
      this.#excluded.delete(entityId);
      this.#syncRegistrySub();
      if (res.present && this.#watched.has(entityId)) {
        const batch: TriggerBatch = {
          key: `${TRIGGERS_SUB_KEY}:b${++this.#nextBatchId}`,
          entities: [entityId],
          live: false,
        };
        this.#batches.set(batch.key, batch);
        this.#subscribeBatch(batch);
      }
    } finally {
      this.#probing.delete(entityId);
    }
  }

  /**
   * The entity's state now and when it changed; `gone` when Home Assistant removed it or doesn't have it; null when
   * Whombat doesn't know it (not connected, excluded, or not said).
   */
  current(entity: string): HomeEntityNow | 'gone' | null {
    if (this.#excluded.has(entity)) return null;
    let batch: TriggerBatch | undefined;
    for (const b of this.#batches.values()) {
      if (b.entities.includes(entity)) {
        batch = b;
        break;
      }
    }
    if (!batch?.live) return null;
    if (this.#gone.has(entity)) return 'gone';
    const known = this.#known.get(entity);
    return known ? { state: known.state, changedAt: known.changedAt ?? null } : null;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const pool = haLivePoolFor(this.services);
    if (this.#watchingRegistry) {
      this.#watchingRegistry = false;
      pool.removeSubscription(this.row.id, TRIGGERS_REG_SUB_KEY);
    }
    for (const bKey of [...this.#batches.keys()]) {
      pool.removeSubscription(this.row.id, bKey);
    }
    this.#batches.clear();
    this.#probing.clear();
  }

  #subscribeBatch(batch: TriggerBatch): void {
    if (this.#closed || batch.entities.length === 0) return;
    const pool = haLivePoolFor(this.services);
    const entities = [...batch.entities];
    pool.setSubscription(this.row, batch.key, {
      type: 'subscribe_entities',
      data: { entity_ids: entities },
      onEvent: (event) => this.#event(batch, event),
      onSubscribed: (clockAheadMs) => {
        this.#clockAhead = clockAheadMs;
        batch.live = false;
      },
      onDisconnected: (_downSince, info) => {
        batch.live = false;
        if (info?.payloadTooLarge && info.payloadTooLargeKey === batch.key) {
          this.#splitCulpritBatch(batch);
        }
      },
    });
  }

  #splitCulpritBatch(batch: TriggerBatch): void {
    if (this.#closed || this.#batches.get(batch.key) !== batch) return;
    const pool = haLivePoolFor(this.services);

    if (batch.entities.length <= 1) {
      const entityId = batch.entities[0];
      if (entityId) {
        this.#excluded.set(entityId, this.services.clock().getTime());
        this.#known.delete(entityId);
        this.#gone.delete(entityId);
        this.services.log.warn(
          { connectionId: this.row.id, entityId },
          'excluding Home Assistant trigger entity whose live state exceeds the 4 MiB socket limit',
        );
        this.#syncRegistrySub();
      }
      this.#batches.delete(batch.key);
      pool.removeSubscription(this.row.id, batch.key);
    } else {
      const mid = Math.ceil(batch.entities.length / 2);
      const left: TriggerBatch = {
        key: `${TRIGGERS_SUB_KEY}:b${++this.#nextBatchId}`,
        entities: batch.entities.slice(0, mid),
        live: false,
      };
      const right: TriggerBatch = {
        key: `${TRIGGERS_SUB_KEY}:b${++this.#nextBatchId}`,
        entities: batch.entities.slice(mid),
        live: false,
      };
      // Add the split halves BEFORE removing the culprit so the pool never drops idle and resets its reconnect cap.
      this.#batches.set(left.key, left);
      this.#batches.set(right.key, right);
      this.#subscribeBatch(left);
      this.#subscribeBatch(right);
      this.#batches.delete(batch.key);
      pool.removeSubscription(this.row.id, batch.key);
    }

    pool.scheduleFastReconnect(this.row.id);
  }

  #event(batch: TriggerBatch, event: unknown): void {
    if (this.#closed || this.#batches.get(batch.key) !== batch) return;
    const batchWatched = new Map<string, Set<string>>();
    for (const eid of batch.entities) {
      const states = this.#watched.get(eid);
      if (states) batchWatched.set(eid, states);
    }
    // The first event after subscribing lists every followed entity in this batch that Home Assistant has.
    const full = !batch.live;
    if (full) {
      for (const eid of batch.entities) this.#gone.delete(eid);
    }
    for (const id of homeGoneOf(this.#known, batchWatched, event, full)) this.#gone.add(id);
    const added = (event as { a?: unknown } | null)?.a;
    if (added && typeof added === 'object') for (const id of Object.keys(added)) this.#gone.delete(id);
    // Home Assistant's own time now, so its `last_changed` is never judged by another clock.
    const haNow = this.#clockAhead === null ? null : this.services.clock().getTime() + this.#clockAhead;
    const changes = homeChangesOf(this.#known, batchWatched, event, haNow);
    batch.live = true;
    const now = Date.now();
    const kept = changes.filter((c) => {
      const recent = (this.#signedAt.get(c.entity) ?? []).filter((t) => now - t < FLAP_WINDOW_MS);
      if (recent.length >= FLAP_MAX) return false;
      recent.push(now);
      this.#signedAt.set(c.entity, recent);
      return true;
    });
    if (kept.length) this.watch.sign(this.row, { changes: kept });
  }
}

/* The watch --------------------------------------------------------------------------------------------------------- */

/** A Protect sighting older than this when it arrives (a replay after a reconnect) starts nothing. */
const SIGHTING_FRESH_MS = 2 * 60_000;
const SIGHTINGS_REMEMBERED = 500;
const TICK_MS = 30_000;
const RECONCILE_MS = 5 * 60_000;

/**
 * The server's smart home triggers: Home Assistant followers for the entities live automations name, and Protect's
 * sightings signed for the connections they listen to. Changes refresh the subscriptions, with a periodic safety read.
 */
export class SmartHomeTriggers {
  readonly #followers = new Map<string, HomeFollower>();
  /** Per-connection excluded trigger entities (entityId → excludedAtMs), kept even while unwatched. */
  readonly #excludedByConn = new Map<string, Map<string, number>>();
  #listened: Listened = { home: new Map(), protect: new Map() };
  readonly #sighted = new Set<string>();
  readonly #chains = new Map<string, Promise<void>>();
  #stops: (() => void)[] = [];
  #closed = false;
  #ticking: Promise<void> | null = null;
  #needsReconcile = false;
  #nextReconcileAt = 0;
  #ready: boolean | undefined;

  constructor(private readonly services: Services) {}

  #excludedMapFor(connectionId: string): Map<string, number> {
    let map = this.#excludedByConn.get(connectionId);
    if (!map) {
      map = new Map();
      this.#excludedByConn.set(connectionId, map);
    }
    return map;
  }

  start(): void {
    if (this.#stops.length || this.#closed) return;
    this.#stops.push(
      this.services.housekeeping.add('smart home triggers', TICK_MS, () => this.#maintain(), {
        first: 'tick',
      }),
      onConnectionLifecycle(this.services, (event) => {
        if (event.type === 'tiers') return;
        this.#followers.get(event.connectionId)?.close();
        this.#followers.delete(event.connectionId);
        if (event.type === 'removed') this.#excludedByConn.delete(event.connectionId);
        if (this.#ticking || this.#listened.home.has(event.connectionId)) void this.tick();
      }),
    );
  }

  async #maintain(): Promise<void> {
    if (this.#closed || this.services.schemaAccess === 'read-only') return;
    if (
      this.services.clock().getTime() >= this.#nextReconcileAt ||
      (await this.services.newerAutomations.directReady()) !== this.#ready
    ) {
      await this.tick();
      return;
    }
    this.retryDueExclusions();
  }

  /** Follows what live automations name now (opens, changes and closes followers). */
  tick(): Promise<void> {
    this.#needsReconcile = true;
    this.#ticking ??= this.#reconcile();
    return this.#ticking;
  }

  async #reconcile(): Promise<void> {
    // Let tick store the running promise before any pass can finish.
    await Promise.resolve();
    try {
      while (this.#needsReconcile && !this.#closed) {
        this.#needsReconcile = false;
        try {
          await this.#tick();
          this.#nextReconcileAt = this.services.clock().getTime() + RECONCILE_MS;
        } catch (err) {
          this.#nextReconcileAt = 0;
          this.services.log.warn(
            { err: err instanceof Error ? err.name : 'error' },
            'smart home triggers: a pass failed',
          );
        }
      }
    } finally {
      this.#ticking = null;
    }
  }

  async #tick(): Promise<void> {
    const services = this.services;
    if (this.#closed || services.schemaAccess === 'read-only') return;
    // While the release the box would go back to can't run these automations, nothing is followed or signed.
    const ready = await services.newerAutomations.directReady();
    this.#listened = ready ? await listenedHome(services.db) : { home: new Map(), protect: new Map() };
    this.#ready = ready;
    const ids = [...this.#listened.home.keys()];
    const rows = ids.length
      ? await services.db
          .select()
          .from(catalogConnections)
          .where(
            and(
              inArray(catalogConnections.id, ids),
              eq(catalogConnections.catalogId, 'homeassistant'),
              eq(catalogConnections.status, 'active'),
            ),
          )
      : [];
    const wanted = new Map(rows.map((r) => [r.id, r]));
    for (const [id, f] of this.#followers) {
      const row = wanted.get(id);
      if (!row || f.version !== callTarget(row)) {
        f.close();
        this.#followers.delete(id);
        if (row && f.version !== callTarget(row)) {
          this.#excludedByConn.delete(id);
        }
      }
    }
    if (this.#closed) return;
    for (const row of rows) {
      const watched = this.#listened.home.get(row.id) ?? new Map();
      const f = this.#followers.get(row.id);
      if (f) {
        f.updateRow(row);
        f.follow(watched);
        f.retryDueExclusions();
      } else {
        const follower = new HomeFollower(
          this,
          services,
          row,
          callTarget(row),
          watched,
          this.#excludedMapFor(row.id),
        );
        this.#followers.set(row.id, follower);
        follower.start();
        follower.retryDueExclusions();
      }
    }
  }

  /** The Home Assistant connections followed now. */
  followedConnectionIds(): string[] {
    return [...this.#followers.keys()];
  }

  /**
   * An entity's state now, for a delayed start at its time: the state and Home Assistant's time of its last change,
   * `gone` when Home Assistant removed it or doesn't have it, or null when Whombat doesn't know it now (Home Assistant
   * can't be reached, or isn't followed).
   */
  current(connectionId: string, entity: string): HomeEntityNow | 'gone' | null {
    return this.#followers.get(connectionId)?.current(entity) ?? null;
  }

  /** Trigger entities excluded on this connection for exceeding the 4 MiB live socket limit on their own. */
  excludedEntities(connectionId: string): string[] {
    return [...(this.#excludedByConn.get(connectionId)?.keys() ?? [])].sort();
  }

  /** Probes excluded trigger entities on a short-lived 4 MiB socket (daily or on named registry updates). */
  retryExclusions(connectionId: string, entityIds?: readonly string[]): boolean {
    return this.#followers.get(connectionId)?.retryExclusions(entityIds) ?? false;
  }

  /** Probes excluded trigger entities whose exclusion is at least 24 hours old. */
  retryDueExclusions(connectionId?: string): boolean {
    if (connectionId) return this.#followers.get(connectionId)?.retryDueExclusions() ?? false;
    let any = false;
    for (const f of this.#followers.values()) {
      if (f.retryDueExclusions()) any = true;
    }
    return any;
  }

  /**
   * A detection from Protect's event stream (`protect-events.ts`): signed once per sighting and event, when it is fresh
   * and a live automation listens to that event on that connection.
   */
  sighted(row: Pick<CatalogConnectionRow, 'id' | 'burrowId'>, d: Detection, cameraName: string | null): void {
    const events = this.#listened.protect.get(row.id);
    if (!events || this.#closed) return;
    if (Math.abs(this.services.clock().getTime() - d.at.getTime()) > SIGHTING_FRESH_MS) return;
    const detections = protectEventsOf(d.kind, d.detected)
      .filter((event) => events.has(event))
      .filter((event) => {
        const key = `${row.id}:${d.eventId}:${event}`;
        if (this.#sighted.has(key)) return false;
        this.#sighted.add(key);
        if (this.#sighted.size > SIGHTINGS_REMEMBERED) {
          const oldest = this.#sighted.values().next().value;
          if (oldest !== undefined) this.#sighted.delete(oldest);
        }
        return true;
      })
      .map((event) => ({ event, camera: d.device, cameraName, detection: d.eventId }));
    if (detections.length) this.sign(row, { detections });
  }

  /** Signs, one at a time per connection so the changes keep their order. Never throws; a failure is logged. */
  sign(
    row: Pick<CatalogConnectionRow, 'id' | 'burrowId'>,
    what: { changes?: HomeChange[]; detections?: Omit<ProtectDetected, 'connectionId'>[] },
  ): Promise<void> {
    const services = this.services;
    const next = (this.#chains.get(row.id) ?? Promise.resolve())
      .then(async () => {
        if (this.#closed || services.maintenance.paused || services.schemaAccess === 'read-only') return;
        const actorId = await smartHomePrincipal.ensure(services, row.burrowId);
        await services.pipeline.commit(
          noteSmartHome,
          {
            connectionId: row.id,
            changes: what.changes ?? [],
            detections: what.detections ?? [],
          },
          { burrowId: row.burrowId, actorId },
        );
      })
      .catch((err: unknown) =>
        services.log.warn(
          { connectionId: row.id, err: err instanceof Error ? err.name : 'error' },
          'smart home triggers: not signed',
        ),
      );
    this.#chains.set(row.id, next);
    void next.finally(() => {
      if (this.#chains.get(row.id) === next) this.#chains.delete(row.id);
    });
    return next;
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const stop of this.#stops) stop();
    this.#stops = [];
    await this.#ticking?.catch(() => undefined);
    for (const f of this.#followers.values()) f.close();
    this.#followers.clear();
    await Promise.all([...this.#chains.values()]);
  }
}

const watches = new WeakMap<Services, SmartHomeTriggers>();

/** The server's smart home triggers (one per services). */
export function smartHomeTriggersFor(services: Services): SmartHomeTriggers {
  let w = watches.get(services);
  if (!w) {
    w = new SmartHomeTriggers(services);
    watches.set(services, w);
  }
  return w;
}
