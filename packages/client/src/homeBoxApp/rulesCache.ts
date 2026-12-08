/**
 * A shared Home box's automations in its query cache (Home API 2.1): a switched rule or a new run goes into every read
 * that shows it, so the row, the room's list and the rule's page agree without reading all 400 rules again.
 */
import type { QueryClient } from '@tanstack/query-core';
import type { RuleDetail, RuleRow, RunSummary } from '@whombat/home-api/v2';
import { QUERY_ROOT } from '../query/keys';

/** Every rule the tab shows (all pages), or those of one room. */
export interface HomeRulesAll {
  rules: RuleRow[];
  total: number;
}

const RULES = [QUERY_ROOT, 'homeBox', { call: 'rules' }] as const;
const ruleKey = (rule: string) => [QUERY_ROOT, 'homeBox', { call: 'rule' }, { rule }] as const;

/** Puts a changed rule into every read that shows it: the lists, and its page. */
export function patchHomeRule(qc: QueryClient, row: RuleRow): void {
  qc.setQueriesData<HomeRulesAll>({ queryKey: RULES }, (old) =>
    old?.rules ? { ...old, rules: old.rules.map((r) => (r.rule === row.rule ? row : r)) } : old,
  );
  qc.setQueriesData<RuleDetail>({ queryKey: ruleKey(row.rule) }, (old) => (old ? { ...old, ...row } : old));
}

/** A rule's newest run, into its row and page, as `rule_ran` says it; what it sent is read again. */
export function patchHomeRuleRun(qc: QueryClient, rule: string, run: RunSummary): void {
  qc.setQueriesData<HomeRulesAll>({ queryKey: RULES }, (old) =>
    old?.rules
      ? { ...old, rules: old.rules.map((r) => (r.rule === rule ? { ...r, lastRun: run } : r)) }
      : old,
  );
  qc.setQueriesData<RuleDetail>({ queryKey: ruleKey(rule) }, (old) =>
    old
      ? { ...old, lastRun: run, runs: [run, ...old.runs.filter((r) => r.run !== run.run)].slice(0, 5) }
      : old,
  );
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rules.runs' }] });
}

/** A deleted rule leaves the lists at once. */
export function dropHomeRule(qc: QueryClient, rule: string): void {
  qc.setQueriesData<HomeRulesAll>({ queryKey: RULES }, (old) =>
    old?.rules ? { rules: old.rules.filter((r) => r.rule !== rule), total: Math.max(0, old.total - 1) } : old,
  );
  qc.removeQueries({ queryKey: ruleKey(rule) });
}
