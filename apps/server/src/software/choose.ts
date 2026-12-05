/**
 * Which AI does a coding job (docs/decisions/software-development.md): the builder Settings → Software development
 * names for its kind of work, checked against what T3 Code runs now. Pure but for `softwareFor`, which reads the switch,
 * the setup and T3 Code's providers.
 *
 * - Nothing set: Default, T3 Code's own choice.
 * - The builder runs: it builds, at its effort (a model that no longer takes that effort runs at its own).
 * - The builder's model is gone from T3 Code: Default, and the job says so.
 * - The builder's company can't run now (switched off, signed out, over its limit): its fallback builds when that runs;
 *   with none, the job waits and the person is asked.
 */
import {
  kindSetupOf,
  type SoftwareModel,
  type SoftwareSetup,
  type SoftwareSetupSaved,
  type WorkKind,
} from '@whombat/core';
import { chosenAi, modelLabel, providersOf, type T3Provider } from '../council/members';
import { councilConnection } from '../council/run';
import type { Services } from '../services';
import { rarelyRead } from '../things/kinds/business/common';
import { callT3 } from '../things/kinds/business/t3code';
import { list, rec, str } from '../things/words';
import { loadSoftware } from './setup';

/** The AI as a T3 Code launch takes it. */
export interface ModelSelection {
  instanceId: string;
  model: string;
  options: { id: string; value: string | boolean }[];
}

/** What T3 Code runs now: the providers that can run, and the ones it has that can't (switched off, signed out). */
export interface T3Caps {
  providers: T3Provider[];
  blocked: ReadonlySet<string>;
}

export type BuilderChoice =
  /** T3 Code's own choice: nothing was set, the saved model is gone, or T3 Code can't be asked. */
  | { use: 'default'; why: 'unset' | 'gone' | 'unknown'; saved: SoftwareModel | null }
  | {
      use: 'model';
      selection: ModelSelection;
      /** “GPT 6.2 Sol at max”. */
      label: string;
      /** The builder couldn't run, so its fallback builds. */
      fellBack: boolean;
      /** The builder that couldn't run, when `fellBack`. */
      builder: SoftwareModel | null;
      /** The saved effort isn't one the model takes now: it runs at its own. */
      effortDropped: boolean;
    }
  /** The builder can't run and nothing stands in: the job waits for the person. */
  | { use: 'wait'; builder: SoftwareModel };

/** A saved model's words: its name as T3 Code gave it, and its effort. */
export function modelWords(m: SoftwareModel): string {
  const name = m.modelLabel ?? modelLabel({ id: m.model, label: null });
  return m.effort ? `${name} at ${m.effort}` : name;
}

/** Whether a saved model runs now, is gone from T3 Code, or its company can't run now. */
function stateOf(caps: T3Caps, m: SoftwareModel): 'runs' | 'gone' | 'blocked' {
  const p = caps.providers.find((x) => x.instanceId === m.provider);
  if (!p) return caps.blocked.has(m.provider) ? 'blocked' : 'gone';
  return p.models.some((x) => x.id === m.model) ? 'runs' : 'gone';
}

/** A model that runs, as a launch takes it; its effort dropped when the model no longer takes it. */
function selectionOf(
  caps: T3Caps,
  m: SoftwareModel,
): { selection: ModelSelection; label: string; effortDropped: boolean } | null {
  const exact = chosenAi(caps.providers, {
    provider: m.provider,
    model: m.model,
    effort: m.effort,
    fast: null,
  });
  const ai =
    exact ?? chosenAi(caps.providers, { provider: m.provider, model: m.model, effort: null, fast: null });
  if (!ai) return null;
  const effort = exact ? m.effort : null;
  return {
    selection: { instanceId: ai.provider, model: ai.model, options: ai.options },
    label: effort ? `${ai.modelLabel} at ${effort}` : ai.modelLabel,
    effortDropped: !exact,
  };
}

/** Who builds a model's job now, as Settings says and T3 Code runs. */
export function chooseModel(
  builder: SoftwareModel | null,
  fallback: SoftwareModel | null,
  caps: T3Caps | null,
): BuilderChoice {
  if (!builder) return { use: 'default', why: 'unset', saved: null };
  if (!caps) return { use: 'default', why: 'unknown', saved: builder };
  const state = stateOf(caps, builder);
  if (state === 'gone') return { use: 'default', why: 'gone', saved: builder };
  if (state === 'runs') {
    const picked = selectionOf(caps, builder);
    if (picked) return { use: 'model', ...picked, fellBack: false, builder: null };
  }
  if (fallback && stateOf(caps, fallback) === 'runs') {
    const picked = selectionOf(caps, fallback);
    if (picked) return { use: 'model', ...picked, fellBack: true, builder };
  }
  return { use: 'wait', builder };
}

/** Who builds a kind of work now. */
export function chooseBuilder(setup: SoftwareSetup, kind: WorkKind, caps: T3Caps | null): BuilderChoice {
  const k = kindSetupOf(setup, kind);
  return chooseModel(k.builder, k.fallback, caps);
}

/** A reviewer's AI now: its model at its effort, Default when it is gone or can't run (a review never waits). */
export function chooseReviewer(m: SoftwareModel, caps: T3Caps | null): BuilderChoice {
  const choice = chooseModel(m, null, caps);
  return choice.use === 'wait' ? { use: 'default', why: 'gone', saved: m } : choice;
}

/** The company ids T3 Code has but can't run now. */
export function blockedOf(body: unknown): Set<string> {
  return new Set(
    list(rec(body).providers)
      .map(rec)
      .filter((p) => list(p.constraints).length > 0)
      .flatMap((p) => {
        const id = str(p.providerInstanceId);
        return id ? [id] : [];
      }),
  );
}

/** What T3 Code runs now, read at most every few minutes (shared with the council's read); null: it can't be asked. */
export async function t3Caps(services: Services, burrowId: string): Promise<T3Caps | null> {
  const connection = await councilConnection(services.db, burrowId);
  if (!connection) return null;
  const body = await rarelyRead(
    services,
    `t3code-caps:${connection.id}`,
    connection,
    () => callT3(services, connection, 'orchestrator_capabilities', {}),
    { optional: true },
  );
  return body ? { providers: providersOf(body), blocked: blockedOf(body) } : null;
}

/** Software development's setup when it is on, else null: every job then runs as before it. */
export async function softwareFor(services: Services, burrowId: string): Promise<SoftwareSetupSaved | null> {
  const s = await loadSoftware(services.db, burrowId);
  return s?.on ? s.setup : null;
}

/** The line a job's thread or the agent reads about who builds, or null when Default was simply left. */
export function choiceLine(kind: WorkKind, choice: BuilderChoice): string | null {
  const what = KIND_WORDS[kind];
  switch (choice.use) {
    case 'model':
      return choice.fellBack && choice.builder
        ? `${modelWords(choice.builder)} can’t run in T3 Code now, so its fallback ${choice.label} builds this ${what} job.`
        : `${choice.label} builds this ${what} job${choice.effortDropped ? ' (at its own effort: it no longer takes the one set)' : ''}.`;
    case 'default':
      return choice.why === 'gone' && choice.saved
        ? `${modelWords(choice.saved)} is no longer in T3 Code, so T3 Code’s own choice builds this ${what} job.`
        : null;
    case 'wait':
      return `${modelWords(choice.builder)}, the ${what} builder, can’t run in T3 Code now and has no fallback.`;
  }
}

/** Each kind of work in a few words, for lines the agent and threads read. */
export const KIND_WORDS: Record<WorkKind, string> = {
  design: 'design',
  contract: 'contract',
  backend: 'backend',
  frontend: 'frontend',
  optimisation: 'optimisation',
  bugfix: 'bug fix',
  research: 'look and research',
};
