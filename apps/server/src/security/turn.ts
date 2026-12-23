/**
 * A check's turn (trigger `security`; docs/decisions/security-watch.md): what it judges (`DispatchContext.security`):
 * each finding with its advisories as strangers' words, where it runs, and what Whombat knows about those places —
 * their system, what of them the internet reaches, whether Whombat can install the fix. It gets no other tool than
 * `security_report`, so nothing an advisory says can make it do anything.
 */
import {
  compareSeverity,
  type ExposureOpening,
  SECURITY_ADVISORIES_MAX,
  type SecurityAdvisoryFacts,
  type SecurityCheckItem,
  type SecurityDispatchContext,
  severityOfScore,
} from '@whombat/core';
import type { SecurityFindingRow, SecurityTargetRow } from '../db/schema/index';
import { exposureView } from '../exposure/view';
import type { DispatchRow } from '../runtime/context';
import type { Services } from '../services';
import { within } from '../things/part-of';
import { findingsOfTurn } from './commands';
import type { InventoryRead } from './inventory';
import { advisoryFacts, line } from './records';
import type { FeedStore } from './store';
import { securityFor } from './watch';

/** Places told per finding. */
const TARGETS_MAX = 10;

/** What the internet reaches of a thing, as its settings say; null when that couldn't be read. */
type Openings = readonly Pick<ExposureOpening, 'title' | 'leadsTo' | 'protection'>[] | null;

function advisoriesOf(row: SecurityFindingRow, store: FeedStore): SecurityAdvisoryFacts[] {
  return [...row.advisories]
    .sort(
      (a, b) =>
        Number(b.exploited) - Number(a.exploited) ||
        compareSeverity(severityOfScore(a.score), severityOfScore(b.score)),
    )
    .slice(0, SECURITY_ADVISORIES_MAX)
    .map((a) => {
      const known = store.known.get(a.id);
      if (known) return advisoryFacts(known, a.exploited);
      return {
        id: a.id,
        title: line(store.scoreOf(a.id)?.title ?? '', 200),
        text: '',
        score: a.score,
        exploited: a.exploited,
      };
    });
}

/** What Whombat knows about a place, in short English lines. */
export function placeFacts(t: SecurityTargetRow, inventory: InventoryRead, openings: Openings): string[] {
  const facts: string[] = [];
  const server = inventory.servers.find((s) => t.thing === `server:${s.id}`);
  if (server) {
    facts.push(
      line(`Runs ${[server.osName, server.osVersion].filter(Boolean).join(' ') || server.platform}`, 200),
    );
    if (server.containers.length) facts.push(`${server.containers.length} Docker containers run on it`);
  }
  if (t.how === 'package' && t.packages?.length)
    facts.push(line(`Installed as ${t.packages.join(', ')}`, 200));
  const open = openings?.filter((o) => o.leadsTo?.thing === t.thing) ?? [];
  if (openings === null) facts.push('Whombat couldn’t read what the internet reaches');
  else if (!open.length) facts.push('Nothing Whombat can see opens it to the internet');
  else
    for (const o of open.slice(0, 3))
      facts.push(line(`Open to the internet: ${o.title} (${o.protection.words})`, 200));
  facts.push(
    t.canUpdate
      ? 'Whombat can install the update there'
      : 'Whombat can’t update it: the person does that there',
  );
  if (t.fixed) facts.push(line(`Fixed there in ${t.fixed}`, 200));
  return facts.slice(0, 8);
}

/** `DispatchContext.security` of a check's turn, or null for any other. */
export async function securityContextOf(
  services: Services,
  dispatch: Pick<DispatchRow, 'id' | 'trigger' | 'burrowId'>,
  timeZone: string,
): Promise<SecurityDispatchContext | null> {
  if (dispatch.trigger !== 'security') return null;
  const rows = await findingsOfTurn(services.db, dispatch.burrowId, dispatch.id);
  if (!rows.length) return null;
  const watcher = securityFor(services);
  const [inventory, openings] = await Promise.all([
    watcher.store.load().then(() => watcher.inventory(dispatch.burrowId)),
    within(
      exposureView(services, { burrowId: dispatch.burrowId }, timeZone).then(
        (v): Openings => v.openings,
        (): Openings => null,
      ),
      10_000,
      null as Openings,
    ),
  ]);
  const items: SecurityCheckItem[] = rows.map((row) => ({
    ref: row.ref ?? 's1',
    software: row.name,
    severity: row.severity,
    exploited: row.exploited,
    ...(row.fixed ? { fixed: row.fixed } : {}),
    advisories: advisoriesOf(row, watcher.store),
    moreAdvisories: Math.max(0, row.advisories.length - SECURITY_ADVISORIES_MAX),
    targets: row.targets.slice(0, TARGETS_MAX).map((t) => ({
      name: t.name,
      ...(t.installed ? { installed: t.installed.slice(0, 120) } : {}),
      facts: placeFacts(t, inventory, openings),
    })),
    moreTargets: Math.max(0, row.targets.length - TARGETS_MAX),
  }));
  return { items };
}
