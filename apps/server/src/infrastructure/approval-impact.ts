import type { InfrastructureGraph } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { changeWindowView } from '../care/window';
import { holdsBurrowLock } from '../commit/lock-scope';
import { loadBurrowRow } from '../commit/pipeline';
import { automationRunSteps, automationRuns } from '../db/schema/index';
import { isThePerson } from '../domain/the-person';
import { burrowLocale } from '../i18n/locale';
import type { Services } from '../services';
import { within } from '../things/part-of';
import { ACTIVITY_MS } from './activity';
import { infrastructureGraph } from './graph';
import { INVENTORY_MS } from './graph-model';
import { type ImpactTarget, impactWords, stepImpactTarget } from './impact';

export { impactTarget } from './impact';

// One ask can reach several devices as two frames, an Inbox refresh and a read of the thread.
// Share their short-lived reading, even if the first card had to show the unavailable message.
const recent = new WeakMap<
  Services,
  { burrowId: string; until: number; read: Promise<InfrastructureGraph> }
>();
// Wait for the bounded probes to return their partial readings, even on a slow fleet.
const CARD_WAIT_MS = INVENTORY_MS + ACTIVITY_MS + 250;

function readGraph(services: Services, burrowId: string) {
  let slot = recent.get(services);
  if (!slot || slot.burrowId !== burrowId || slot.until <= Date.now()) {
    slot = { burrowId, until: Date.now() + 10_000, read: infrastructureGraph(services, burrowId) };
    recent.set(services, slot);
  }
  return within(slot.read, CARD_WAIT_MS, null);
}

/** A direct step's question is a custom approval. Only its waiting step knows the pinned target. */
async function directTargets(
  services: Services,
  burrowId: string,
  ids: string[],
  targets: Map<string, ImpactTarget>,
) {
  const rows = await services.db
    .select({
      id: automationRunSteps.approvalId,
      definition: automationRuns.definition,
      idx: automationRunSteps.idx,
    })
    .from(automationRunSteps)
    .innerJoin(automationRuns, eq(automationRuns.id, automationRunSteps.runId))
    .where(
      and(
        eq(automationRuns.burrowId, burrowId),
        inArray(automationRunSteps.approvalId, ids),
        eq(automationRunSteps.kind, 'run_action'),
        eq(automationRunSteps.state, 'waiting'),
      ),
    );
  for (const { id, definition, idx } of rows) {
    const step = definition.steps[idx];
    if (!id || step?.kind !== 'run_action') continue;
    const target = stepImpactTarget(step);
    if (target) targets.set(id, target);
  }
}

/** Resolve one page together. Only the owner's copy gets the extra lines, never the saved action or its audit. */
export async function approvalImpacts(
  services: Services,
  burrowId: string,
  viewerId: string,
  targets: Map<string, ImpactTarget>,
  automationIds: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if ((!targets.size && !automationIds.length) || holdsBurrowLock()) return out;
  if (!(await isThePerson(services.db, burrowId, viewerId))) return out;
  if (automationIds.length) await directTargets(services, burrowId, automationIds, targets);
  if (!targets.size) return out;
  const [burrow, locale, graph] = await Promise.all([
    loadBurrowRow(services.db, burrowId),
    burrowLocale(services, burrowId),
    readGraph(services, burrowId),
  ]);
  if (!burrow) return out;
  const settings = changeWindowView(burrow);
  const now = services.clock();
  const byTarget = new Map<string, string[]>();
  for (const [id, target] of targets) {
    const key = JSON.stringify(target);
    const lines = byTarget.get(key) ?? impactWords(graph, target, settings, now, locale);
    byTarget.set(key, lines);
    out.set(id, lines);
  }
  return out;
}
