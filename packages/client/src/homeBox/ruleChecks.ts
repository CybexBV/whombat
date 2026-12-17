/**
 * Rule checks before a rule takes over from Home Assistant (Home API 2.14, `rule-checks.ts`; docs/decisions/home.md):
 * the line on a rule's page while it is checked or held, and what Take over anyway asks first when the Home box refuses
 * a switch on (`check_needed`). Rules the apps can't show in full say so. Pure: the web and the phone read the same
 * words.
 *
 * A Home box that no longer reads Home Assistant after Bring in runs no checks: its rule rows carry none, and a rule
 * without one is ready to take over. Such a box still holds a rule back while the AI move has a suggestion for one of
 * its automations that nobody accepted, or while an automation made from the same Home Assistant automation was
 * deleted; it then refuses with `check_needed` and the owner may still take it over anyway (`homeRuleHold`).
 */
import {
  HOME_RULE_CHECKS_MINOR,
  type HomeApiVersion,
  type Proposal,
  type RuleRow,
} from '@whombat/home-api/v2';
import { fillWords } from '../homeBoxApp/words';
import { homeRulesWords } from './rules';
import type { HomeViewOptions } from './when';

const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeRulesWords(o.locale).check;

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
