/**
 * Who builds and reviews a project's stages (docs/decisions/software-development.md): Settings → Software development's
 * kinds of work, with the project's own where the interview found it needs something different. Copied into each
 * milestone not started yet when the person approves the roadmap, and read from there, so a later change in Settings
 * never alters a milestone under way.
 */
import { kindSetupOf, type SoftwareKindSetup, type SoftwareModel, type SoftwareSetup } from '@whombat/core';
import {
  PROJECT_STAGES,
  type ProjectBrief,
  type ProjectMilestone,
  type ProjectStage,
  type StageModels,
} from '../db/schema/index';
import { modelWords } from '../software/choose';

/** Each stage's setup: the project's own where it has one, else Settings'; a stage all Default is left out. */
export function stageModelsOf(
  setup: SoftwareSetup | null,
  brief: Pick<ProjectBrief, 'software'>,
): StageModels {
  const out: StageModels = {};
  for (const stage of PROJECT_STAGES) {
    const own = brief.software?.[stage];
    const k = own ?? (setup ? kindSetupOf(setup, stage) : null);
    if (k && (k.builder || k.reviewers.length || k.fallback)) out[stage] = k;
  }
  return out;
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

/** The copy for the milestones the approval covers: those not started yet; the others keep theirs. */
export function withModels(milestones: readonly ProjectMilestone[], models: StageModels): ProjectMilestone[] {
  return milestones.map((m) => (m.state === 'queued' ? { ...m, software: models } : m));
}
