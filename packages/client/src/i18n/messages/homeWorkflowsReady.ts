import { treeCatalogs } from '../tree';
import { HOME_WORKFLOWS_READY_EN } from './homeWorkflowsReadyEn';
import { HOME_WORKFLOWS_READY_NL } from './homeWorkflowsReadyNl';

/**
 * Climate by room (Home API 2.57) and watering by place (2.58): how warm each room is, which way a floor runs and where a
 * changeover is, each place's water and each program's next start, who moves each valve and how the rehearsal compares
 * with what really happened, the checks on the real equipment, what stands between a rehearsal and real use, and setup by
 * choosing. While it rehearses the words say what Home would do, never that it does it.
 */
export const HOME_WORKFLOWS_READY_WORDS = treeCatalogs(
  'homeWorkflowsReady',
  HOME_WORKFLOWS_READY_EN,
  HOME_WORKFLOWS_READY_NL,
);
