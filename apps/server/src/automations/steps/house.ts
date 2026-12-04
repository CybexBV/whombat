import { houseStepProblemText, houseStepText } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { automationRuns } from '../../db/schema/index';
import { burrowLocale } from '../../i18n/locale';
import { skipStep, updateStep } from './state';
import type { StepExecution } from './types';

/**
 * Starts a `house` step (a device moved off Home Assistant, switched on or off as the `run_action` step before it did):
 * marks it `running`, so `runExternal` switches the device outside any transaction through House's own action checks
 * (`house-step.ts`). A try switches nothing: the step says so and the run goes on.
 */
export async function executeHouseStep({ ctx, run, idx, base, step }: StepExecution<'house'>): Promise<void> {
  const tx = ctx.tx;
  const locale = await burrowLocale(ctx.services, run.burrowId);
  if (run.test) {
    const line = houseStepProblemText('try', step, locale);
    return skipStep(ctx, run, idx, base, line, { ran: false, text: line, summary: line });
  }
  await updateStep(
    tx,
    run.id,
    idx,
    { ...base, state: 'running', inputSummary: houseStepText(step, locale), output: {} },
    ctx.now,
  );
  await tx
    .update(automationRuns)
    .set({ status: 'running', updatedAt: ctx.now })
    .where(eq(automationRuns.id, run.id));
}
