/**
 * A check's turn (trigger `security`; docs/decisions/security-watch.md): what it judges (`DispatchContext.security`):
 * each finding with its advisories as strangers' words, where it runs, and what Whombat knows about those places —
 * their system, what of them the internet reaches, whether Whombat can install the fix. It gets no other tool than
 * `security_report`, so nothing an advisory says can make it do anything.
 */
import {
  type ExposureOpening,
  SECURITY_ADVISORIES_MAX,
  type SecurityAdvisoryFacts,
  type SecurityCheckItem,
  type SecurityDispatchContext,
} from '@whombat/core';
import type { SecurityFindingRow, SecurityTargetRow } from '../db/schema/index';
import { exposureView } from '../exposure/view';
import type { DispatchRow } from '../runtime/context';
import type { Services } from '../services';
import { within } from '../things/part-of';
import { machineHref } from '../things/runs-on';
import { findingsOfTurn } from './commands';
import type { InventoryRead } from './inventory';
import { worstFirst } from './match';
import { advisoryFacts, line } from './records';
import type { FeedStore } from './store';
import { securityFor } from './watch';

/** Places told per finding. */
const TARGETS_MAX = 10;

/** What the internet reaches of a thing, as its settings say; null when that couldn't be read. */
type Openings = readonly Pick<ExposureOpening, 'title' | 'leadsTo' | 'protection'>[] | null;

function advisoriesOf(row: SecurityFindingRow, store: FeedStore): SecurityAdvisoryFacts[] {
  return [...row.advisories]
    .sort(worstFirst)
    .slice(0, SECURITY_ADVISORIES_MAX)
    .map((a) => {
      const known = store.known.get(a.id);
      if (known) return advisoryFacts(known, a.exploited);
      const facts = store.scoreOf(a.id);
      return {
        id: a.id,
        title: line(facts?.title ?? '', 200),
        text: line(facts?.text ?? '', 480),
        ...(facts?.vector ? { vector: facts.vector } : {}),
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
    if (t.kernel) {
      if (server.kernel) facts.push(line('Running kernel ' + server.kernel, 200));
      facts.push(
        t.kernel === 'restart'
          ? 'A fixed kernel is installed. Plan a restart into it with the owner.'
          : t.kernel === 'running'
            ? 'The affected kernel is running. Plan the update and restart with the owner.'
            : 'The installed kernel may differ from the running one.',
      );
    }
    if (t.container) {
      const guest = server.containers.find((c) => c.id === t.container);
      facts.push(guest?.running ? 'Container running' : 'Container not confirmed running');
      if (t.packages?.length)
        facts.push(
          line(
            `Package in ${guest?.contents?.release ?? 'the image'}: ${t.packages.join(', ')}. Update the image and recheck. The fix is a package version, never a tag.`,
            200,
          ),
        );
    }
  }
  if (t.pro) facts.push('The vendor lists this fix under Ubuntu Pro. Check entitlement first.');
  if (t.device) facts.push('Last firmware read for this exact device model. The controller is separate.');
  if (t.how === 'package' && t.packages?.length)
    facts.push(line(`Installed as ${t.packages.join(', ')}`, 200));
  const open =
    openings?.filter((o) => {
      if (t.device || !o.leadsTo || o.leadsTo.thing !== t.thing) return false;
      return !server || o.leadsTo.href === machineHref(server.id, t.container ?? null);
    }) ?? [];
  if (openings === null) facts.push('Whombat couldn’t read what the internet reaches');
  else if (!open.length)
    facts.push('No direct internet route seen in known settings. Reachability is unconfirmed.');
  else
    for (const o of open.slice(0, 2))
      facts.push(
        line(
          `Internet route to this ${t.container ? 'container' : server ? 'server' : 'service'}: ${o.title} (${o.protection.words})`,
          200,
        ),
      );
  facts.push(
    t.waits
      ? 'Its maker has no newer image yet: there is nothing to update to, for Whombat or the person'
      : t.canUpdate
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
