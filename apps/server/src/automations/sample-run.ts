/** A test run's sample, read by the route before the run commits. */
import type { AutomationDefinition, JsonObject } from '@whombat/core';
import { badRequest, conflict } from '../lib/errors';
import { type TrackerRunItem, trackerItemLabel, trackerItemScope } from '../trackers/items';
import { type GitHubItem, githubItemScope, itemRef, sampleTrigger } from './github-items';

/**
 * A test run's sample (automation-recipes.md): only for test runs of an automation that starts from GitHub, with the
 * issue or pull request the route read from the trigger's repo; the scope a real event about it would give.
 */
export function sampleRun(
  def: AutomationDefinition,
  input: {
    test: boolean;
    sample?: { number: number } | { reportId: string } | undefined;
    sampleItem?: GitHubItem | undefined;
    sampleReport?: TrackerRunItem | undefined;
  },
): { scope: JsonObject; summary: string; kind: 'github' | 'tracker' } {
  if (!input.test) throw badRequest('Try it on an issue or pull request with a test run.');
  if (input.sample && 'reportId' in input.sample) {
    // A tracker report (report-trackers.md TA-19): the scope a mirrored report would give, read live by the route.
    const report = input.sampleReport;
    const trigger = def.triggers.find((t) => t.kind === 'tracker');
    if (!trigger) throw badRequest('This automation doesn’t start from a tracker’s reports.');
    if (!report || report.reportId !== input.sample.reportId || report.connectionId !== trigger.connectionId)
      throw conflict('That report couldn’t be read from its tracker. Try again.');
    return {
      scope: trackerItemScope(report),
      summary: `Tried on ${trackerItemLabel(report)}`,
      kind: 'tracker',
    };
  }
  const item = input.sampleItem;
  const repo = def.triggers.find((t) => t.kind === 'github')?.repo;
  if (!repo) throw badRequest('This automation doesn’t start from GitHub.');
  const number = input.sample && 'number' in input.sample ? input.sample.number : null;
  if (!item || item.number !== number || item.repo.toLowerCase() !== repo.toLowerCase())
    throw conflict('That issue or pull request couldn’t be read from GitHub. Try again.');
  const trigger = sampleTrigger(def, item.item);
  if (!trigger)
    throw badRequest(
      item.item === 'issue'
        ? `#${item.number} is an issue, and this automation starts from pull requests.`
        : `#${item.number} is a pull request, and this automation starts from issues.`,
    );
  return {
    scope: githubItemScope(trigger.event, item, { checksState: trigger.checksState ?? null }),
    summary: `Tried on ${itemRef(item)}`,
    kind: 'github',
  };
}
