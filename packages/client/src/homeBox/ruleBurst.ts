/**
 * A rule's burst as the apps show it (Home API 2.37, `RuleRow.burst`): one run of a part of the rule could send more
 * commands within the routines' rate window than the Home box admits, in all or to one device. The Home box refuses
 * such a run before its first command and won't switch the rule on; pacing it would change when things happen, so it
 * never does that by itself. A rule switched on before the box learned this stays on, and each run of that part stops
 * before it sends anything.
 *
 * The apps say which part is over, how many commands it can send, the limit and its window, whether the limit is one
 * device's, what that means now, and the repair the person can make: fewer commands in that part or waits between
 * them, in the editor, reviewed and saved like any change. Switching it off always stays possible; switching it on
 * doesn't while the burst stands. Nothing here says a run happened or that anything was sent or changed. A Home box
 * below 2.37 never sends `burst`, so there is nothing to show. Pure: the web and the phone read the same words.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { RuleBurst, RuleRow } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_RULES_WORDS } from '../i18n/messages/homeBoxRules';
import { HOME_RULE_EDITOR_WORDS } from '../i18n/messages/homeRuleEditor';
import type { HomeViewOptions } from './when';

/** How the person can repair it: edit it here, make a new one (it can't be changed here), or ask an owner or admin. */
export type HomeRuleBurstRepair = 'edit' | 'replace' | 'ask';

export interface HomeRuleBurstView {
  part: RuleBurst['part'];
  /** Whether the limit is one device's. */
  perDevice: boolean;
  /** The note's heading: too many commands at once. */
  title: string;
  /** The part over the limit, as the editor names it (“Do”, “Undo later”). */
  partName: string;
  /** What that part can send, against the limit and its window. */
  over: string;
  /** What it means now: on, each run of that part stops before it sends anything; off, it can't be switched on. */
  effect: string;
  /** What to do, in one sentence, for a row. */
  repairLine: string;
  /** The steps of the repair, for a rule's page; empty when the person can't make it here. */
  repairSteps: string[];
  /** The page's quiet line under the steps: Home never spaces them out by itself, and nothing changes until saved. */
  repairNote: string;
  /** How the person can repair it. */
  repair: HomeRuleBurstRepair;
  /** Why the switch won't go on, for its accessible description; null when it is on (it may go off). */
  blocked: string | null;
  /** “You can still switch it off.”, for those who switch it, while it is on; null otherwise. */
  offStill: string | null;
  /** The whole note in one line, for a screen reader. */
  spoken: string;
}

/** The words of a rule's burst, in the page's language. */
export function homeRuleBurstWords(locale?: string | null) {
  return clientTree(locale, HOME_RULES_WORDS).burst;
}

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/**
 * A window in whole minutes or seconds where it is one (“1 second”, “5 seconds”), else in seconds with up to three
 * decimals in the reader's way of writing them (“1.5 seconds”, “1,5 seconden”).
 */
export function homeRuleBurstWindow(windowMs: number, locale?: string | null): string {
  const w = homeRuleBurstWords(locale).window;
  if (windowMs >= 60_000 && windowMs % 60_000 === 0) return w.minutes(windowMs / 60_000);
  if (windowMs % 1_000 === 0) return w.seconds(windowMs / 1_000);
  const seconds = windowMs / 1_000;
  const text = new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 3 }).format(seconds);
  return fill(w.secondsPart, { seconds: text });
}

/** The rule's burst, read safely: a box below 2.37 sends none, and nothing that isn't a whole burst is shown. */
function burstOf(row: Pick<RuleRow, 'burst'>): RuleBurst | null {
  const b = row.burst;
  if (!b || (b.part !== 'do' && b.part !== 'until_do')) return null;
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!whole(b.commands) || !whole(b.max) || !whole(b.windowMs) || b.windowMs < 1) return null;
  // The contract says a burst is always over its limit; one that isn't can't be explained truthfully.
  if (b.commands <= b.max) return null;
  return b;
}

/**
 * What a rule's burst means and how to repair it; null when it has none (within every limit, or a Home box below
 * 2.37). `may` is whether the reader switches and changes automations (owners and admins).
 */
export function homeRuleBurstView(
  row: Pick<RuleRow, 'burst' | 'on' | 'kind' | 'editable'>,
  o: HomeViewOptions & { may: boolean },
): HomeRuleBurstView | null {
  const burst = burstOf(row);
  if (!burst) return null;
  const w = homeRuleBurstWords(o.locale);
  const editor = clientTree(o.locale, HOME_RULE_EDITOR_WORDS).rule;
  const partName = burst.part === 'do' ? editor.do : editor.until;
  const window = homeRuleBurstWindow(burst.windowMs, o.locale);
  const commands = w.commands(burst.commands);
  const vars = { part: partName, commands, window, max: String(burst.max) };
  const over = fill(burst.perDevice ? w.over.perDevice : w.over.all, vars);
  const effect = row.on ? (burst.part === 'do' ? w.effect.onDo : fill(w.effect.onUntil, vars)) : w.effect.off;
  const editable = row.kind === 'steps' && row.editable !== false;
  const repair: HomeRuleBurstRepair = !o.may ? 'ask' : editable ? 'edit' : 'replace';
  const repairLine =
    repair === 'ask'
      ? w.repair.ask
      : repair === 'replace'
        ? row.on
          ? w.repair.replaceOn
          : w.repair.replaceOff
        : fill(w.repair.edit, vars);
  const repairSteps =
    repair === 'edit'
      ? [
          fill(burst.perDevice ? w.steps.fewerDevice : w.steps.fewer, vars),
          fill(burst.perDevice ? w.steps.waitDevice : w.steps.wait, vars),
        ]
      : [];
  const blocked = row.on ? null : w.blocked;
  const offStill = row.on && o.may ? w.offStill : null;
  const spoken = [w.title, over, effect, repairLine, offStill].filter(Boolean).join(' ');
  return {
    part: burst.part,
    perDevice: burst.perDevice,
    title: w.title,
    partName,
    over,
    effect,
    repairLine,
    repairSteps,
    repairNote: w.repair.note,
    repair,
    blocked,
    offStill,
    spoken,
  };
}

/**
 * Whether a switch asked to go `on` may be sent for this rule. Off always may; on may not while the rule has a burst,
 * which the Home box would refuse: the apps hold it back and say why instead of sending it.
 */
export function homeRuleBurstAllows(row: Pick<RuleRow, 'burst'>, on: boolean): boolean {
  return !on || burstOf(row) === null;
}
