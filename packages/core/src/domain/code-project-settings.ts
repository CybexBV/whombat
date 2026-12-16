/**
 * Which setup a code project's software work runs on (Whombat docs/decisions/archive/projects-place.md): the record's own
 * models (a project's brief, from its interview), then the code project's own choices, then Settings → Software
 * development. Who of them actually builds is decided at launch against what T3 Code runs then: a model gone from T3
 * Code gives way to T3 Code's own choice, a builder that can't run to its fallback, and with neither the work waits for
 * the person. Pure.
 */
import { hasOverrides, type ProjectSoftwareOverrides } from './code-projects.js';
import {
  kindSetupOf,
  repoFinishLine,
  type SoftwareCouncil,
  type SoftwareFinishLine,
  type SoftwareKindSetup,
  type SoftwareSetup,
  softwareSetupProblem,
  type WorkKind,
} from './software.js';

/** Where one kind's setup may come from, the first that has it winning. */
export interface KindSetupSources {
  /** The record's own for this kind (a project's brief, where its interview found it needs something else). */
  own?: SoftwareKindSetup | null;
  /** The code project's own choices. */
  overrides?: ProjectSoftwareOverrides | null;
  /** Settings → Software development; null while it is off. */
  setup: SoftwareSetup | null;
}

/**
 * One kind's setup: the record's own, else the code project's (a kind it left out follows Settings), else Settings'.
 * Null while software development is off and the record has none of its own: the work runs as it would without it.
 */
export function resolveKindSetup(kind: WorkKind, from: KindSetupSources): SoftwareKindSetup | null {
  if (from.own) return from.own;
  if (!from.setup) return null;
  return from.overrides?.kinds[kind] ?? kindSetupOf(from.setup, kind);
}

/** The council a code project sits when nobody names its members: its own, else Settings'. */
export function resolveCouncil(
  setup: SoftwareSetup,
  overrides: ProjectSoftwareOverrides | null | undefined,
): SoftwareCouncil {
  return overrides?.council ?? setup.council;
}

/** How far a code project's change goes when nobody says: its own line, else Settings' line for its repository. */
export function resolveFinishLine(
  setup: SoftwareSetup,
  overrides: ProjectSoftwareOverrides | null | undefined,
  repo: string | null | undefined,
): SoftwareFinishLine | null {
  return overrides?.finishLine ?? repoFinishLine(setup, repo);
}

/**
 * Settings with a code project's own choices over them: the setup every job of that project reads. Its kinds replace
 * Settings' kind by kind, its council Settings' council, and its finish line Settings' line for its repository (with no
 * repository known there is nothing to put it on: `resolveFinishLine` reads it then).
 */
export function withProjectOverrides<S extends SoftwareSetup>(
  setup: S,
  overrides: ProjectSoftwareOverrides | null | undefined,
  repo?: string | null,
): S {
  if (!overrides || !hasOverrides(overrides)) return setup;
  const want = repo?.toLowerCase();
  const finishLines =
    overrides.finishLine && repo
      ? [
          ...setup.rules.finishLines.filter((r) => r.repo.toLowerCase() !== want),
          { repo, finishLine: overrides.finishLine },
        ]
      : setup.rules.finishLines;
  return {
    ...setup,
    kinds: { ...setup.kinds, ...overrides.kinds },
    council: resolveCouncil(setup, overrides),
    rules: { ...setup.rules, finishLines },
  };
}

/** Why a code project's own choices can't be kept, as Settings refuses them: no model twice in one place. */
export function projectOverridesProblem(overrides: ProjectSoftwareOverrides): string | null {
  return softwareSetupProblem({
    kinds: overrides.kinds,
    council: overrides.council ?? { seats: [], rounds: null, target: null },
    rules: { pullFirst: true, fullAccess: true, finishLines: [] },
  });
}
