/**
 * Devices in House as automation triggers (docs/decisions/house-moving.md): an older Whombat automation whose
 * `home_state` trigger was rewritten when its device moved off Home Assistant listens to the device's own state now.
 * Only the capabilities a live automation's `house` trigger names are followed. Each time a source says its state
 * changed, the followed capabilities of that house are read as House reads them; a change into or out of a state a
 * trigger names is signed through
 * the commit pipeline as the burrow's smart home signer (`house.state_changed`, no text: it shows in no feed), and the
 * trigger scan starts the runs. Everything stays on the box.
 */
import {
  HOUSE_STATE_CHANGED,
  type HouseCapabilityKind,
  type HouseCapabilityMeta,
  HouseStateChanged,
  houseListenedOf,
  houseStateKey,
  readCapabilityState,
} from '@whombat/core';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { defineCommand } from '../commit/types';
import {
  automations,
  automationVersions,
  houseCapabilities,
  houseDevices,
  houseSources,
  houses,
} from '../db/schema/index';
import { forbidden } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { houseServiceFor } from './service';

/** Signs what a house's followed capabilities did: one `house.state_changed` each, only for this burrow's house. */
export const noteHouse = defineCommand({
  name: 'house.noted',
  schema: z.object({ changes: z.array(HouseStateChanged).min(1).max(50) }),
  async apply(tx, ctx, input) {
    const row = await loadPrincipalRow(tx, ctx.actor.id);
    if (!smartHomePrincipal.is(row)) throw forbidden('Only Whombat’s smart home signer notes these.');
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) return { signed: 0 };
    const known = new Set(
      (
        await tx
          .select({ id: houseCapabilities.id })
          .from(houseCapabilities)
          .where(
            and(
              eq(houseCapabilities.houseId, house.id),
              inArray(
                houseCapabilities.id,
                input.changes.map((c) => c.capabilityId),
              ),
            ),
          )
      ).map((c) => c.id),
    );
    let signed = 0;
    for (const c of input.changes) {
      if (c.houseId !== house.id || !known.has(c.capabilityId)) continue;
      await ctx.emit({ type: HOUSE_STATE_CHANGED, kind: 'System', text: null, where: null, payload: c });
      signed++;
    }
    const services = ctx.services;
    if (signed) ctx.after(async () => services.automations.nudge());
    return { signed };
  },
});

export const HOUSE_TRIGGER_COMMANDS = [noteHouse];

/** One capability a live automation follows, and where House reads it now. */
interface Followed {
  burrowId: string;
  houseId: string;
  deviceId: string;
  capabilityId: string;
  deviceName: string;
  sourceId: string;
  engine: string;
  externalId: string;
  entityId: string | null;
  kind: HouseCapabilityKind;
  meta: HouseCapabilityMeta;
  /** The states its triggers name (`houseStateKey`s): only a change into or out of one is signed. */
  states: ReadonlySet<string>;
}

/** A capability's state token now and the source's time of its last change (ms since 1970, null when it didn't say). */
export interface HouseStateNow {
  state: string;
  changedAt: number | null;
}

/** A reading that flaps signs at most this many changes per capability in `FLAP_WINDOW_MS`; the rest only update it. */
const FLAP_MAX = 20;
const FLAP_WINDOW_MS = 10 * 60_000;
const TICK_MS = 60_000;
const TOKEN_MAX = 64;

/** What live automations' `house` triggers follow, by burrow: device → capability → the states they name. */
export async function listenedHouse(
  services: Services,
): Promise<Map<string, Map<string, Map<string, Set<string>>>>> {
  const rows = await services.db
    .select({ burrowId: automations.burrowId, definition: automationVersions.definition })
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
          where t ->> 'kind' = 'house')`,
      ),
    );
  const byBurrow = new Map<string, unknown[]>();
  for (const r of rows) byBurrow.set(r.burrowId, [...(byBurrow.get(r.burrowId) ?? []), r.definition]);
  return new Map([...byBurrow].map(([burrowId, defs]) => [burrowId, houseListenedOf(defs)]));
}

/** The server's house triggers: what live automations name, read on each state change of its house. */
export class HouseTriggers {
  /** burrowId → capabilityId → where to read it. */
  #followed = new Map<string, Map<string, Followed>>();
  /** Capabilities a live trigger names that left House: their waits end. */
  #gone = new Set<string>();
  /** capabilityId → the state token last seen (signed or seeded). */
  readonly #last = new Map<string, string>();
  readonly #signedAt = new Map<string, number[]>();
  readonly #chains = new Map<string, Promise<void>>();
  #stops: (() => void)[] = [];
  #refreshing: Promise<void> | null = null;
  #closed = false;

  constructor(private readonly services: Services) {}

  start(): void {
    if (this.#stops.length || this.#closed) return;
    this.#stops.push(
      this.services.housekeeping.add('house triggers', TICK_MS, () => this.refresh(), { first: 'tick' }),
      houseServiceFor(this.services).onStateChanged((burrowId) => this.stateChanged(burrowId)),
    );
  }

  /** Follows what live automations name now: new capabilities are seeded with their state, without signing. */
  refresh(): Promise<void> {
    this.#refreshing ??= this.#refresh()
      .catch((err: unknown) =>
        this.services.log.warn(
          { err: err instanceof Error ? err.name : 'error' },
          'house triggers: a pass failed',
        ),
      )
      .finally(() => {
        this.#refreshing = null;
      });
    return this.#refreshing;
  }

  async #refresh(): Promise<void> {
    const services = this.services;
    if (this.#closed || services.schemaAccess === 'read-only') return;
    // While the release the box would go back to can't run these automations, nothing is followed or signed.
    const ready =
      (await services.newerAutomations.directReady()) && (await services.newerAutomations.houseMovingReady());
    const listened = ready
      ? await listenedHouse(services)
      : new Map<string, Map<string, Map<string, Set<string>>>>();
    const wanted = [...listened.values()].flatMap((devices) =>
      [...devices.values()].flatMap((caps) => [...caps.keys()]),
    );
    const rows = wanted.length
      ? await services.db
          .select({ cap: houseCapabilities, dev: houseDevices, src: houseSources })
          .from(houseCapabilities)
          .innerJoin(houseDevices, eq(houseDevices.id, houseCapabilities.deviceId))
          .innerJoin(houseSources, eq(houseSources.id, houseCapabilities.sourceId))
          .where(inArray(houseCapabilities.id, wanted))
      : [];
    const followed = new Map<string, Map<string, Followed>>();
    const gone = new Set(wanted);
    for (const { cap, dev, src } of rows) {
      const states = listened.get(src.burrowId)?.get(dev.id)?.get(cap.id);
      if (!states || dev.goneAt !== null) continue;
      gone.delete(cap.id);
      const f: Followed = {
        burrowId: src.burrowId,
        houseId: cap.houseId,
        deviceId: dev.id,
        capabilityId: cap.id,
        deviceName: dev.name,
        sourceId: src.id,
        engine: src.engine,
        externalId: cap.externalId,
        entityId: cap.entityId,
        kind: cap.kind,
        meta: cap.meta,
        states,
      };
      const inBurrow = followed.get(f.burrowId) ?? new Map<string, Followed>();
      inBurrow.set(cap.id, f);
      followed.set(f.burrowId, inBurrow);
    }
    if (this.#closed) return;
    this.#followed = followed;
    this.#gone = gone;
    const kept = new Set([...followed.values()].flatMap((m) => [...m.keys()]));
    for (const id of [...this.#last.keys()]) if (!kept.has(id)) this.#last.delete(id);
    for (const id of [...this.#signedAt.keys()]) if (!kept.has(id)) this.#signedAt.delete(id);
    for (const inBurrow of followed.values())
      for (const f of inBurrow.values()) {
        if (this.#last.has(f.capabilityId)) continue;
        const now = this.#read(f);
        if (now) this.#last.set(f.capabilityId, now.state);
      }
  }

  /** The state of a followed capability now (for a trigger that waits for its state to hold); see `HouseNow`. */
  current(deviceId: string, capabilityId: string): HouseStateNow | 'gone' | null {
    if (this.#gone.has(capabilityId)) return 'gone';
    for (const inBurrow of this.#followed.values()) {
      const f = inBurrow.get(capabilityId);
      if (f && f.deviceId === deviceId) return this.#read(f);
    }
    return null;
  }

  #read(f: Followed): HouseStateNow | null {
    const svc = houseServiceFor(this.services);
    const engine = svc.engineFor(f.engine);
    const health = engine?.health(f.sourceId);
    if (!engine || (health && !health.answering)) return null;
    const reading = engine.stateOf(f.sourceId, {
      externalId: f.externalId,
      entityId: f.entityId,
      kind: f.kind,
      meta: f.meta,
    });
    if (!reading) return null;
    const token = readCapabilityState(f.kind, reading.state);
    if (token === null) return null;
    const at = reading.state.lastChanged ? Date.parse(reading.state.lastChanged) : Number.NaN;
    return { state: token.slice(0, TOKEN_MAX), changedAt: Number.isFinite(at) ? at : null };
  }

  /** A source of this burrow's house said its state changed: the followed capabilities that did are signed. */
  stateChanged(burrowId: string): void {
    const inBurrow = this.#followed.get(burrowId);
    if (!inBurrow || this.#closed) return;
    const now = this.services.clock().getTime();
    const changes: HouseStateChanged[] = [];
    for (const f of inBurrow.values()) {
      const heard = this.#read(f);
      if (!heard) continue;
      const last = this.#last.get(f.capabilityId);
      if (last !== undefined && houseStateKey(last) === houseStateKey(heard.state)) continue;
      this.#last.set(f.capabilityId, heard.state);
      // First seen now (it wasn't readable when it was followed): that is where it starts, not a change.
      if (last === undefined) continue;
      // A washer's power reads all day; only going to (or leaving) the 0 a trigger waits for is news, so ordinary
      // readings never use up the limit below.
      if (!f.states.has(houseStateKey(heard.state)) && !f.states.has(houseStateKey(last))) continue;
      const recent = (this.#signedAt.get(f.capabilityId) ?? []).filter((t) => now - t < FLAP_WINDOW_MS);
      if (recent.length >= FLAP_MAX) {
        this.#signedAt.set(f.capabilityId, recent);
        continue;
      }
      this.#signedAt.set(f.capabilityId, [...recent, now]);
      changes.push({
        houseId: f.houseId,
        deviceId: f.deviceId,
        capabilityId: f.capabilityId,
        name: f.deviceName.slice(0, 120),
        from: last,
        to: heard.state,
        changedAt: heard.changedAt,
      });
    }
    if (changes.length) void this.#sign(burrowId, changes);
  }

  /** Signs, one batch at a time per burrow so the changes keep their order. Never throws; a failure is logged. */
  #sign(burrowId: string, changes: HouseStateChanged[]): Promise<void> {
    const services = this.services;
    const next = (this.#chains.get(burrowId) ?? Promise.resolve())
      .then(async () => {
        if (this.#closed || services.maintenance.paused || services.schemaAccess === 'read-only') return;
        const actorId = await smartHomePrincipal.ensure(services, burrowId);
        for (let i = 0; i < changes.length; i += 50)
          await services.pipeline.commit(
            noteHouse,
            { changes: changes.slice(i, i + 50) },
            { burrowId, actorId },
          );
      })
      .catch((err: unknown) =>
        services.log.warn(
          { burrowId, err: err instanceof Error ? err.name : 'error' },
          'house triggers: not signed',
        ),
      );
    this.#chains.set(burrowId, next);
    void next.finally(() => {
      if (this.#chains.get(burrowId) === next) this.#chains.delete(burrowId);
    });
    return next;
  }

  /** Tests: waits until what was signed so far is committed. */
  async settled(): Promise<void> {
    await this.#refreshing;
    await Promise.all([...this.#chains.values()]);
  }

  close(): void {
    this.#closed = true;
    for (const stop of this.#stops) stop();
    this.#stops = [];
  }
}

const instances = new WeakMap<Services, HouseTriggers>();

/** The server's house triggers (one per services). */
export function houseTriggersFor(services: Services): HouseTriggers {
  let t = instances.get(services);
  if (!t) {
    t = new HouseTriggers(services);
    instances.set(services, t);
  }
  return t;
}
