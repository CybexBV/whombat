/**
 * Settings → Software development (docs/decisions/software.md): the setup as kept on the burrow, read for the page and
 * for every coding job, and what T3 Code can run of it now.
 */
import { createHash } from 'node:crypto';
import {
  type CouncilProviderOption,
  canonicalJson,
  defaultSoftwareSetup,
  type SoftwareModel,
  type SoftwareModelPlace,
  SoftwareSetup,
  type SoftwareSetupSaved,
  softwareOn,
  WORK_KINDS,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { burrows } from '../db/schema/index';

/** The setup kept on a burrow, Default where nothing (or nothing readable) was kept. */
export function softwareSetupOf(row: { softwareSetup?: SoftwareSetupSaved | null }): SoftwareSetupSaved {
  const kept = row.softwareSetup;
  if (!kept) return { ...defaultSoftwareSetup(), updatedAt: null };
  const parsed = SoftwareSetup.safeParse(kept);
  return parsed.success
    ? { ...parsed.data, updatedAt: kept.updatedAt ?? null }
    : { ...defaultSoftwareSetup(), updatedAt: null };
}

/** Whether software development is on, and its setup; null when the burrow is gone. */
export async function loadSoftware(
  db: Db | Tx,
  burrowId: string,
): Promise<{ on: boolean; projects: boolean; setup: SoftwareSetupSaved } | null> {
  const [row] = await db
    .select({ software: burrows.software, projects: burrows.projects, softwareSetup: burrows.softwareSetup })
    .from(burrows)
    .where(eq(burrows.id, burrowId))
    .limit(1);
  if (!row) return null;
  return { on: softwareOn(row), projects: row.projects === true, setup: softwareSetupOf(row) };
}

/** Whether T3 Code runs this model now, at this effort (null: the model's own). */
export function modelRuns(options: readonly CouncilProviderOption[], m: SoftwareModel): boolean {
  const model = options.find((p) => p.id === m.provider)?.models.find((x) => x.id === m.model);
  if (!model) return false;
  return m.effort === null || model.efforts.includes(m.effort);
}

/** Every model the setup names, with where it sits. */
export function modelsOf(setup: SoftwareSetup): { place: SoftwareModelPlace; model: SoftwareModel }[] {
  const out: { place: SoftwareModelPlace; model: SoftwareModel }[] = [];
  for (const kind of WORK_KINDS) {
    const k = setup.kinds[kind];
    if (!k) continue;
    if (k.builder) out.push({ place: { where: 'builder', kind }, model: k.builder });
    k.reviewers.forEach((model, index) => {
      out.push({ place: { where: 'reviewer', kind, index }, model });
    });
    if (k.fallback) out.push({ place: { where: 'fallback', kind }, model: k.fallback });
  }
  setup.council.seats.forEach((model, index) => {
    out.push({ place: { where: 'council', index }, model });
  });
  return out;
}

/** The saved models T3 Code can't run now (none when it can't be asked: that is said apart). */
export function missingModels(
  setup: SoftwareSetup,
  options: readonly CouncilProviderOption[] | null,
): SoftwareModelPlace[] {
  if (!options) return [];
  return modelsOf(setup)
    .filter((m) => !modelRuns(options, m.model))
    .map((m) => m.place);
}

/** Each model's names as T3 Code gives them now, else as they were kept: the page reads in words without it. */
export function namedSetup(
  setup: SoftwareSetup,
  options: readonly CouncilProviderOption[] | null,
  before: SoftwareSetup,
): SoftwareSetup {
  const kept = modelsOf(before).map((m) => m.model);
  const name = (m: SoftwareModel): SoftwareModel => {
    const p = options?.find((o) => o.id === m.provider);
    const model = p?.models.find((x) => x.id === m.model);
    const old = kept.find((k) => k.provider === m.provider && k.model === m.model);
    return {
      provider: m.provider,
      model: m.model,
      effort: m.effort,
      providerName: p?.name ?? old?.providerName ?? null,
      modelLabel: model?.label ?? old?.modelLabel ?? null,
    };
  };
  const named = (m: SoftwareModel | null) => (m ? name(m) : null);
  return {
    kinds: Object.fromEntries(
      Object.entries(setup.kinds).map(([kind, k]) => [
        kind,
        { ...k, builder: named(k.builder), fallback: named(k.fallback), reviewers: k.reviewers.map(name) },
      ]),
    ),
    council: { ...setup.council, seats: setup.council.seats.map(name) },
    rules: setup.rules,
  };
}

/** Includes the save time and content so a restore or two saves in one tick invalidate a preview. */
export function setupHash(setup: SoftwareSetupSaved): string {
  return createHash('sha256').update(canonicalJson(setup)).digest('hex');
}
