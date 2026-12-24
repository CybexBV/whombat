/**
 * The Security page (`things.security`, docs/decisions/security-watch.md): the findings of the last pass in the
 * person's language, what the assistant said about each, and the places Whombat compared or can't, so the page never
 * looks complete when it isn't. Nothing is read live.
 */
import {
  compareSeverity,
  type SecurityFinding,
  type SecurityGroup,
  type SecurityPlace,
  type SecurityView,
} from '@whombat/core';
import type { SecurityFindingRow, SecurityPlaceRow } from '../db/schema/index';
import { type ServerMessageKey, tpServer, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { runningSecurityPlans } from '../looks/reads';
import type { Services } from '../services';
import { advisoryUrl, fixWords } from './advice';
import { hrefOf } from './inventory';
import { isSerious } from './match';
import { liveFindings } from './reads';
import { lastPass } from './watch';

/** A list that fails this long is said on the page. */
const PROBLEM_AFTER_MS = 6 * 60 * 60_000;
const GROUPS: readonly SecurityGroup[] = ['now', 'later', 'fine', 'ignored'];

/** Where a finding is on the page. */
export function groupOf(
  f: Pick<SecurityFindingRow, 'state' | 'verdict' | 'urgent' | 'ignoredAt' | 'severity' | 'exploited'>,
): SecurityGroup {
  if (f.ignoredAt) return 'ignored';
  if (f.state === 'judged') return f.urgent ? 'now' : f.verdict === 'not_affected' ? 'fine' : 'later';
  // Not judged yet: the worst first, rather than quietly among what can wait.
  return f.exploited || f.severity === 'critical' ? 'now' : 'later';
}

const isUpdates = (f: Pick<SecurityFindingRow, 'key'>) => f.key.startsWith('updates:');

/** Everything a finding's advisories come to, without the stand-in for “waiting updates”. */
const real = (f: Pick<SecurityFindingRow, 'advisories'>) => f.advisories.filter((a) => a.id !== 'updates');

export function findingTitle(f: Pick<SecurityFindingRow, 'key' | 'name'>, locale: string): string {
  return (isUpdates(f) ? tServer(locale, 'security.title.updates', { server: f.name }) : f.name).slice(
    0,
    120,
  );
}

/** What a finding means, in the assistant's words or Whombat's own. */
export function findingWords(f: SecurityFindingRow, locale: string): string {
  if (f.why) return f.why.slice(0, 400);
  if (isUpdates(f)) {
    const count = f.targets[0]?.packages?.length ?? 1;
    return tpServer(locale, 'security.words.updates', count, { count });
  }
  const count = Math.max(1, real(f).length);
  const match = tpServer(locale, 'security.words.match', count, { count, name: f.name });
  const more =
    f.state === 'judged' && f.verdict === 'unsure'
      ? tServer(locale, 'security.words.unsure')
      : isSerious(f)
        ? ''
        : tServer(locale, 'security.words.later');
  return `${match} ${more}`.trim().slice(0, 400);
}

export function toFinding(
  f: SecurityFindingRow,
  locale: string,
  /** The plans that are being carried out now. */
  doing: ReadonlySet<string> = new Set(),
): SecurityFinding {
  const update =
    f.researchId && doing.has(f.researchId)
      ? ('doing' as const)
      : f.targets.some((t) => t.canUpdate)
        ? ('ready' as const)
        : null;
  const ids = real(f).map((a) => a.id);
  const fix = fixWords(f, locale);
  return {
    id: f.id,
    title: findingTitle(f, locale),
    words: findingWords(f, locale),
    ...(fix ? { fix } : {}),
    severity: f.severity,
    severityWords: tServer(locale, `security.severity.${f.severity}` as ServerMessageKey),
    exploited: f.exploited,
    group: groupOf(f),
    checking: f.state === 'checking',
    targets: f.targets.slice(0, 40).map((t) => {
      const href = hrefOf(t.thing);
      return {
        thing: t.thing,
        name: t.name.slice(0, 160),
        ...(href ? { href } : {}),
        ...(t.installed ? { installed: t.installed.slice(0, 120) } : {}),
      };
    }),
    advisories: ids.slice(0, 12).map((id) => ({ id, url: advisoryUrl(id) })),
    more: Math.max(0, ids.length - 12),
    foundAt: f.foundAt.toISOString(),
    ask: (isUpdates(f)
      ? tServer(locale, 'security.ask.updates', { server: f.name })
      : tServer(locale, 'security.ask', { name: f.name, ids: ids.slice(0, 3).join(', ') })
    ).slice(0, 300),
    ...(update ? { update } : {}),
    ...(f.conversationId && f.threadRootId
      ? { thread: { conversationId: f.conversationId, threadRootId: f.threadRootId } }
      : {}),
  };
}

const PLACE_WORDS: Readonly<Record<string, ServerMessageKey>> = {
  version: 'security.place.version',
  kernel: 'security.place.kernel',
  lists: 'security.place.lists',
  updates: 'security.place.updates',
  containers: 'security.place.containers',
  helper: 'security.place.helper',
  off: 'security.place.off',
  mac: 'security.place.mac',
  windows: 'security.place.windows',
  offline: 'security.place.offline',
  failed: 'security.place.failed',
};

function imageCoverage(p: SecurityPlaceRow, locale: string) {
  const count = p.count ?? 0;
  const total = p.total ?? 0;
  const stopped = p.stopped ?? 0;
  const missing = total - count - stopped;
  return [
    tServer(locale, 'security.place.contents', { count, total }),
    stopped ? tServer(locale, 'security.place.stopped', { count: stopped }) : '',
    missing > 0 ? tServer(locale, 'security.place.missing', { count: missing }) : '',
    p.tags ? tServer(locale, 'security.place.tags', { count: p.tags }) : '',
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 300);
}

/** The longest list of names a row says, so its sentence fits after it. */
const NAMES_MAX = 180;

/** “Google, HubSpot and Notion”, as many as fit, then “and 4 more”. */
export function namesListed(names: readonly string[], locale: string): string {
  const list = new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale, { type: 'conjunction' });
  for (let shown = names.length; shown > 1; shown--) {
    const more = names.length - shown;
    const words = more
      ? [names.slice(0, shown).join(', '), tServer(locale, 'security.advice.more', { count: more })].join(' ')
      : list.format(names);
    if (words.length <= NAMES_MAX) return words;
  }
  const more = names.length - 1;
  return [
    (names[0] ?? '').slice(0, 120),
    more > 0 ? tServer(locale, 'security.advice.more', { count: more }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function toPlace(p: SecurityPlaceRow, locale: string): SecurityPlace {
  const count = p.count ?? 0;
  if (p.why === 'makers' || p.why === 'skipped')
    return {
      name: tServer(locale, `security.place.${p.why}Name`),
      state: p.state,
      words: tServer(locale, `security.place.${p.why}`, { names: namesListed(p.names ?? [], locale) }),
      href: '/connected',
    };
  if (p.why === 'history')
    return {
      name: tServer(locale, 'security.place.historyName'),
      state: p.state,
      words: tServer(locale, 'security.place.history'),
    };
  if (p.why === 'images' || p.why === 'firmware') {
    const images = p.why === 'images';
    const href = hrefOf(p.thing.replace(/^docker:/, 'server:').replace(/^firmware:/, 'connection:'));
    const words = images
      ? imageCoverage(p, locale)
      : p.total
        ? tServer(locale, 'security.place.firmware', { count, total: p.total })
        : tServer(locale, 'security.place.noDevices');
    return {
      thing: p.thing,
      name: (images ? tServer(locale, 'security.place.images', { server: p.name }) : p.name).slice(0, 120),
      state: p.state,
      words,
      ...(href ? { href } : {}),
    };
  }
  if (p.why === 'services')
    return {
      name: tServer(locale, 'security.place.servicesName'),
      state: p.state,
      words: tpServer(locale, 'security.place.services', count, { count }),
      href: '/connected',
    };
  const href = hrefOf(p.thing);
  return {
    thing: p.thing,
    name: p.name.slice(0, 120),
    state: p.state,
    words:
      p.why === 'packages'
        ? tpServer(locale, 'security.place.packages', count, { count })
        : tServer(locale, PLACE_WORDS[p.why] ?? 'security.place.offline'),
    ...(href ? { href } : {}),
  };
}

/** The findings in the page's order: its groups, each worst first. */
export function inOrder(rows: readonly SecurityFindingRow[]): SecurityFindingRow[] {
  return [...rows].sort(
    (a, b) =>
      GROUPS.indexOf(groupOf(a)) - GROUPS.indexOf(groupOf(b)) ||
      Number(b.exploited) - Number(a.exploited) ||
      compareSeverity(a.severity, b.severity) ||
      a.name.localeCompare(b.name),
  );
}

/** `things.security`: the page for a burrow. */
export async function securityView(services: Services, burrowId: string): Promise<SecurityView> {
  const [locale, rows, pass, doing] = await Promise.all([
    burrowLocale(services, burrowId),
    liveFindings(services.db, burrowId),
    lastPass(services, burrowId),
    runningSecurityPlans(services.db, burrowId),
  ]);
  const findings = inOrder(rows)
    .slice(0, 300)
    .map((f) => toFinding(f, locale, doing));
  const count = (group: SecurityGroup) => findings.filter((f) => f.group === group).length;
  const now = count('now');
  const later = count('later');
  const places = pass?.places ?? [];
  const parts = [
    ...(now ? [tpServer(locale, 'security.summary.now', now, { count: now })] : []),
    ...(later ? [tpServer(locale, 'security.summary.later', later, { count: later })] : []),
  ];
  const failing =
    (pass?.failedSince && services.clock().getTime() - pass.failedSince.getTime() >= PROBLEM_AFTER_MS) ||
    (pass?.readAt && services.clock().getTime() - pass.readAt.getTime() >= PROBLEM_AFTER_MS);
  return {
    findings,
    places: places.slice(0, 200).map((p) => toPlace(p, locale)),
    summary: parts.length
      ? parts.join(' · ').slice(0, 200)
      : tServer(locale, places.length ? 'security.summary.fine' : 'security.summary.empty'),
    note: tServer(locale, 'security.note'),
    readAt: pass?.readAt?.toISOString() ?? null,
    ...(failing ? { problem: tServer(locale, 'security.problem') } : {}),
  };
}
