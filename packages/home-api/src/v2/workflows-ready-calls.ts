/**
 * Home API 2.57: the three calls that take a family from a rehearsal to real equipment, for `HOME_CALLS`. Climate has
 * them from 2.57 and water from 2.58 (`workflowReadySpoken`); a box answers `not_here` for a family it doesn't offer yet.
 *
 * | Call | Least role | Routes |
 * |---|---|---|
 * | `workflows.checks` | `list` member, the rest admin | `list` any route of the person's own session, the rest local |
 * | `workflows.live` | `read` member, `rehearse` admin, `go_live` owner | `read` any, the rest local |
 * | `workflows.candidates` | owner | local |
 *
 * Local is the home network or the box's own Link. No linked Whombat's screen or assistant asks any of them.
 */
import type { z } from 'zod';
import type { HomeCallSpec } from './call-spec.js';
import { read } from './call-spec.js';
import type { HomeRoute } from './tunnel.js';
import { workflowLocalRoute } from './workflows.js';
import { WorkflowsChecksInput, WorkflowsChecksOutput, workflowsChecksNeed } from './workflows-checks.js';
import {
  HOME_CLIMATE_READY_MINOR,
  WorkflowsCandidatesInput,
  WorkflowsCandidatesOutput,
  WorkflowsLiveInput,
  WorkflowsLiveOutput,
  workflowsLiveNeed,
} from './workflows-live.js';

export const WORKFLOW_READY_CALL_NAMES = [
  'workflows.checks',
  'workflows.live',
  'workflows.candidates',
] as const;
export type WorkflowReadyCallName = (typeof WORKFLOW_READY_CALL_NAMES)[number];

/** Whether one of these calls may come by `route` with this input: looking from anywhere, changing only at home. */
export function workflowReadyRouteAllowed(
  call: WorkflowReadyCallName,
  route: HomeRoute,
  input: unknown,
): boolean {
  if (workflowLocalRoute(route)) return true;
  const action = (input as { readonly action?: unknown } | null | undefined)?.action;
  return (
    (call === 'workflows.checks' && action === 'list') || (call === 'workflows.live' && action === 'read')
  );
}

const spec = <I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  over: Partial<HomeCallSpec>,
) => ({
  ...read(input, output),
  ...over,
  input,
  output,
  since: HOME_CLIMATE_READY_MINOR,
});

export const WORKFLOW_READY_CALL_SPECS = {
  'workflows.checks': spec(WorkflowsChecksInput, WorkflowsChecksOutput, {
    needFor: workflowsChecksNeed,
    changes: 'home_records',
  }),
  'workflows.live': spec(WorkflowsLiveInput, WorkflowsLiveOutput, {
    needFor: workflowsLiveNeed,
    changes: 'devices',
  }),
  'workflows.candidates': spec(WorkflowsCandidatesInput, WorkflowsCandidatesOutput, { need: 'owner' }),
} as const satisfies Record<WorkflowReadyCallName, HomeCallSpec>;
