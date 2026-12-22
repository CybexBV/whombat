/**
 * An automation's parts that look at the alarm or turn it on (Home API 2.59), in words. There is no part that turns it
 * off: only a person does. A partition goes by its name where the page knows it, else by its own id.
 */

import { formatLocaleList } from '@whombat/core/i18n';
import type { RuleDo, RuleIf, RuleWhen } from '@whombat/home-api/v2';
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
const wordsOf = (locale?: string | null) => clientTree(locale, HOME_ALARM_LIVE_WORDS).rule;

/** A start, a condition or a step on the alarm, as one short line. */
export function homeAlarmRuleText(
  part: RuleAlarmWhen | RuleAlarmIf | RuleAlarmDo,
  locale?: string | null,
  name?: HomeAlarmPartitionName,
): string {
  const w = wordsOf(locale);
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
