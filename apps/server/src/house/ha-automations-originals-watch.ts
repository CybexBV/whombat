/**
 * Home Assistant's own copies of brought-over automations, followed live. The bridge follows their `automation.*`
 * entities (`HomeAssistantBridgeEngine.followOriginals`) and hands over each one it sees on or off; this keeps the
 * brought-over record in step, as a fresh read would, and acts when Home Assistant turns one back on while Whombat's
 * copy runs: by itself (a restart, another automation) Whombat switches it off there again with the same call as
 * “Switch off in Home Assistant”; a person's turn-on, one that keeps coming back or one Home Assistant won't switch off
 * leaves both running, and the owner hears so (docs/decisions/house-ha-automations.md, “Home Assistant turns one back
 * on”).
 */
import { and, eq } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import type { CommandDef } from '../commit/types';
import { automations, houseHaAutomationImports, houseSources } from '../db/schema/index';
import type { Services } from '../services';
import { houseHaOriginalBackOn, houseHaOriginalSeen } from './commands-ha-originals';
import { type HaOriginalSeen, originalStep, SWITCH_BACK_GUARD_MS } from './ha-automations-originals';
import { switchOffOriginalInHa } from './ha-automations-reads';

type ImportRow = typeof houseHaAutomationImports.$inferSelect;
type Source = { houseId: string; burrowId: string };

export class HaOriginalsWatch {
  /** whombatId → when Whombat last switched its original off again by itself: the guard against a loop. */
  readonly #switchedBackAt = new Map<string, number>();
  #queue: Promise<void> = Promise.resolve();

  constructor(private readonly services: Services) {}

  /** Takes what the bridge saw, one at a time in the order it came. */
  seen(sourceId: string, seen: readonly HaOriginalSeen[]): void {
    if (seen.length === 0) return;
    this.#queue = this.#queue
      .then(() => this.#handle(sourceId, seen))
      .catch((err: unknown) => {
        this.services.log.warn(
          { sourceId, err: err instanceof Error ? err.message : String(err) },
          'house could not follow a Home Assistant original',
        );
      });
  }

  /** Settles once everything seen so far is handled. */
  idle(): Promise<void> {
    return this.#queue;
  }

  async #handle(sourceId: string, seen: readonly HaOriginalSeen[]): Promise<void> {
    const [src] = await this.services.db
      .select({ houseId: houseSources.houseId, burrowId: houseSources.burrowId, engine: houseSources.engine })
      .from(houseSources)
      .where(eq(houseSources.id, sourceId));
    if (src?.engine !== 'homeassistant') return;
    for (const one of seen) {
      // Read again for each: the one before may have changed it.
      const rows = await this.services.db
        .select()
        .from(houseHaAutomationImports)
        .where(
          and(
            eq(houseHaAutomationImports.houseId, src.houseId),
            eq(houseHaAutomationImports.sourceId, sourceId),
            eq(houseHaAutomationImports.itemKind, 'automation'),
          ),
        );
      const row = rows.find((r) => r.haEntityId.toLowerCase() === one.entityId.toLowerCase());
      if (row) await this.#one(src, row, one);
    }
  }

  async #one(src: Source, row: ImportRow, seen: HaOriginalSeen): Promise<void> {
    const now = this.services.clock().getTime();
    const step = originalStep(row, seen, now, this.#switchedBackAt.get(row.id) ?? null);
    if (step.kind === 'none') return;
    // What Whombat does or finds is said by the brought-over automation itself; one that isn't Whombat's yet (never
    // turned on) has nothing to say, and only its record follows.
    const automationId =
      step.kind === 'record' ? null : await this.#automationPrincipal(src.burrowId, row.id);
    if (step.kind === 'record' || !automationId) {
      const actorId = await smartHomePrincipal.ensure(this.services, src.burrowId);
      await this.#commit(houseHaOriginalSeen, { whombatId: row.id, on: seen.on }, src.burrowId, actorId);
      return;
    }
    if (step.kind === 'runs_twice') {
      await this.#commit(
        houseHaOriginalBackOn,
        { whombatId: row.id, outcome: 'runs_twice', why: step.why },
        src.burrowId,
        automationId,
      );
      return;
    }
    const outcome = await switchOffOriginalInHa(this.services, src.burrowId, src.houseId, row);
    if (outcome === 'switched_off') {
      this.#remember(row.id, this.services.clock().getTime());
      await this.#commit(
        houseHaOriginalBackOn,
        { whombatId: row.id, outcome: 'switched_back', why: step.why },
        src.burrowId,
        automationId,
      );
      return;
    }
    await this.#commit(
      houseHaOriginalBackOn,
      {
        whombatId: row.id,
        outcome: 'runs_twice',
        why: outcome === 'ha_unreachable' ? 'unreachable' : 'refused',
      },
      src.burrowId,
      automationId,
    );
  }

  #remember(whombatId: string, at: number): void {
    for (const [id, when] of this.#switchedBackAt)
      if (at - when >= SWITCH_BACK_GUARD_MS) this.#switchedBackAt.delete(id);
    this.#switchedBackAt.set(whombatId, at);
  }

  async #automationPrincipal(burrowId: string, whombatId: string): Promise<string | null> {
    const [auto] = await this.services.db
      .select({ principalId: automations.principalId })
      .from(automations)
      .where(and(eq(automations.id, whombatId), eq(automations.burrowId, burrowId)));
    return auto?.principalId ?? null;
  }

  async #commit(command: CommandDef, input: unknown, burrowId: string, actorId: string): Promise<void> {
    const res = await this.services.pipeline.commit(command, input, { burrowId, actorId });
    if (res.status !== 'ok') {
      this.services.log.warn({ command: command.name, status: res.status }, 'house original not recorded');
    }
  }
}

const watches = new WeakMap<Services, HaOriginalsWatch>();

/** The one follower of Home Assistant's originals for `services`. */
export function haOriginalsWatchFor(services: Services): HaOriginalsWatch {
  let watch = watches.get(services);
  if (!watch) {
    watch = new HaOriginalsWatch(services);
    watches.set(services, watch);
  }
  return watch;
}
