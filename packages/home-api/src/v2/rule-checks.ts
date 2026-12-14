/**
 * Home API 2.14: rule checks and rules that can't be changed here (Whombat home.md HOM-254).
 *
 * A rule that takes over from Home Assistant starts off, as every new rule does. While it is off the Home box runs it
 * beside Home Assistant without sending anything: on the same triggers as its engine it writes down what it would have
 * done and compares that with what Home Assistant did (the counterpart automation's last run and Home's own readings of
 * what it sets afterwards). Each firing matches, differs or can't be told. A rule's check (`RuleRow.check`) is
 * `matched` after at least `RULE_CHECK_MATCHES_NEEDED` matching firings and no unexplained difference in the last
 * `RULE_CHECK_DAYS` days; `waiting` while too little fired (a quiet week proves nothing); `different` after a difference;
 * `unsupported` when the rule uses what the check can't run. `rules.check` lists the comparisons.
 *
 * Switching on a rule whose check isn't `matched` answers `check_needed`; the owner may still take it over
 * (`rules.switch` with `anyway`). Rules made from one Home Assistant automation share a `group` and are switched
 * together, so that automation is switched off once, with the first of them, and on again with the last.
 *
 * A rule the API's body can't say in full (one brought in with more than `RuleBody` expresses) is `editable: false`:
 * the apps show it and its switch, but offer no edit, and `rules.draft` for it answers `rule_not_editable` rather than
 * save a copy that lost part of it. An asker below 2.14 hears none of these fields, and either error as
 * `unsupported_version` (`errorForMinor`), so an older app never edits or takes over what it can't see.
 */
import { z } from 'zod';
import { Count, RuleId, Timestamp } from '../common.js';

/** The minor of major 2 that brings rule checks, rule groups and rules that can't be changed here. */
export const HOME_RULE_CHECKS_MINOR = 14;

/** Matching firings a check needs before it is `matched`. */
export const RULE_CHECK_MATCHES_NEEDED = 3;
/** The days a check looks back for a difference. */
export const RULE_CHECK_DAYS = 7;
/** The most comparisons `rules.check` lists, newest first. */
export const RULE_CHECK_COMPARISONS_MAX = 50;

/** How a rule's check stands. */
export const RULE_CHECK_STATES = ['waiting', 'matched', 'different', 'unsupported'] as const;
export const RuleCheckState = z.enum(RULE_CHECK_STATES);
export type RuleCheckState = z.infer<typeof RuleCheckState>;

/** How one firing compared: Home would have done what Home Assistant did, something else, or it can't be told. */
export const RULE_CHECK_VERDICTS = ['match', 'differ', 'unknown'] as const;
export const RuleCheckVerdict = z.enum(RULE_CHECK_VERDICTS);
export type RuleCheckVerdict = z.infer<typeof RuleCheckVerdict>;

/** What one side did, as one plain sentence in the asker's language, which the Home box writes; never parsed. */
export const RuleCheckSentence = z.string().trim().min(1).max(300);

/**
 * The rules that take over together: those made from one Home Assistant automation, by a key the Home box gives them.
 */
export const RuleGroup = z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/);
export type RuleGroup = z.infer<typeof RuleGroup>;

/** A rule's check, for a rule that still has Home Assistant counterparts. Counts are those since `since`. */
export const RuleCheck = z.object({
  state: RuleCheckState,
  matched: Count,
  differed: Count,
  since: Timestamp,
  /** The latest firing: what Home would have done and what Home Assistant did. */
  last: z.object({ at: Timestamp, home: RuleCheckSentence, ha: RuleCheckSentence }).optional(),
});
export type RuleCheck = z.infer<typeof RuleCheck>;

/** What 2.14 adds to a rule row (`RuleRow`, and so `RuleDetail`). */
export const RULE_ROW_2_14 = ['editable', 'check', 'group'] as const;

export const RulesCheckInput = z.strictObject({ rule: RuleId });

/** One comparison: when it fired, what Home would have done, what Home Assistant did, and how they compared. */
export const RuleComparison = z.object({
  at: Timestamp,
  home: RuleCheckSentence,
  ha: RuleCheckSentence,
  verdict: RuleCheckVerdict,
});
export type RuleComparison = z.infer<typeof RuleComparison>;

/** A rule's check and its latest comparisons; `check` null for a rule without Home Assistant counterparts. */
export const RuleCheckDetail = z.object({
  rule: RuleId,
  check: RuleCheck.nullable(),
  comparisons: z.array(RuleComparison).max(RULE_CHECK_COMPARISONS_MAX),
});
export type RuleCheckDetail = z.infer<typeof RuleCheckDetail>;
