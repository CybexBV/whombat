/**
 * Settings → Software development, the pure part: the model and effort lists a picker shows (grouped by T3 Code's
 * providers, “Default” first), a saved model T3 Code can't run now, how a kind of work reads in one line, and the setup's
 * edits. Null, empty or absent anywhere is Default: T3 Code's own choice.
 */
import { effortWord } from '@whombat/client';
import type {
  CouncilProviderOption,
  SoftwareFinishLine,
  SoftwareKindSetup,
  SoftwareModel,
  SoftwareSetup,
  WorkKind,
} from '@whombat/core';
import { COUNCIL_ROUNDS_ASKED_MAX } from '@whombat/core';
import type { SoftwareModelPlace } from '@whombat/core/contracts';

/** A model's key in a picker: its provider and model id. */
export const modelKey = (m: Pick<SoftwareModel, 'provider' | 'model'>) => `${m.provider}\n${m.model}`;

export interface ModelChoice {
  value: string;
  label: string;
  /** Saved, but T3 Code doesn't list it now. */
  missing?: boolean;
  /** Picked elsewhere in the same list (another reviewer, another seat). */
  taken?: boolean;
}

export interface ModelGroup {
  provider: string;
  choices: ModelChoice[];
}

/**
 * The models to pick from, by provider: T3 Code's own, and the one saved here when T3 Code doesn't list it now (in its
 * provider's group, marked). `taken`: models another row of the same list has.
 */
export function modelGroups(
  options: readonly CouncilProviderOption[],
  saved: SoftwareModel | null,
  taken: readonly string[] = [],
): ModelGroup[] {
  const groups: ModelGroup[] = options.map((p) => ({
    provider: p.name,
    choices: p.models.map((m) => {
      const value = modelKey({ provider: p.id, model: m.id });
      return taken.includes(value) ? { value, label: m.label, taken: true } : { value, label: m.label };
    }),
  }));
  if (saved && !groups.some((g) => g.choices.some((c) => c.value === modelKey(saved)))) {
    const name = options.find((p) => p.id === saved.provider)?.name ?? saved.providerName ?? saved.provider;
    const choice = { value: modelKey(saved), label: saved.modelLabel ?? saved.model, missing: true };
    const group = groups.find((g) => g.provider === name);
    if (group) group.choices.push(choice);
    else groups.push({ provider: name, choices: [choice] });
  }
  return groups;
}

/** The model a picker's value names, with T3 Code's names for it; its effort starts at the model's own. */
export function pickModel(
  options: readonly CouncilProviderOption[],
  value: string,
  keep?: SoftwareModel | null,
): SoftwareModel | null {
  if (keep && modelKey(keep) === value) return keep;
  const [providerId, modelId] = value.split('\n');
  const provider = options.find((p) => p.id === providerId);
  const model = provider?.models.find((m) => m.id === modelId);
  if (!provider || !model) return null;
  return {
    provider: provider.id,
    model: model.id,
    effort: null,
    providerName: provider.name,
    modelLabel: model.label,
  };
}

export interface EffortChoice {
  /** '' is Default: the model's own effort. */
  value: string;
  label: string;
  missing?: boolean;
}

/**
 * The efforts a model takes, “Default (High)” first (the model's own); a saved effort the model no longer takes is kept,
 * marked. Empty when the model has no efforts, or T3 Code doesn't list it now and none was saved.
 */
export function effortChoices(
  options: readonly CouncilProviderOption[],
  m: SoftwareModel,
  defaultWord: (effort: string | null) => string,
): EffortChoice[] {
  const model = options.find((p) => p.id === m.provider)?.models.find((x) => x.id === m.model);
  const efforts = model?.efforts ?? [];
  if (efforts.length === 0 && !m.effort) return [];
  const list: EffortChoice[] = [
    { value: '', label: defaultWord(effortWord(model?.defaultEffort ?? null)) },
    ...efforts.map((e) => ({ value: e, label: effortWord(e) ?? e })),
  ];
  if (m.effort && !efforts.includes(m.effort))
    list.push({ value: m.effort, label: effortWord(m.effort) ?? m.effort, missing: true });
  return list;
}

/** “Claude Opus 5.5 · High”: T3 Code's names now, else those kept when it was saved, else its ids. */
export function modelLine(m: SoftwareModel, options: readonly CouncilProviderOption[] | null): string {
  const model = options?.find((p) => p.id === m.provider)?.models.find((x) => x.id === m.model);
  const name = model?.label ?? m.modelLabel ?? m.model;
  const effort = effortWord(m.effort);
  return effort ? `${name} · ${effort}` : name;
}

/** The provider's name for a model: T3 Code's now, else the one kept. */
export function providerName(m: SoftwareModel, options: readonly CouncilProviderOption[] | null): string {
  return options?.find((p) => p.id === m.provider)?.name ?? m.providerName ?? m.provider;
}

/** A model with its effort: what `missing` marks, so a mark follows the model when rows move. */
export const missingKey = (m: SoftwareModel) => `${m.provider}\n${m.model}\n${m.effort ?? ''}`;

/** The saved models the server says T3 Code can't run now (jobs take Default for them), by `missingKey`. */
export function missingModels(setup: SoftwareSetup, missing: readonly SoftwareModelPlace[]): Set<string> {
  const keys = new Set<string>();
  for (const place of missing) {
    const model =
      place.where === 'council'
        ? setup.council.seats[place.index]
        : place.where === 'reviewer'
          ? setup.kinds[place.kind]?.reviewers[place.index]
          : setup.kinds[place.kind]?.[place.where];
    if (model) keys.add(missingKey(model));
  }
  return keys;
}

/** Whether a model on the page is one of those. */
export const isMissing = (missing: ReadonlySet<string>, m: SoftwareModel | null | undefined) =>
  !!m && missing.has(missingKey(m));

export const EMPTY_KIND: SoftwareKindSetup = {
  builder: null,
  reviewers: [],
  mustAgree: false,
  fallback: null,
};

/** A kind with nothing chosen: it reads as one “Default” row. */
export function kindIsDefault(k: SoftwareKindSetup | undefined): boolean {
  return !k || (k.builder === null && k.reviewers.length === 0 && k.fallback === null && !k.mustAgree);
}

/** The setup with one kind changed; a kind back to all Default is left out, as the server keeps it. */
export function withKind(
  setup: SoftwareSetup,
  kind: WorkKind,
  update: (k: SoftwareKindSetup) => SoftwareKindSetup,
): SoftwareSetup {
  const next = update(setup.kinds[kind] ?? EMPTY_KIND);
  // Must agree means nothing without reviewers.
  const k = next.reviewers.length === 0 && next.mustAgree ? { ...next, mustAgree: false } : next;
  const kinds = { ...setup.kinds };
  if (kindIsDefault(k)) delete kinds[kind];
  else kinds[kind] = k;
  return { ...setup, kinds };
}

/** The first model of `options` not in `taken`, preferring a provider none of `taken` has. */
export function nextModel(
  options: readonly CouncilProviderOption[],
  taken: readonly SoftwareModel[],
): SoftwareModel | null {
  const keys = taken.map(modelKey);
  const providers = new Set(taken.map((t) => t.provider));
  const free = options.flatMap((p) =>
    p.models.filter((m) => !keys.includes(modelKey({ provider: p.id, model: m.id }))).map((m) => ({ p, m })),
  );
  const pick = free.find((f) => !providers.has(f.p.id)) ?? free[0];
  return pick
    ? {
        provider: pick.p.id,
        model: pick.m.id,
        effort: null,
        providerName: pick.p.name,
        modelLabel: pick.m.label,
      }
    : null;
}

/** A council's stop scores: 0 to 10 by halves. */
export const STOP_SCORES: readonly number[] = Array.from({ length: 21 }, (_, i) => i / 2);
/** A council's most rounds: 1 to 5, as many as its card shows. */
export const COUNCIL_ROUNDS: readonly number[] = Array.from(
  { length: COUNCIL_ROUNDS_ASKED_MAX },
  (_, i) => i + 1,
);

/** A repository as T3 Code names it: owner/name. */
export const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The setup with a finish line added for the first repository not listed yet (or an empty row). */
export function withFinishLineAdded(setup: SoftwareSetup, repos: readonly string[]): SoftwareSetup {
  const listed = setup.rules.finishLines.map((r) => r.repo.toLowerCase());
  const repo = repos.find((r) => !listed.includes(r.toLowerCase())) ?? '';
  const line: { repo: string; finishLine: SoftwareFinishLine } = { repo, finishLine: 'pr' };
  return { ...setup, rules: { ...setup.rules, finishLines: [...setup.rules.finishLines, line] } };
}

/** Why the setup can't be saved yet, as a key of the page's words; null when it can. */
export function setupProblem(setup: SoftwareSetup): 'badRepo' | 'repoTwice' | null {
  const repos = setup.rules.finishLines.map((r) => r.repo.trim());
  if (repos.some((r) => !REPO_PATTERN.test(r))) return 'badRepo';
  const folded = repos.map((r) => r.toLowerCase());
  if (new Set(folded).size !== folded.length) return 'repoTwice';
  return null;
}

/** The setup as it is sent: repositories trimmed. */
export function setupBody(setup: SoftwareSetup): SoftwareSetup {
  return {
    ...setup,
    rules: {
      ...setup.rules,
      finishLines: setup.rules.finishLines.map((r) => ({ ...r, repo: r.repo.trim() })),
    },
  };
}
