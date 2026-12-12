import { join } from 'node:path';
import { type HermesHomeContext, HermesHomeError } from './context';
import { builtinStep } from './skill-builtins';
import { hubStep } from './skill-hub';

export type HermesSkillsStep =
  | 'sync'
  | 'builtins'
  | 'diff'
  | 'reset'
  | 'hub-search'
  | 'hub-inspect'
  | 'hub-install'
  | 'hub-uninstall'
  | 'hub-check'
  | 'hub-update'
  | 'scan';

/** Runs one step: its answer, or a `HermesHomeError` with the step's own code. */
export type HermesSkillsSteps = (step: HermesSkillsStep, input: Record<string, unknown>) => Promise<unknown>;

export function catalogSteps(ctx: HermesHomeContext): HermesSkillsSteps {
  return async (step, input) => {
    const catalog = ctx.env.WHOMBAT_SKILL_CATALOG;
    if (!catalog) throw new HermesHomeError('unavailable', 'The skill catalog isn’t installed.');
    if (step.startsWith('hub-')) return hubStep(ctx, step, input, join(catalog, 'optional-skills'));
    return builtinStep(ctx.skillsDir, catalog, step, input.name);
  };
}
