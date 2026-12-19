/**
 * A Take over Home Assistant didn't confirm, from Home API 2.46 (`HOME_NATIVE_CONTROL_MINOR`; docs/decisions/home.md):
 * when Home Assistant refused, lacked or didn't answer for one of a rule's counterparts, or wasn't connected, Home can't
 * tell whether Home Assistant still runs it. Home leaves the rule (and every rule that switches with it) off, shows the
 * counterpart in doubt as the rule's `counterpart` problem, and never tries again by itself. The person switches it on
 * to try again; only the owner may take it over anyway (`rules.switch` `confirmOwnership`), and only once Home showed the problem.
 *
 * Taking it over anyway is its own yes, apart from taking over before a check is done (`check_needed`): the app
 * asks about each separately and sends only the decisions the owner made (`rulesReact.ts`).
 *
 * Below 2.46 Home kept trying by itself, and the rule's note says so as before. Pure: the web and the phone read the
 * same words.
 */
import { HOME_NATIVE_CONTROL_MINOR, type RuleRow } from '@whombat/home-api/v2';
import { homeRulesWords } from '../homeBox/rules';
import type { HomeViewOptions } from '../homeBox/when';
import { fillWords } from './words';

// The apps' screens read the minor from here, beside the words it gates.
export { HOME_NATIVE_CONTROL_MINOR } from '@whombat/home-api/v2';

const words = (o: HomeViewOptions) => homeRulesWords(o.locale).ownership;

type Why = Extract<NonNullable<RuleRow['problem']>, { problem: 'counterpart' }>['why'];

/** Whether a Home box leaves a Take over Home Assistant didn't confirm for the owner (2.46 or later). */
export function homeTakeOverPausedSpoken(minor: number | null | undefined): boolean {
  return typeof minor === 'number' && minor >= HOME_NATIVE_CONTROL_MINOR;
}

/** The counterpart Home Assistant didn't confirm it stopped, on a rule whose Take over waits for the owner. */
export interface HomeRuleOwnershipDoubt {
  /** The rule that shows it. */
  rule: string;
  /** Home Assistant's automation or switch, by its id and its name there. */
  entity: string;
  name: string;
  why: Why;
}

/**
 * Whether Home showed this rule's Take over paused because Home Assistant may still run its counterpart: the rule is off
 * and shows a `counterpart` problem, on a Home box at 2.46 or later. A counterpart Home last switched off itself is a
 * hand back Home Assistant didn't take, which the rule's own note tells; that one is no doubt about who runs it.
 */
export function homeRuleOwnershipDoubt(
  row: Pick<RuleRow, 'rule' | 'on' | 'problem' | 'takesOver'>,
  minor: number | null | undefined,
): HomeRuleOwnershipDoubt | null {
  if (!homeTakeOverPausedSpoken(minor) || row.on) return null;
  const problem = row.problem;
  if (problem?.problem !== 'counterpart') return null;
  const counterpart = row.takesOver.find((c) => c.entity === problem.entity);
  if (!problem.ownerDecides && counterpart?.switched?.to === 'off') return null;
  return {
    rule: row.rule,
    entity: problem.entity,
    name: counterpart?.name ?? problem.entity,
    why: problem.why,
  };
}

/** The rules that switch with this one: its group as the rows know it, or the rule alone. */
export function homeRuleSwitchesWith<R extends Pick<RuleRow, 'rule' | 'group'>>(
  rows: readonly R[],
  rule: string,
): R[] {
  const row = rows.find((r) => r.rule === rule);
  if (!row) return [];
  return row.group ? rows.filter((r) => r.group === row.group) : [row];
}

/** The first doubt among a rule and every rule that switches with it; null when Home showed none. */
export function homeRuleGroupDoubt(
  rows: readonly Pick<RuleRow, 'rule' | 'on' | 'problem' | 'takesOver' | 'group'>[],
  rule: string,
  minor: number | null | undefined,
): HomeRuleOwnershipDoubt | null {
  for (const row of homeRuleSwitchesWith(rows, rule)) {
    const doubt = homeRuleOwnershipDoubt(row, minor);
    if (doubt) return doubt;
  }
  return null;
}

/** What a paused Take over says under the rule, and the owner's way out. */
export interface HomeRuleOwnershipView {
  title: string;
  /** Why Home didn't take it over, and what to check in Home Assistant first. */
  text: string;
  /** What the person can do now: try again, and for the owner take it over anyway. */
  next: string;
  /** Take over anyway: the owner's alone; null for anyone else. */
  anyway: string | null;
}

/** The note of a paused Take over, for the owner (`role` `owner`) or anyone else who may switch it. */
export function homeRuleOwnershipView(
  doubt: HomeRuleOwnershipDoubt,
  role: string | null | undefined,
  o: HomeViewOptions = {},
): HomeRuleOwnershipView {
  const w = words(o);
  const owner = role === 'owner';
  const name = { name: doubt.name };
  return {
    title: w.title,
    text: `${fillWords(w.why[doubt.why], name)} ${fillWords(w.check, name)}`,
    next: owner ? w.next : w.nextAdmin,
    anyway: owner ? w.anyway : null,
  };
}

/** What Take over anyway asks the owner first when Home Assistant may still run the rule's counterpart. */
export interface HomeOwnershipAsk {
  title: string;
  text: string;
  keep: string;
  anyway: string;
}

export function homeOwnershipAsk(doubt: HomeRuleOwnershipDoubt, o: HomeViewOptions = {}): HomeOwnershipAsk {
  const w = words(o);
  return {
    title: w.dlgTitle,
    text: fillWords(w.dlg, { name: doubt.name }),
    keep: w.dlgKeep,
    anyway: w.anyway,
  };
}

/** What anyone but the owner hears when a take over anyway would need the owner's yes. */
export function homeOwnershipOwnerOnly(o: HomeViewOptions = {}): string {
  return words(o).ownerOnly;
}

/** The line in the switch's review once the owner said yes: Home Assistant may still run it. */
export function homeOwnershipReviewNote(doubt: HomeRuleOwnershipDoubt, o: HomeViewOptions = {}): string {
  return fillWords(words(o).review, { name: doubt.name });
}
