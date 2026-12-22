/**
 * Whombat Home's one Routines page (Home API 2.13), for the web and the phone: the routines by room as
 * `homeRulesTabView` groups them, with a long list folded to its rooms and the Home Assistant line many routines share
 * said once above them. A Home box below 2.13 has no Routines page: its Automations tab keeps its open list, a line on
 * every row and its own words. Pure, apart from what someone folded, kept while their home stays open in the app.
 */
import { HOME_TARGETS_MINOR, type RuleRow } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_ROUTINES_PAGE_WORDS } from '../i18n/messages/homeRoutinesPage';
import { homeRuleEditorWords } from './ruleEditor';
import {
  type HomeRuleHaShared,
  type HomeRulesGroup,
  type HomeRulesOptions,
  type HomeRulesShow,
  type HomeRulesTabView,
  type HomeRulesWords,
  homeRuleHaShared,
  homeRulesTabView,
  homeRulesWords,
} from './rules';

/** Whether the Home box has the one Routines page; one below it keeps its Automations tab. */
export function homeRoutinesPaged(minor: number | null | undefined): boolean {
  return typeof minor === 'number' && minor >= HOME_TARGETS_MINOR;
}

/**
 * The words around Home's own routines: “routine” where the Home box has a Routines page, and “automation” on one below
 * it, whose tab is called Automations. Without a minor, today's words.
 */
export function homeRoutineWords(
  locale?: string | null,
  minor?: number | null,
): HomeRulesWords & { newRule: string } {
  const w = homeRulesWords(locale);
  if (minor === null || minor === undefined || homeRoutinesPaged(minor))
    return { ...w, newRule: homeRuleEditorWords(locale).open.newRule };
  const { before } = clientTree(locale, HOME_ROUTINES_PAGE_WORDS);
  return {
    ...w,
    newRule: before.newRule,
    tab: { ...w.tab, ...before.tab },
    page: { ...w.page, ...before.page },
    room: { ...w.room, ...before.room },
  };
}

/* What is folded ------------------------------------------------------------------------------------------------- */

/** With more routines than this, each room starts folded. */
export const HOME_ROUTINES_FOLD_ABOVE = 20;

/** Three rows that say the same about Home Assistant say it once, above the list. */
const SHARED_FROM = 3;

/** What someone opened (true) or closed (false), by group. */
type Choices = Readonly<Record<string, boolean>>;

export interface HomeRoutineFolds {
  /** In the list as it is. */
  list: Choices;
  /** In what a search or On found: it goes with the next search, and the list keeps its own. */
  found: { for: string; choices: Choices };
}

export const NO_ROUTINE_FOLDS: HomeRoutineFolds = { list: {}, found: { for: '', choices: {} } };

type Asked = { show?: HomeRulesShow; find?: string };

/** What a search or On asks for, which opens the rooms with a match; null for the list as it is. */
function askedFor({ show = 'all', find = '' }: Asked): string | null {
  const words = find.trim().toLowerCase();
  return words || show === 'on' ? `${show} ${words}` : null;
}

/** The folds after someone opened or closed a room's group. */
export function homeRoutineFolded(
  folds: HomeRoutineFolds,
  group: string,
  open: boolean,
  asked: Asked = {},
): HomeRoutineFolds {
  const search = askedFor(asked);
  if (search === null) return { ...folds, list: { ...folds.list, [group]: open } };
  const before = folds.found.for === search ? folds.found.choices : {};
  return { ...folds, found: { for: search, choices: { ...before, [group]: open } } };
}

/** What each home's list has open, so it is as they left it when someone comes back from a routine. */
const kept = new WeakMap<object, HomeRoutineFolds>();

/** The folds of the home open now (`home`: its session's calls, one object for as long as it stays open). */
export function keptRoutineFolds(home: object | null | undefined): HomeRoutineFolds {
  return (home && kept.get(home)) || NO_ROUTINE_FOLDS;
}

export function keepRoutineFolds(home: object, folds: HomeRoutineFolds): void {
  kept.set(home, folds);
}

/* The list ------------------------------------------------------------------------------------------------------- */

export interface HomeRoutinesGroup extends HomeRulesGroup {
  open: boolean;
  /** “12 routines · 4 on”; with On or Off chosen, how many of those. */
  count: string;
}

export interface HomeRoutinesListView extends Omit<HomeRulesTabView, 'groups'> {
  groups: HomeRoutinesGroup[];
  /** Whether a group's heading folds it: not on a Home box that keeps its Automations tab. */
  folds: boolean;
  /** The Home Assistant lines said once, above the list. */
  shared: { line: HomeRuleHaShared; text: string }[];
  /** The same lines, for the rows to leave out (`HomeRulesOptions.haSaid`). */
  haSaid: ReadonlySet<HomeRuleHaShared>;
}

/**
 * The page's routines: `homeRulesTabView`'s groups with what each heading says and whether it is open. More than twenty
 * routines start folded; a search or On opens the rooms with a match; what someone opened or closed themselves wins.
 * What three or more of the listed routines say about Home Assistant is said once: a search that leaves fewer gives the
 * rows their line back, so it still says which routine it is about.
 */
export function homeRoutinesListView(
  rules: readonly RuleRow[],
  o: HomeRulesOptions & Asked & { roomOrder?: readonly string[]; folds?: HomeRoutineFolds } = {},
): HomeRoutinesListView {
  const view = homeRulesTabView(rules, o);
  const w = homeRoutineWords(o.locale, o.minor);
  const pw = clientTree(o.locale, HOME_ROUTINES_PAGE_WORDS);
  const paged = o.minor === undefined || homeRoutinesPaged(o.minor);
  if (!paged)
    return {
      ...view,
      groups: view.groups.map((g) => ({ ...g, open: true, count: w.tab.count(g.rules.length) })),
      folds: false,
      shared: [],
      haSaid: new Set(),
    };
  const folds = o.folds ?? NO_ROUTINE_FOLDS;
  const search = askedFor(o);
  const choices = search === null ? folds.list : folds.found.for === search ? folds.found.choices : {};
  const start = search !== null || rules.length <= HOME_ROUTINES_FOLD_ABOVE;
  const count = (rows: readonly RuleRow[]) => {
    if (o.show === 'on') return pw.group.on(rows.length);
    if (o.show === 'off') return pw.group.off(rows.length);
    return w.room.count(rows.length, { on: String(rows.filter((r) => r.on).length) });
  };
  const said = new Map<HomeRuleHaShared, number>();
  for (const row of view.groups.flatMap((g) => g.rules)) {
    // A routine waiting for Home Assistant to take it back says so in its own note.
    const line = row.problem?.problem === 'counterpart' ? null : homeRuleHaShared(row);
    if (line) said.set(line, (said.get(line) ?? 0) + 1);
  }
  const shared = (['unknown', 'stillRuns'] as const).flatMap((line) => {
    const rows = said.get(line) ?? 0;
    if (rows < SHARED_FROM) return [];
    return [{ line, text: line === 'unknown' ? w.ha.unknown : pw.shared.stillRuns(rows) }];
  });
  return {
    ...view,
    groups: view.groups.map((g) => ({ ...g, open: choices[g.key] ?? start, count: count(g.rules) })),
    folds: true,
    shared,
    haSaid: new Set(shared.map((s) => s.line)),
  };
}
