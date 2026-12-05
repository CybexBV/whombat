/**
 * Software development (Whombat docs/decisions/software.md): the owner's choice, set once, of which AI builds each kind
 * of coding work, at which effort, who reviews it, what stands in when the builder can't run, how a council sits when
 * nobody names one, and the rules every coding job keeps. Every field left out is **Default**: T3 Code's own choice.
 */
import { z } from 'zod';
import { RepoFullName, Timestamp } from './common.js';
import { COUNCIL_MEMBERS_MAX, COUNCIL_ROUNDS_ASKED_MAX, CouncilScore } from './council.js';

/** The kinds of coding work, each with its own builder and reviewers. A project's stages are the first five. */
export const WORK_KINDS = [
  'design',
  'contract',
  'backend',
  'frontend',
  'optimisation',
  'bugfix',
  'research',
] as const;
export const WorkKind = z.enum(WORK_KINDS);
export type WorkKind = z.infer<typeof WorkKind>;

/** The most reviewers one kind of work has. */
export const SOFTWARE_REVIEWERS_MAX = 4;
/** The most repositories with a usual finish line of their own. */
export const SOFTWARE_REPOS_MAX = 40;
/** The most review rounds before a job that needs its reviewers' pass stops and asks the person. */
export const SOFTWARE_REVIEW_ROUNDS = 3;

/**
 * One AI as T3 Code runs it: the provider instance (“codex”, “claudeAgent”), its model and the effort it runs at (one
 * of the model's own values; null: the model's own). The names are what T3 Code called them when it was saved, so the
 * page reads in words while T3 Code can't be asked; anything a client sends there is replaced.
 */
export const SoftwareModel = z.object({
  provider: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(80),
  effort: z.string().trim().min(1).max(20).nullable(),
  providerName: z.string().max(40).nullable().optional(),
  modelLabel: z.string().max(60).nullable().optional(),
});
export type SoftwareModel = z.infer<typeof SoftwareModel>;

/** One kind of work: its builder (null: Default), its read-only reviewers, whether they must agree, and its fallback. */
export const SoftwareKindSetup = z.object({
  builder: SoftwareModel.nullable().default(null),
  reviewers: z.array(SoftwareModel).max(SOFTWARE_REVIEWERS_MAX).default([]),
  /** Work lands only when every reviewer passes it. */
  mustAgree: z.boolean().default(false),
  /** Who builds when the builder can't run now (gone from T3 Code, signed out, over its limit); null: nobody. */
  fallback: SoftwareModel.nullable().default(null),
});
export type SoftwareKindSetup = z.infer<typeof SoftwareKindSetup>;

/**
 * The council when the person doesn't name its members: no seats is T3 Code's own council (its skill's members);
 * rounds and score null are the skill's own.
 */
export const SoftwareCouncil = z.object({
  seats: z
    .array(SoftwareModel)
    .max(COUNCIL_MEMBERS_MAX)
    .refine((s) => s.length !== 1, 'A council has two members at least.')
    .default([]),
  rounds: z.number().int().min(1).max(COUNCIL_ROUNDS_ASKED_MAX).nullable().default(null),
  target: CouncilScore.nullable().default(null),
});
export type SoftwareCouncil = z.infer<typeof SoftwareCouncil>;

/** How far a job goes by default: a pull request, landed on main, or landed and on Beta. */
export const SoftwareFinishLine = z.enum(['pr', 'landed', 'beta']);
export type SoftwareFinishLine = z.infer<typeof SoftwareFinishLine>;

/** The rules every coding job keeps. */
export const SoftwareRules = z.object({
  /** Every job starts from the latest code: it pulls the default branch first. */
  pullFirst: z.boolean().default(true),
  /** Every job runs with full access, look-only jobs too. */
  fullAccess: z.boolean().default(true),
  /** The usual finish line per repository; a repository not listed has none (the job's own words decide). */
  finishLines: z
    .array(z.object({ repo: RepoFullName, finishLine: SoftwareFinishLine }))
    .max(SOFTWARE_REPOS_MAX)
    .default([]),
});
export type SoftwareRules = z.infer<typeof SoftwareRules>;

/** Everything on the page but the switches. A kind left out is all Default. */
export const SoftwareSetup = z.object({
  kinds: z.partialRecord(WorkKind, SoftwareKindSetup).default({}),
  council: SoftwareCouncil.default({ seats: [], rounds: null, target: null }),
  rules: SoftwareRules.default({ pullFirst: true, fullAccess: true, finishLines: [] }),
});
export type SoftwareSetup = z.infer<typeof SoftwareSetup>;
export type SoftwareSetupInput = z.input<typeof SoftwareSetup>;

/** The setup as it is kept, with when it last changed (null: never). */
export const SoftwareSetupSaved = SoftwareSetup.extend({ updatedAt: Timestamp.nullable() });
export type SoftwareSetupSaved = z.infer<typeof SoftwareSetupSaved>;

/** All Default. */
export function defaultSoftwareSetup(): SoftwareSetup {
  return SoftwareSetup.parse({});
}

/** One kind's setup, Default where it was never set. */
export function kindSetupOf(setup: SoftwareSetup, kind: WorkKind): SoftwareKindSetup {
  return setup.kinds[kind] ?? SoftwareKindSetup.parse({});
}

/** Whether software development is on (default: off). */
export function softwareOn(burrow: { software?: boolean | null } | null | undefined): boolean {
  return burrow?.software === true;
}

/** The usual finish line of a repository (case doesn't matter), or null. */
export function repoFinishLine(
  setup: SoftwareSetup,
  repo: string | null | undefined,
): SoftwareFinishLine | null {
  if (!repo) return null;
  const want = repo.toLowerCase();
  return setup.rules.finishLines.find((r) => r.repo.toLowerCase() === want)?.finishLine ?? null;
}

/** Why a setup can't be kept, or null: no model twice among one kind's reviewers, no repository listed twice. */
export function softwareSetupProblem(setup: SoftwareSetup): string | null {
  for (const kind of WORK_KINDS) {
    const k = setup.kinds[kind];
    if (!k) continue;
    const keys = k.reviewers.map((r) => `${r.provider}\n${r.model}`);
    if (new Set(keys).size !== keys.length) return 'The same model reviews one kind of work twice.';
  }
  const repos = setup.rules.finishLines.map((r) => r.repo.toLowerCase());
  if (new Set(repos).size !== repos.length) return 'A repository is listed twice.';
  const seats = setup.council.seats.map((s) => `${s.provider}\n${s.model}`);
  if (new Set(seats).size !== seats.length) return 'The same model sits on the council twice.';
  return null;
}
