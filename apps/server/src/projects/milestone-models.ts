/**
 * Who builds each milestone's stages as of now (docs/decisions/projects-place.md): the project's own from its brief,
 * else the own choices of the code project the milestone works in (its own T3 Code project, else the project's), else
 * Settings → Software development. Read where a project copies them onto its milestones.
 */
import type { SoftwareSetup } from '@whombat/core';
import { overridesByT3 } from '../code-projects/settings-overrides';
import type { Db, Tx } from '../db/client';
import type { ProjectMilestone, ProjectRow, StageModels } from '../db/schema/index';
import { milestoneT3Project, stageModelsOf } from './models';

/** Each milestone's stage setups, as `withModels` takes them. */
export async function milestoneModels(
  db: Db | Tx,
  project: Pick<ProjectRow, 'brief' | 'connectionId' | 't3ProjectId' | 'milestones'>,
  setup: SoftwareSetup | null,
): Promise<(m: Pick<ProjectMilestone, 't3ProjectId'>) => StageModels> {
  // Nothing of a code project's applies while software development is off: only the project's own then.
  const overrides = setup
    ? await overridesByT3(db, project.connectionId, [
        project.t3ProjectId,
        ...project.milestones.map((m) => m.t3ProjectId),
      ])
    : new Map();
  return (m) => {
    const t3ProjectId = milestoneT3Project(project, m);
    return stageModelsOf(setup, project.brief, (t3ProjectId && overrides.get(t3ProjectId)) || null);
  };
}
