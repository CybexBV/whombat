/**
 * Home API 2.33: the Home workflow calls, for `HOME_CALLS`, their routes and what an app offers.
 *
 * | Call | Least role | Routes |
 * |---|---|---|
 * | `workflows` | member | any route of the person's own session |
 * | `workflows.setup` | owner | home network, own Link |
 * | `workflows.control` | by control (`workflowsControlNeed`); a member only with a grant, or to stop watering | home network, own Link; stopping watering any |
 * | `workflows.grants` | owner | home network, own Link |
 * | `workflows.payments` | owner | home network, own Link |
 *
 * No linked Whombat's screen or assistant asks any of them, and below 2.33 they are unknown.
 */
import type { z } from 'zod';
import type { HomeCallSpec } from './calls.js';
import type { HomeRole } from './people.js';
import type { HomeRoute } from './tunnel.js';
import {
  HOME_WORKFLOWS_MINOR,
  type WorkflowAsker,
  type WorkflowKind,
  workflowLocalRoute,
} from './workflows.js';
import {
  WORKFLOW_CONTROL_ACTIONS,
  WORKFLOW_CONTROL_NEED,
  WORKFLOW_CONTROL_SINCE,
  type WorkflowControlAction,
  WorkflowsControlInput,
  WorkflowsControlOutput,
  WorkflowsGrantsInput,
  WorkflowsGrantsOutput,
  workflowControlKind,
  workflowControlRouteAllowed,
  workflowsControlNeed,
} from './workflows-controls.js';
import { WorkflowsPaymentsInput, WorkflowsPaymentsOutput } from './workflows-payments.js';
import { WorkflowsSetupInput, WorkflowsSetupOutput } from './workflows-setup.js';
import { WorkflowsInput, WorkflowsOutput } from './workflows-status.js';

export const WORKFLOW_CALL_NAMES = [
  'workflows',
  'workflows.setup',
  'workflows.control',
  'workflows.grants',
  'workflows.payments',
] as const;
export type WorkflowCallName = (typeof WORKFLOW_CALL_NAMES)[number];

/**
 * Whether a workflow call may come by `route`, with its input: status by any route of the person's own session; setup,
 * grants and payments only on the home network or the box's own Link; controls as `workflowControlRouteAllowed` says.
 * An input that isn't a control is local only.
 */
export function workflowRouteAllowed(call: WorkflowCallName, route: HomeRoute, input?: unknown): boolean {
  if (call === 'workflows') return true;
  if (call !== 'workflows.control') return workflowLocalRoute(route);
  const read = WorkflowsControlInput.safeParse(input);
  return read.success ? workflowControlRouteAllowed(read.data.action, route) : workflowLocalRoute(route);
}

/**
 * What an app offers about one family on one Home box, at the minor agreed with it and by the route it came: below 2.33
 * nothing (`older`); else status for everyone, setup, grants and payments (charging only) for the owner on a local
 * route, and the controls the asker's role allows by that route. A member's granted controls are offered per item, by
 * their grants; stopping watering is everyone's. Changes go only while connected.
 */
export function workflowsView(
  minor: number,
  kind: WorkflowKind,
  asker: WorkflowAsker,
):
  | { readonly view: 'older' }
  | {
      readonly view: 'shown';
      readonly setup: boolean;
      readonly grants: boolean;
      readonly payments: boolean;
      readonly controls: readonly WorkflowControlAction[];
      readonly change: boolean;
    } {
  if (!Number.isSafeInteger(minor) || minor < HOME_WORKFLOWS_MINOR) return { view: 'older' };
  const local = workflowLocalRoute(asker.route);
  const owner = asker.role === 'owner';
  const mayRole = (need: HomeRole) =>
    need === 'member' || (need === 'admin' && asker.role !== 'member') || (need === 'owner' && owner);
  const controls = WORKFLOW_CONTROL_ACTIONS.filter(
    (a) =>
      workflowControlKind(a) === kind &&
      minor >= (WORKFLOW_CONTROL_SINCE[a] ?? HOME_WORKFLOWS_MINOR) &&
      workflowControlRouteAllowed(a, asker.route) &&
      mayRole(WORKFLOW_CONTROL_NEED[a]),
  );
  return {
    view: 'shown',
    setup: owner && local,
    grants: owner && local,
    payments: kind === 'charging' && owner && local,
    controls,
    change: asker.connected,
  };
}

/* The calls ------------------------------------------------------------------------------------------------------- */

const spec = <I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  over: {
    readonly need?: HomeCallSpec['need'];
    readonly needFor?: HomeCallSpec['needFor'];
    readonly changes?: HomeCallSpec['changes'];
  } = {},
) => ({
  input,
  output,
  answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
  need: (over.need ?? 'member') as HomeCallSpec['need'],
  ...(over.needFor ? { needFor: over.needFor } : {}),
  whombatOwner: false,
  screens: false,
  agents: false,
  changes: (over.changes ?? 'nothing') as HomeCallSpec['changes'],
  since: HOME_WORKFLOWS_MINOR,
});

/** The five calls, for `HOME_CALLS`. */
export const WORKFLOW_CALL_SPECS = {
  workflows: spec(WorkflowsInput, WorkflowsOutput),
  'workflows.setup': spec(WorkflowsSetupInput, WorkflowsSetupOutput, { need: 'owner', changes: 'devices' }),
  'workflows.control': spec(WorkflowsControlInput, WorkflowsControlOutput, {
    needFor: workflowsControlNeed,
    changes: 'devices',
  }),
  'workflows.grants': spec(WorkflowsGrantsInput, WorkflowsGrantsOutput, { need: 'owner', changes: 'people' }),
  'workflows.payments': spec(WorkflowsPaymentsInput, WorkflowsPaymentsOutput, {
    need: 'owner',
    changes: 'home_records',
  }),
} as const satisfies Record<WorkflowCallName, HomeCallSpec>;
