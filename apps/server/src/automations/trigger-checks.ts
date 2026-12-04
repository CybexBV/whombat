/**
 * What the server checks and follows about a definition's triggers: each names a connection of its kind on this
 * Whombat, when a trigger outsiders start (mail, a help desk) began listening, and the readers to wake when what live
 * automations listen to changes.
 */
import { type AutomationDefinition, type AutomationTrigger, isHelpdeskProduct } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { catalogConnections, houseCapabilities, houses } from '../db/schema/index';
import { findMyBackgroundFor } from '../hosts/findmy-background';
import { findMyConnectionRow } from '../hosts/findmy-connection';
import { mailConnectionRow } from '../mail-triggers/index';
import type { Services } from '../services';
import { trackerConnectionRow } from '../trackers/connection';

async function houseCapabilityIn(tx: Tx, burrowId: string, deviceId: string, capabilityId: string) {
  const [row] = await tx
    .select({ id: houseCapabilities.id })
    .from(houseCapabilities)
    .innerJoin(houses, eq(houses.id, houseCapabilities.houseId))
    .where(
      and(
        eq(houses.burrowId, burrowId),
        eq(houseCapabilities.deviceId, deviceId),
        eq(houseCapabilities.id, capabilityId),
      ),
    );
  return !!row;
}

async function catalogIdOf(tx: Tx, burrowId: string, connectionId: string): Promise<string | null> {
  const [row] = await tx
    .select({ catalogId: catalogConnections.catalogId })
    .from(catalogConnections)
    .where(and(eq(catalogConnections.id, connectionId), eq(catalogConnections.burrowId, burrowId)));
  return row?.catalogId ?? null;
}

/** Each trigger's connection is one of this Whombat's, of the trigger's kind (empty when they all are). */
export async function triggerConnectionProblems(
  tx: Tx,
  burrowId: string,
  def: Pick<AutomationDefinition, 'triggers'>,
): Promise<string[]> {
  const problems: string[] = [];
  for (const t of def.triggers) {
    if (t.kind === 'tracker' && !(await trackerConnectionRow(tx, burrowId, t.connectionId)))
      problems.push(`There is no tracker connection ${t.connectionId} on this Whombat.`);
    if (t.kind === 'mail' && !(await mailConnectionRow(tx, burrowId, t.connectionId)))
      problems.push(`There is no connected mailbox ${t.connectionId} on this Whombat.`);
    if (t.kind === 'findmy' && !(await findMyConnectionRow(tx, burrowId, t.connectionId)))
      problems.push(`There is no Find My connection ${t.connectionId} on this Whombat.`);
    if (t.kind === 'home_state' || t.kind === 'protect') {
      const [catalogId, name] =
        t.kind === 'home_state' ? ['homeassistant', 'Home Assistant'] : ['unifi_protect', 'UniFi Protect'];
      if ((await catalogIdOf(tx, burrowId, t.connectionId)) !== catalogId)
        problems.push(`There is no ${name} connection ${t.connectionId} on this Whombat.`);
    }
    if (
      t.kind === 'house' &&
      !(await houseCapabilityIn(tx, burrowId, t.trigger.deviceId, t.trigger.capabilityId))
    )
      problems.push(
        `There is no device ${t.trigger.deviceId} with ${t.trigger.capabilityId} in House on this Whombat.`,
      );
    // Only Freshservice tickets have a type.
    if (t.kind === 'helpdesk') {
      const catalogId = await catalogIdOf(tx, burrowId, t.connectionId);
      if (!catalogId || !isHelpdeskProduct(catalogId))
        problems.push(`There is no Freshdesk or Freshservice connection ${t.connectionId} on this Whombat.`);
      else if (t.ticketType && catalogId !== 'freshservice')
        problems.push(
          'Only Freshservice tickets have a type (incident or service request): leave ticketType out.',
        );
    }
  }
  return problems;
}

const connectionsOf = (triggers: readonly AutomationTrigger[], kind: 'mail' | 'helpdesk') =>
  triggers.flatMap((t) => (t.kind === kind ? [t.connectionId] : []));

/**
 * When a published version's mail or help desk trigger began listening: kept while it stays on with the same
 * connections (an edit to its steps or words), so what arrived meanwhile still counts; now when it is switched on, added
 * or moved to another connection; null when nothing of the kind listens.
 */
export function listeningSince(
  kind: 'mail' | 'helpdesk',
  prev: readonly AutomationTrigger[],
  next: readonly AutomationTrigger[],
  enable: boolean,
  current: { status: string; since: Date | null } | undefined,
  now: Date,
): Date | null {
  const before = new Set(connectionsOf(prev, kind));
  const after = connectionsOf(next, kind);
  if (!enable || !after.length) return null;
  const same = current?.status === 'published' && current.since !== null && after.every((c) => before.has(c));
  return same ? (current?.since ?? now) : now;
}

/**
 * Wakes the readers of what `triggers` listen to (mail, help desks, Find My, Home Assistant and Protect), or all of them:
 * they read it from now on, or no longer do. Home Assistant's and the help desks' are loaded when needed: they reach
 * the connection modules, which reach the automations' commands.
 */
export function followTriggers(services: Services, triggers: readonly AutomationTrigger[] | 'all'): void {
  const has = (...kinds: AutomationTrigger['kind'][]) =>
    triggers === 'all' || triggers.some((t) => kinds.includes(t.kind));
  if (has('mail')) services.mailTriggers.nudge();
  if (has('helpdesk'))
    void import('../helpdesk-triggers/service')
      .then((m) => m.helpdeskTriggersFor(services).nudge())
      .catch(() => {});
  if (has('findmy')) findMyBackgroundFor(services).nudge();
  if (has('home_state', 'protect'))
    void import('./home-triggers').then((m) => m.smartHomeTriggersFor(services).tick()).catch(() => {});
  if (has('house'))
    void import('../house/house-triggers')
      .then((m) => m.houseTriggersFor(services).refresh())
      .catch(() => {});
}
