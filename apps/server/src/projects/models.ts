/**
 * Who builds and reviews a project's stages (docs/decisions/software-development.md): the project's own where the
 * interview found it needs something different, else the code project's own choices for the T3 Code project a milestone
 * works in (docs/decisions/projects-place.md), else Settings → Software development's kinds of work. Copied into each
 * milestone not started yet when the person approves the roadmap, and read from there, so a later change in Settings
 * never alters a milestone under way.
 */
import {
  type ProjectSoftwareOverrides,
  resolveKindSetup,
  type SoftwareKindSetup,
  type SoftwareModel,
  type SoftwareSetup,
} from '@whombat/core';
import {
  PROJECT_STAGES,
  type ProjectBrief,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  type StageModels,
} from '../db/schema/index';
import { modelWords } from '../software/choose';

/**
 * Each stage's setup: the project's own where it has one, else the code project's, else Settings'; a stage all Default
 * is left out.
 */
export function stageModelsOf(
  setup: SoftwareSetup | null,
  brief: Pick<ProjectBrief, 'software'>,
  /** The own choices of the code project the milestone works in; null: it has none, or none is known. */
  overrides: ProjectSoftwareOverrides | null = null,
): StageModels {
  const out: StageModels = {};
  for (const stage of PROJECT_STAGES) {
    const k = resolveKindSetup(stage, { own: brief.software?.[stage], overrides, setup });
    if (k && (k.builder || k.reviewers.length || k.fallback)) out[stage] = k;
  }
  return out;
}

/** The T3 Code project a milestone works in: its own, else the project's. */
export function milestoneT3Project(
  project: Pick<ProjectRow, 't3ProjectId'>,
  m: Pick<ProjectMilestone, 't3ProjectId'>,
): string | null {
  return m.t3ProjectId ?? project.t3ProjectId ?? null;
}

/** A milestone's copy for a stage, all Default when it has none. */
export function stageSetup(m: Pick<ProjectMilestone, 'software'>, stage: ProjectStage): SoftwareKindSetup {
  return m.software?.[stage] ?? { builder: null, reviewers: [], mustAgree: false, fallback: null };
}

const modelKey = (m: SoftwareModel | null) => (m ? [m.provider, m.model, m.effort] : null);

/** Whether two stages of a milestone use the same configured builder (or both use T3 Code's default). Pure. */
export function sameBuilder(
  m: Pick<ProjectMilestone, 'software'>,
  a: ProjectStage,
  b: ProjectStage,
): boolean {
  return (
    JSON.stringify(modelKey(stageSetup(m, a).builder)) === JSON.stringify(modelKey(stageSetup(m, b).builder))
  );
}

/**
 * The project's own models in one fixed order, for the roadmap's fingerprint: the database keeps an object's keys in
 * an order of its own. Null when it has none, so a roadmap from before keeps its fingerprint.
 */
export function ownModelsKey(brief: Pick<ProjectBrief, 'software'>): unknown {
  const own = brief.software;
  if (!own || !Object.keys(own).length) return null;
  return PROJECT_STAGES.flatMap((stage) => {
    const k = own[stage];
    return k
      ? [[stage, modelKey(k.builder), k.reviewers.map(modelKey), k.mustAgree, modelKey(k.fallback)]]
      : [];
  });
}

/** Who builds each stage in a line, for the project's summary: what differs from T3 Code's own choice. */
export function stageModelsLine(models: StageModels): string | null {
  const parts = PROJECT_STAGES.flatMap((stage) => {
    const k = models[stage];
    if (!k) return [];
    const builder = k.builder ? modelWords(k.builder) : 'Default';
    const reviewers = k.reviewers.length
      ? `, reviewed by ${k.reviewers.map(modelWords).join(' and ')}${k.mustAgree ? ' (must agree)' : ''}`
      : '';
    return [`${stage} ${builder}${reviewers}`];
  });
  return parts.length ? parts.join('; ') : null;
}

/**
 * The copy for the milestones the approval covers: those not started yet; the others keep theirs. Per milestone when
 * its steps work in T3 Code projects with choices of their own.
 */
export function withModels(
  milestones: readonly ProjectMilestone[],
  models: StageModels | ((m: ProjectMilestone) => StageModels),
): ProjectMilestone[] {
  return milestones.map((m) =>
    m.state === 'queued' ? { ...m, software: typeof models === 'function' ? models(m) : models } : m,
  );
}
