/**
 * The effect of a `house` step: switches a device in House on or off as the automation's publisher, through the same
 * `house.act` commit a tap in House makes (its owner check, the device's source now, the action record and its audit).
 * Switching on or off comes out the same done twice, so a step a crashed process left running is simply done again.
 */
import {
  type AutomationStep,
  type HouseActionErrorCode,
  type HouseStepProblem,
  houseStepDoneText,
  houseStepProblemText,
  type JsonObject,
} from '@whombat/core';
import { burrowLocale } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import { publisherCheck } from './authority';
import type { LeasedRun } from './engine/step-ops';
import type { AutomationStepRow } from './store';

type HouseStep = Extract<AutomationStep, { kind: 'house' }>;

/** What a refused or failed `house.act` means for the step's line. */
export function houseStepProblemOf(code: string | null | undefined): HouseStepProblem {
  switch (code) {
    case 'not_found':
      return 'gone';
    case 'owner_only':
      return 'owner_only';
    case 'not_answering':
    case 'not_reached':
    case 'unavailable':
    case 'source_changed':
      return 'not_answering';
    case 'not_confirmed':
      return 'not_confirmed';
    default:
      return 'failed';
  }
}

function codeOf(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const details = err.extra.details as { code?: unknown } | undefined;
  if (typeof details?.code === 'string') return details.code;
  return err.code === 'not_found' ? 'not_found' : null;
}

/** How a house step's end is committed: done, or not done for a reason (failed or skipped, by its `onError`). */
async function houseStepSettler(lease: LeasedRun, row: AutomationStepRow, step: HouseStep) {
  const locale = await burrowLocale(lease.services, lease.run.burrowId);
  const settle = (state: 'succeeded' | 'skipped' | 'failed', line: string, extra: JsonObject = {}) =>
    lease.commit({
      op: 'settle',
      idx: row.idx,
      state,
      ...(state === 'succeeded' ? {} : { error: line.slice(0, 1000) }),
      output: { ran: state === 'succeeded', text: line.slice(0, 500), summary: line.slice(0, 500), ...extra },
      from: ['running'],
    });
  // `continue` (the default): the run goes on without it, as a `run_action` step that could skip did.
  const notDone = (problem: HouseStepProblem, extra?: JsonObject) =>
    settle(
      step.step.onError === 'stop' ? 'failed' : 'skipped',
      houseStepProblemText(problem, step, locale),
      extra,
    );
  return { locale, settle, notDone };
}

/** A house step found running after a restart: it may have switched already, so it isn't sent again. */
export async function recoverHouseStep(
  lease: LeasedRun,
  row: AutomationStepRow,
  step: HouseStep,
): Promise<void> {
  const { notDone } = await houseStepSettler(lease, row, step);
  await notDone('not_confirmed');
}

export async function runHouseStep(lease: LeasedRun, row: AutomationStepRow, step: HouseStep): Promise<void> {
  const { services, run } = lease;
  const { locale, settle, notDone } = await houseStepSettler(lease, row, step);

  const who = await publisherCheck(services.db, run.burrowId, run.publishedById);
  if (!who.ok)
    return void (await lease.commit({
      op: 'settle',
      idx: row.idx,
      state: 'blocked',
      error: who.reason,
      from: ['running'],
    }));
  const command = step.step.command;
  if (command.kind !== 'turn_on' && command.kind !== 'turn_off') return void (await notDone('failed'));

  // Loaded here: House's commands reach the automations' modules, so a static import would be a cycle.
  const { houseAct } = await import('../house/commands-actions');
  let result: { actionId: string; outcome: string; errorCode?: HouseActionErrorCode | null } | null = null;
  try {
    const res = await services.pipeline.commit(
      houseAct,
      { deviceId: step.step.deviceId, capabilityId: step.step.capabilityId, action: command },
      { burrowId: run.burrowId, actorId: run.publishedById },
    );
    if (res.status === 'ok') result = res.result;
  } catch (err) {
    return void (await notDone(houseStepProblemOf(codeOf(err))));
  }
  if (!result) return void (await notDone('failed'));
  if (result.outcome === 'done')
    return void (await settle('succeeded', houseStepDoneText(step, locale), { actionId: result.actionId }));
  await notDone(result.outcome === 'not_confirmed' ? 'not_confirmed' : houseStepProblemOf(result.errorCode), {
    actionId: result.actionId,
  });
}
