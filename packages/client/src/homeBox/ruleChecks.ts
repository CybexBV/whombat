/**
 * Rule checks before a rule takes over from Home Assistant (Home API 2.14, `rule-checks.ts`; docs/decisions/home.md,
 * the design in `docs/design-handoff/home-dashboards/`, screens `rule`, `takeover`, `anyway`): a rule's check as chips,
 * the line on its page, the Take over page with its meter and its three sections (ready, being checked, can't check),
 * rules from one Home Assistant automation that take over together, and what Take over anyway asks first. Rules the
 * apps can't show in full say so. Pure: the web and the phone read the same words.
 *
 * A Home box that no longer reads Home Assistant after Bring in runs no checks: its rule rows carry none, and a rule
 * without one is ready to take over. Such a box still holds a rule back while the AI move has a suggestion for one of
 * its automations that nobody accepted, or while an automation made from the same Home Assistant automation was
 * deleted; it then refuses with `check_needed` and the owner may still take it over anyway (`homeRuleHold`).
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  HOME_RULE_CHECKS_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type Proposal,
  RULE_CHECK_MATCHES_NEEDED,
  type RuleCheck,
  type RuleCheckState,
  type RuleComparison,
  type RuleRow,
} from '@whombat/home-api/v2';
import { fillWords } from '../homeBoxApp/words';
import { clientTree } from '../i18n/catalog';
import { HOME_MOVE_WORDS } from '../i18n/messages/homeMove';
import { homeRuleNeedsLook, homeRulesMayChange, homeRulesWords } from './rules';
import { formatHomeCount } from './views';
import { type HomeViewOptions, homeClock, homeSince } from './when';

const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeRulesWords(o.locale).check;
const tz = (o: HomeViewOptions) => (o.timeZone ? { timeZone: o.timeZone } : {});

/** Whether a Home box checks rules before they take over, and says which can't be changed here (2.14). */
export function homeRuleChecksSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_RULE_CHECKS_MINOR;
}

/** Whether the apps may change this rule: a Home box below 2.14 never says, so every rule there can be. */
export function homeRuleEditable(row: Pick<RuleRow, 'editable'>): boolean {
  return row.editable !== false;
}

/** `Monday 7 December`. */
function longDay(iso: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...tz(o),
  }).format(new Date(iso));
}

/* A rule's check ------------------------------------------------------------------------------------------------- */

export interface HomeRuleCheckChip {
  tone: 'ok' | 'warn' | 'plain';
  icon: 'check' | 'alert' | 'clock' | 'info';
  label: string;
}

export interface HomeRuleCheckView {
  state: RuleCheckState;
  chips: HomeRuleCheckChip[];
  /** `checked since Monday 7 December`, once something compared; null while it waits. */
  since: string | null;
  /** `It needs 3 matches.`, while nothing ran yet. */
  needs: string | null;
  /** The last comparison that differed: when, what Home would have done, what Home Assistant did. */
  last: { when: string; home: string; ha: string } | null;
  wouldHave: string;
  haDid: string;
}

/**
 * A rule's check: how often it matched and differed, waiting (with when it last ran) or can't be checked; and for a
 * difference, the last one that differed (from `rules.check`'s comparisons when read, else the check's latest firing).
 */
export function homeRuleCheckView(
  check: RuleCheck,
  o: HomeViewOptions & { comparisons?: readonly RuleComparison[] | null } = {},
): HomeRuleCheckView {
  const w = words(o);
  const chips: HomeRuleCheckChip[] = [];
  if (check.matched > 0) chips.push({ tone: 'ok', icon: 'check', label: w.matched(check.matched) });
  if (check.differed > 0) chips.push({ tone: 'warn', icon: 'alert', label: w.differed(check.differed) });
  if (check.state === 'waiting')
    chips.push({
      tone: 'plain',
      icon: 'clock',
      label: check.last ? fill(w.waitingLast, { day: homeSince(check.last.at, o) }) : w.waitingNone,
    });
  if (check.state === 'unsupported') chips.push({ tone: 'plain', icon: 'info', label: w.unsupported });
  const differed = o.comparisons?.find((c) => c.verdict === 'differ') ?? null;
  const last = differed ?? (check.state === 'different' && check.last ? check.last : null);
  const compared = check.matched > 0 || check.differed > 0;
  return {
    state: check.state,
    chips,
    since: compared && check.state !== 'waiting' ? fill(w.since, { day: longDay(check.since, o) }) : null,
    needs:
      check.state === 'waiting' && check.matched === 0 && !check.last
        ? w.needs(RULE_CHECK_MATCHES_NEEDED)
        : null,
    last: last
      ? {
          when: fill(w.lastCmp, { when: `${longDay(last.at, o)}, ${homeClock(last.at, o)}` }),
          home: last.home,
          ha: last.ha,
        }
      : null,
    wouldHave: w.wouldHave,
    haDid: w.haDid,
  };
}

/* Held without a check --------------------------------------------------------------------------------------------- */

/** Why a Home box without checks holds a rule back from taking over. */
export type HomeRuleHold = 'suggestion' | 'deleted_part';

/**
 * The Home Assistant automations the AI move holds back from taking over: those its rule suggestions name that nobody
 * accepted (proposed, declined or stale). `move.ai.proposals` lists the newest run's, the only one that holds.
 */
export function homeMoveAiHolding(
  proposals: { items: readonly Proposal[] } | null | undefined,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const p of proposals?.items ?? [])
    if (p.kind === 'rule' && p.state !== 'accepted') for (const id of p.payload.takesOver) out.add(id);
  return out;
}

/** Whether the AI move holds this rule back: a suggestion nobody accepted names one of its automations. */
export function homeRuleHeldBySuggestion(
  row: Pick<RuleRow, 'takesOver'>,
  holding: ReadonlySet<string> | null | undefined,
): boolean {
  return !!holding && row.takesOver.some((c) => holding.has(c.entity));
}

/**
 * Why a Home box without checks holds a rule back, once it is known to: the AI move's suggestion for one of its
 * automations, or else an automation made from the same Home Assistant automation that was deleted (the only two holds
 * such a box has).
 */
export function homeRuleHold(
  row: Pick<RuleRow, 'takesOver'>,
  holding: ReadonlySet<string> | null | undefined,
): HomeRuleHold {
  return homeRuleHeldBySuggestion(row, holding) ? 'suggestion' : 'deleted_part';
}

/**
 * The one line on a rule's page while it is checked before it takes over; null when it is on or has no check. On a Home
 * box without checks, a rule the AI move holds back says it waits and why (`holding`: `homeMoveAiHolding`).
 */
export function homeRuleCheckLine(
  row: Pick<RuleRow, 'on' | 'check' | 'takesOver'>,
  o: HomeViewOptions & { holding?: ReadonlySet<string> | null } = {},
): string | null {
  const check = row.check;
  if (row.on) return null;
  if (!check) return homeRuleHeldBySuggestion(row, o.holding) ? words(o).line.held : null;
  const w = words(o).line;
  switch (check.state) {
    case 'matched':
      return w.matched(check.matched);
    case 'waiting':
      return check.matched > 0 ? w.waiting(check.matched) : w.waitingNone;
    case 'different':
      return w.different(check.differed);
    default:
      return w.unsupported;
  }
}

/* Take over ------------------------------------------------------------------------------------------------------ */

export type HomeTakeOverSection = 'ready' | 'checking' | 'cant';

export interface HomeTakeOverRow {
  rule: RuleRow;
  /** Home Assistant's automation(s) by name, and their ids in mono. */
  ha: string;
  entities: string;
  check: RuleCheck;
}

/** What an entry's button does: take over, or the owner's take over anyway; null for who may not. */
export interface HomeTakeOverAction {
  label: string;
  anyway: boolean;
}

export type HomeTakeOverEntry =
  | {
      type: 'one';
      key: string;
      row: HomeTakeOverRow;
      action: HomeTakeOverAction | null;
      /** “Only the owner can take over before the check is done.” for an admin. */
      ownerOnly: string | null;
    }
  | {
      type: 'group';
      key: string;
      /** `Good night · these 2 take over together`, the name apart. */
      name: string;
      after: string;
      why: string;
      rows: HomeTakeOverRow[];
      action: HomeTakeOverAction | null;
      ownerOnly: string | null;
    };

export interface HomeTakeOverView {
  /** How many rules wait to take over, by how their check stands. */
  meter: {
    parts: { key: 'ready' | 'waiting' | 'different' | 'cant'; label: string; count: number }[];
    label: string;
  };
  sections: { section: HomeTakeOverSection; title: string; sub: string; entries: HomeTakeOverEntry[] }[];
  /** The rules shown here: the switch-over's other sections leave them out. */
  rules: ReadonlySet<string>;
  /** The move's kicker: the page is one of the move's, so it names Home Assistant. */
  kick: string;
  title: string;
  lead: string;
  rule: string;
  foot: string;
  homeVersion: string;
}

/** Whether a rule waits here to take over: off, checked, Home Assistant still runs it, and nothing needs a look. */
export function homeRuleWaitsToTakeOver(row: RuleRow): boolean {
  return (
    !row.on &&
    !!row.check &&
    row.takesOver.length > 0 &&
    !homeRuleNeedsLook(row) &&
    row.takesOver.some((c) => c.state !== 'off')
  );
}

function sectionOfState(state: RuleCheckState): HomeTakeOverSection {
  return state === 'matched' ? 'ready' : state === 'unsupported' ? 'cant' : 'checking';
}

/** A group's section: ready only when every rule matched; can't check when one can't be; being checked otherwise. */
function sectionOfGroup(rows: readonly HomeTakeOverRow[]): HomeTakeOverSection {
  if (rows.every((r) => r.check.state === 'matched')) return 'ready';
  if (rows.some((r) => r.check.state === 'unsupported')) return 'cant';
  return 'checking';
}

/**
 * The Take over page from the rules list: every rule off whose check runs, each section in name order, rules from one
 * Home Assistant automation in one box that takes over together. A ready entry has Take over; the others the owner's
 * Take over anyway, and an admin's line why not.
 */
export function homeTakeOverView(
  rules: readonly RuleRow[],
  o: HomeViewOptions & { role?: HomeRole | null } = {},
): HomeTakeOverView {
  const w = words(o);
  const may = homeRulesMayChange(o.role);
  const owner = o.role === 'owner';
  const rows: HomeTakeOverRow[] = rules.filter(homeRuleWaitsToTakeOver).map((rule) => ({
    rule,
    ha: rule.takesOver.map((c) => c.name).join(', '),
    entities: rule.takesOver.map((c) => c.entity).join(' · '),
    check: rule.check as RuleCheck,
  }));
  const loc = formatLocaleOf(o.locale);
  rows.sort((a, b) => a.ha.localeCompare(b.ha, loc) || a.rule.name.localeCompare(b.rule.name, loc));
  const counts = { ready: 0, waiting: 0, different: 0, cant: 0 };
  for (const r of rows) {
    const s = r.check.state;
    counts[s === 'matched' ? 'ready' : s === 'unsupported' ? 'cant' : s] += 1;
  }
  const byGroup = new Map<string, HomeTakeOverRow[]>();
  for (const r of rows)
    if (r.rule.group) byGroup.set(r.rule.group, [...(byGroup.get(r.rule.group) ?? []), r]);
  const action = (section: HomeTakeOverSection, size: number): HomeTakeOverAction | null => {
    if (!may) return null;
    if (section !== 'ready') return owner ? { label: w.anyway, anyway: true } : null;
    return {
      label: size === 1 ? w.take : size === 2 ? w.takeBoth : fill(w.takeGroup, { count: size }),
      anyway: false,
    };
  };
  const ownerOnly = (section: HomeTakeOverSection) =>
    may && !owner && section !== 'ready' ? w.ownerOnly : null;
  const entries = new Map<HomeTakeOverSection, HomeTakeOverEntry[]>([
    ['ready', []],
    ['checking', []],
    ['cant', []],
  ]);
  const seen = new Set<string>();
  for (const r of rows) {
    const members = r.rule.group ? (byGroup.get(r.rule.group) ?? []) : [];
    if (!r.rule.group || members.length < 2) {
      const section = sectionOfState(r.check.state);
      entries.get(section)?.push({
        type: 'one',
        key: r.rule.rule,
        row: r,
        action: action(section, 1),
        ownerOnly: ownerOnly(section),
      });
      continue;
    }
    if (seen.has(r.rule.group)) continue;
    seen.add(r.rule.group);
    const section = sectionOfGroup(members);
    const [, after = ''] = fill(w.group, { name: '\u0000', count: members.length }).split('\u0000');
    entries.get(section)?.push({
      type: 'group',
      key: r.rule.group,
      name: members[0]?.rule.takesOver[0]?.name ?? r.rule.group,
      after,
      why: w.groupWhy,
      rows: members,
      action: action(section, members.length),
      ownerOnly: ownerOnly(section),
    });
  }
  const size = (list: readonly HomeTakeOverEntry[]) =>
    list.reduce((n, e) => n + (e.type === 'one' ? 1 : e.rows.length), 0);
  const titles: Record<HomeTakeOverSection, [string, string]> = {
    ready: [w.secReady, w.secReadySub],
    checking: [w.secChecking, w.secCheckingSub],
    cant: [w.secCant, w.secCantSub],
  };
  const sections = (['ready', 'checking', 'cant'] as const)
    .map((section) => {
      const list = entries.get(section) ?? [];
      return {
        section,
        title: fill(titles[section][0], { count: formatHomeCount(size(list), o.locale) }),
        sub: titles[section][1],
        entries: list,
      };
    })
    .filter((s) => s.entries.length > 0);
  return {
    meter: {
      parts: [
        { key: 'ready', label: w.ready, count: counts.ready },
        { key: 'waiting', label: w.waiting, count: counts.waiting },
        { key: 'different', label: w.different, count: counts.different },
        { key: 'cant', label: w.cant, count: counts.cant },
      ],
      label: fill(w.meterLabel, counts),
    },
    sections,
    rules: new Set(rows.map((r) => r.rule.rule)),
    kick: clientTree(o.locale, HOME_MOVE_WORDS).kick,
    title: w.title,
    lead: w.lead,
    rule: w.rule,
    foot: w.foot,
    homeVersion: w.homeVersion,
  };
}

/* Take over anyway ----------------------------------------------------------------------------------------------- */

export interface HomeTakeOverAsk {
  title: string;
  text: string;
  keep: string;
  anyway: string;
}

/**
 * What Take over anyway asks first: how the check of the first rule that isn't ready stands, and what goes off and what
 * Home runs from now on (a group's Home Assistant automation, and all of its rules). On a Home box without checks the
 * rule waits on a hold instead, and the ask says which (`holding`: `homeMoveAiHolding`).
 */
export function homeTakeOverAsk(
  rows: readonly RuleRow[],
  o: HomeViewOptions & { holding?: ReadonlySet<string> | null } = {},
): HomeTakeOverAsk {
  const w = words(o);
  const first = rows.find((r) => r.check?.state !== 'matched') ?? rows[0];
  const check = first?.check;
  const name = first?.name ?? '';
  const automation = first?.takesOver[0]?.name ?? '';
  const then = rows.length > 1 ? w.dlgThenGroup(rows.length, { automation }) : w.dlgThen;
  if (!check) {
    const why = first ? homeRuleHold(first, o.holding) : 'deleted_part';
    return {
      title: w.dlgHeldTitle,
      text: `${fill(w.dlgHeld[why], { name })} ${then}`,
      keep: w.dlgHeldKeep,
      anyway: w.anyway,
    };
  }
  const how =
    check.state === 'unsupported'
      ? fill(w.dlgCant, { name })
      : check.differed > 0
        ? w.dlgDiffer(check.differed, { name })
        : check.matched > 0
          ? w.dlgSome(check.matched, { name })
          : fill(w.dlgNone, { name });
  return { title: w.dlgTitle, text: `${how} ${then}`, keep: w.dlgKeep, anyway: w.anyway };
}

/**
 * What an admin hears when the Home box refused to take a rule over (`check_needed`): only the owner may, before its
 * check is done, or while it waits on a hold on a Home box without checks.
 */
export function homeTakeOverOwnerOnly(
  row: Pick<RuleRow, 'check'> | null | undefined,
  o: HomeViewOptions = {},
): string {
  const w = words(o);
  return row && !row.check ? w.ownerOnlyHeld : w.ownerOnly;
}

/* Can't be changed here ------------------------------------------------------------------------------------------ */

export interface HomeRuleLockView {
  locked: string;
  text: string;
  more: string;
}

/** What a rule the apps can't show in full says instead of Edit; null for one they can change. */
export function homeRuleLockView(
  row: Pick<RuleRow, 'editable'>,
  o: HomeViewOptions = {},
): HomeRuleLockView | null {
  if (homeRuleEditable(row)) return null;
  const w = homeRulesWords(o.locale).lock;
  return { locked: w.locked, text: w.text, more: w.more };
}
