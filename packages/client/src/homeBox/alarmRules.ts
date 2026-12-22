/**
 * An automation's parts that look at the alarm or turn it on (Home API 2.59), in words. There is no part that turns it
 * off: only a person does. A partition goes by its name where the page knows it, else by its own id.
 */

import { formatLocaleList } from '@whombat/core/i18n';
import {
  ALARM_PHASES,
  type AlarmMode,
  type AlarmPhase,
  type RuleBody,
  type RuleDo,
  type RuleIf,
  type RuleWhen,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_ALARM_WORDS } from '../i18n/messages/homeAlarm';
import { HOME_ALARM_LIVE_WORDS } from '../i18n/messages/homeAlarmLive';

export type RuleAlarmWhen = Extract<RuleWhen, { on: 'alarm' }>;
export type RuleAlarmIf = Extract<RuleIf, { if: 'alarm' }>;
export type RuleAlarmDo = Extract<RuleDo, { do: 'alarm' }>;
/** A partition's name, when the page knows the alarm. */
export type HomeAlarmPartitionName = (id: string) => string | null | undefined;

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);
export const homeAlarmRuleWords = (locale?: string | null) => clientTree(locale, HOME_ALARM_LIVE_WORDS).rule;

/** A start, a condition or a step on the alarm, as one short line. */
export function homeAlarmRuleText(
  part: RuleAlarmWhen | RuleAlarmIf | RuleAlarmDo,
  locale?: string | null,
  name?: HomeAlarmPartitionName,
): string {
  const w = homeAlarmRuleWords(locale);
  const of = name?.(part.partition) ?? part.partition;
  if ('on' in part) return fill(w.of, { what: w.when[part.to], name: of });
  if ('if' in part)
    return fill(w.of, {
      what: formatLocaleList(
        part.is.map((p) => w.is[p]),
        locale,
        'disjunction',
      ),
      name: of,
    });
  return fill(w.of, {
    what: fill(w.arm, { mode: clientTree(locale, HOME_ALARM_WORDS).modes[part.arm] }),
    name: of,
  });
}

/**
 * Whether a routine can't run while the alarm only rehearses: every start of it is on the alarm, or it looks at how the
 * alarm stands. One that only turns the alarm on, or can start on something else too, still runs.
 */
export function homeAlarmRuleWaits(body: RuleBody): boolean {
  if (body.kind !== 'steps') return false;
  const looks = (i: RuleIf): boolean => (i.if === 'any' ? i.of.some(looks) : i.if === 'alarm');
  return (body.when.length > 0 && body.when.every((w) => w.on === 'alarm')) || body.onlyIf.some(looks);
}

/** The phases a start or a condition may name, in the order an evening goes, with their words. */
export function homeAlarmRulePhases(
  part: 'when' | 'is',
  locale?: string | null,
): { phase: AlarmPhase; label: string }[] {
  const w = homeAlarmRuleWords(locale)[part];
  return ALARM_PHASES.map((phase) => ({ phase, label: w[phase] }));
}

/** The modes a part of the alarm has, by name. */
export function homeAlarmRuleModes(
  modes: readonly AlarmMode[],
  locale?: string | null,
): { mode: AlarmMode; label: string }[] {
  const w = clientTree(locale, HOME_ALARM_WORDS).modes;
  return modes.map((mode) => ({ mode, label: w[mode] }));
}
