/**
 * What a pass makes of the findings already kept (docs/decisions/security-watch.md), pure: which are new, which grew,
 * which went, what a verdict or an Ignore still covers, what the assistant should judge next, and the update plan
 * Whombat writes for the ones that can't wait.
 */
import {
  compareSeverity,
  LOOK_FIX_STEP_MAX,
  LOOK_PLAN_STEP_MAX,
  LOOK_PLAN_STEPS_MAX,
  SECURITY_ADVISORIES_MAX,
} from '@whombat/core';
import type {
  LookPlanStepRow,
  SecurityAdvisoryRow,
  SecurityCoverRow,
  SecurityFindingRow,
  SecurityTargetRow,
} from '../db/schema/index';
import { tpServer, tServer } from '../i18n/catalog';
import { advisorySeverity, isSerious, type Match, targetId, worstFirst } from './match';
import { compareDeb } from './versions';

/** Advisories kept per finding (a kernel's can be hundreds), worst first. */
export const ADVISORIES_KEEP = 400;
/** Places kept per finding. */
export const TARGETS_KEEP = 40;

export type FindingFacts = Pick<
  SecurityFindingRow,
  'key' | 'name' | 'severity' | 'exploited' | 'fixed' | 'advisories' | 'targets'
>;

/** Bad enough to make a finding new again: a high score, or used in attacks. */
const counts = (a: SecurityAdvisoryRow) => a.exploited || ['critical', 'high'].includes(advisorySeverity(a));

/** What a verdict or an Ignore given now is about. */
export function coverOf(f: Pick<FindingFacts, 'advisories' | 'targets'>): SecurityCoverRow {
  return {
    advisories: f.advisories.map((a) => a.id),
    things: [...new Set(f.targets.map(targetId))],
  };
}

/** Whether a verdict still covers a finding: no new serious advisory, and no new place. */
export function verdictHolds(
  cover: SecurityCoverRow | null,
  f: Pick<FindingFacts, 'advisories' | 'targets'>,
): boolean {
  if (!cover) return false;
  const things = new Set(cover.things);
  return ignoreHolds(cover, f) && f.targets.every((t) => things.has(targetId(t)));
}

/** Whether an Ignore still holds: until a new serious problem, wherever it runs. */
export function ignoreHolds(cover: SecurityCoverRow | null, f: Pick<FindingFacts, 'advisories'>): boolean {
  if (!cover) return false;
  const ids = new Set(cover.advisories);
  return f.advisories.every((a) => ids.has(a.id) || !counts(a));
}

function factsOf(m: Match): FindingFacts {
  return {
    key: m.key,
    name: m.name.slice(0, 120),
    severity: m.severity,
    exploited: m.exploited,
    fixed: m.fixed?.slice(0, 120) ?? null,
    advisories: m.advisories.slice(0, ADVISORIES_KEEP),
    targets: m.targets.slice(0, TARGETS_KEEP),
  };
}

export interface PassChange {
  add: FindingFacts[];
  /** Rows whose facts changed; `reopen`: the verdict doesn't cover them any more, `unignore`: nor does the Ignore. */
  update: { id: string; facts: FindingFacts; reopen: boolean; unignore: boolean }[];
  gone: string[];
}

/**
 * One pass against the rows kept. A place that couldn't be read this time (`unread`) keeps what was known of it: not
 * answering doesn't fix anything. One that was removed is in neither set, so its findings go.
 */
export function passChange(
  live: readonly SecurityFindingRow[],
  matches: readonly Match[],
  unread: ReadonlySet<string>,
): PassChange {
  const byKey = new Map(matches.map((m) => [m.key, factsOf(m)]));
  const out: PassChange = { add: [], update: [], gone: [] };
  for (const row of live) {
    const now = byKey.get(row.key);
    byKey.delete(row.key);
    // A place read only in part (a helper without the package list) can be in both: what was read now counts.
    const here = new Set(now?.targets.map(targetId));
    const kept = row.targets.filter((t) => {
      const id = targetId(t);
      if (here.has(id)) return false;
      if (unread.has(t.thing) || unread.has(id)) return true;
      if (t.container) return unread.has(id + (t.packages?.length ? '|libraries' : '|tag'));
      if (t.device) return unread.has(t.thing + '|firmware');
      if (t.how === 'service') return unread.has(id + '|version');
      if (t.how === 'package' && unread.has(id + '|host')) return true;
      return (
        t.how === 'package' &&
        /^(debian|ubuntu|alpine|rhel):/.test(row.key) &&
        (unread.has(id + '|packages') || (!!t.kernel && unread.has(id + '|kernel')))
      );
    });
    if (!now && !kept.length) {
      out.gone.push(row.id);
      continue;
    }
    const facts: FindingFacts = now ?? { ...row, targets: kept };
    if (now && kept.length) {
      facts.targets = [...now.targets, ...kept].slice(0, TARGETS_KEEP);
      const ids = new Set(now.advisories.map((a) => a.id));
      facts.advisories = [...now.advisories, ...row.advisories.filter((a) => !ids.has(a.id))]
        .sort(worstFirst)
        .slice(0, ADVISORIES_KEEP);
      facts.exploited ||= row.exploited;
      if (compareSeverity(row.severity, facts.severity) < 0) facts.severity = row.severity;
      if (row.fixed !== facts.fixed) facts.fixed = null;
    }
    // The same id can acquire a score or appear on the list of attacks later.
    // Compare each id with the previous pass, even when another id was already just as serious.
    const previous = new Map(row.advisories.map((a) => [a.id, a]));
    const escalated = facts.advisories.some((a) => {
      const before = previous.get(a.id);
      return before && ((a.exploited && !before.exploited) || (counts(a) && !counts(before)));
    });
    const cover = row.state === 'checking' ? coverOf(row) : row.judged;
    const evidence =
      row.verdict === 'unsure' &&
      (facts.advisories
        .slice(0, SECURITY_ADVISORIES_MAX)
        .some((a) => a.detail && !previous.get(a.id)?.detail && counts(a)) ||
        facts.targets.some(
          (t) =>
            t.kernel &&
            t.kernel !== 'unknown' &&
            !row.targets.some((old) => targetId(old) === targetId(t) && old.kernel === t.kernel),
        ));
    const reopen =
      row.state !== 'open' && isSerious(facts) && (evidence || escalated || !verdictHolds(cover, facts));
    const unignore = row.ignoredAt !== null && (escalated || !ignoreHolds(row.ignored, facts));
    if (reopen || unignore || !same(row, facts)) out.update.push({ id: row.id, facts, reopen, unignore });
  }
  out.add.push(...byKey.values());
  return out;
}

function same(a: FindingFacts, b: FindingFacts): boolean {
  const pick = (f: FindingFacts) =>
    JSON.stringify([
      f.name,
      f.severity,
      f.exploited,
      f.fixed,
      f.advisories.map((x) => [x.id, x.score, x.exploited, x.rating, x.network, x.detail]),
      f.targets.map((t) => [
        t.thing,
        t.name,
        t.how,
        t.installed ?? null,
        t.fixed ?? null,
        t.packages ?? null,
        t.container ?? null,
        t.device,
        t.kernel,
        t.pro,
        t.canUpdate ?? false,
        t.via,
        t.waits,
      ]),
    ]);
  return pick(a) === pick(b);
}

/** What the assistant judges next, worst first: serious, not ignored, without a verdict that covers it. */
export function toJudge(live: readonly SecurityFindingRow[], max: number): SecurityFindingRow[] {
  return live
    .filter((f) => f.state === 'open' && !f.ignoredAt && isSerious(f))
    .sort(
      (a, b) =>
        Number(b.exploited) - Number(a.exploited) ||
        compareSeverity(a.severity, b.severity) ||
        a.foundAt.getTime() - b.foundAt.getTime(),
    )
    .slice(0, max);
}

/* The plan --------------------------------------------------------------------------------------------------------------- */

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

function listed(names: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}

/**
 * The updates as steps of one plan, in Whombat's words: servers that need the same packages share a step, each
 * container has its own. A place Whombat can't update has none; the message says what the person does there.
 */
export function planSteps(
  findings: readonly Pick<FindingFacts, 'name' | 'targets'>[],
  locale: string,
): LookPlanStepRow[] {
  const servers = new Map<string, { name: string; software: Map<string, SecurityTargetRow> }>();
  const containers = new Map<string, LookPlanStepRow>();
  for (const f of findings)
    for (const t of f.targets) {
      if (!t.canUpdate) continue;
      if (t.how === 'container' && t.container) {
        const server = t.thing.replace(/^server:/, '');
        const id = targetId(t);
        if (containers.has(id) && t.packages?.length) continue;
        containers.set(id, {
          text: clip(
            tServer(locale, 'security.step.container', {
              what: t.packages?.length ? t.name : `${f.name} (${t.name})`,
            }),
            LOOK_PLAN_STEP_MAX,
          ),
          step: clip(
            t.via === 'unraid'
              ? `Update ${t.container} on ${server} with container_update (action update), and wait until it ends. Check security_check after the next scan for library fixes. Never install packages on the host for an image or assume it is fixed.`
              : `Update ${t.container} on ${server} with app_update to ${!t.packages?.length && t.fixed ? `${t.fixed} or newer` : 'the newest image'}. Verify with app_updates. Check security_check after the next scan for library fixes. Never install packages on the host for an image or assume it is fixed.`,
            LOOK_FIX_STEP_MAX,
          ),
        });
        continue;
      }
      const at = servers.get(t.thing) ?? { name: t.name, software: new Map() };
      at.software.set(f.name, t);
      servers.set(t.thing, at);
    }
  const groups = new Map<string, { software: string[]; servers: { id: string; name: string }[] }>();
  for (const [thing, s] of servers) {
    const software = [...s.software.keys()].sort();
    const key = software.join('\n');
    const g = groups.get(key) ?? { software, servers: [] };
    g.servers.push({ id: thing.replace(/^server:/, ''), name: s.name });
    groups.set(key, g);
  }
  const packages = [...groups.values()].map((g) => {
    const what =
      g.software.length > 3
        ? tpServer(locale, 'security.step.many', g.software.length, { count: g.software.length })
        : listed(g.software, locale);
    return {
      text: clip(
        tServer(locale, 'security.step.packages', {
          what,
          where: listed(
            g.servers.map((s) => s.name),
            locale,
          ),
        }),
        LOOK_PLAN_STEP_MAX,
      ),
      step: clip(
        `On ${g.servers.map((s) => s.id).join(', ')}: read security_check for the packages of ${clip(g.software.join(', '), 90)}. With server_update first check, then install only those packages. Then read server_updates and security_check again; say so if the fix isn’t offered yet.`,
        LOOK_FIX_STEP_MAX,
      ),
    };
  });
  return [...packages, ...containers.values()].slice(0, LOOK_PLAN_STEPS_MAX);
}

/**
 * What goes along with an urgent plan: other findings that affect the person on the same servers, only where the plan
 * is already. One Go ahead for a server, instead of a second one for the hole next to it.
 */
export function goesAlong<T extends Pick<FindingFacts, 'targets'>>(
  urgent: readonly T[],
  affects: readonly T[],
): T[] {
  const servers = new Set(
    urgent.flatMap((f) => f.targets.filter((t) => t.canUpdate && t.how === 'package').map((t) => t.thing)),
  );
  return affects.flatMap((f) => {
    const targets = f.targets.filter((t) => t.canUpdate && t.how === 'package' && servers.has(t.thing));
    return targets.length ? [{ ...f, targets }] : [];
  });
}

/** Whom a plan is about, for “Here’s what I’ll do on …”: the one place, or “your servers”. */
export function planPlace(findings: readonly Pick<FindingFacts, 'targets'>[], locale: string): string {
  const names = new Set(findings.flatMap((f) => f.targets.filter((t) => t.canUpdate).map((t) => t.name)));
  const [one] = names;
  return names.size === 1 && one ? one.slice(0, 120) : tServer(locale, 'security.places.several');
}

/** The later of two fixed versions, for a finding that runs in several places. */
export function laterFix(a: string | undefined, b: string | undefined): string | undefined {
  if (!a || !b) return a ?? b;
  return compareDeb(a, b) >= 0 ? a : b;
}
