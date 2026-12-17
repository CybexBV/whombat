import { treeCatalogs } from '../tree';
import { HOME_WORKFLOWS_EN } from './homeWorkflowsEn';
import { HOME_WORKFLOWS_NL } from './homeWorkflowsNl';

/**
 * Climate, water and charging on a Home box (Home API 2.33, `docs/contracts/home-workflows.md`): each family's state,
 * gaps with their repair and who makes it, inputs, interlocks, holds and what a step would have sent, all on simulated
 * equipment; the owner's draft one typed item at a time with its dry run, a save that is always switched off with its
 * undo, and starting the rehearsal of what was checked; the controls each person may use; the owner's grants of one
 * item's controls to a member; and a charger's payment requests, which Home never pays.
 */
export const HOME_WORKFLOWS_WORDS = treeCatalogs('homeWorkflows', HOME_WORKFLOWS_EN, HOME_WORKFLOWS_NL);
