/**
 * The T3 Code connection Whombat hands work to and what it can run: the connection at Manage, its providers and models
 * from `orchestrator_capabilities`, and a person's choice of model, effort and fast tier checked against them. Used by
 * `/code` and the prompts, the job card's AI menu and every part that starts work in T3 Code.
 */
import type { CouncilProviderOption, CouncilSetupResponse } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { list, rec, str } from '../things/words';
import { capabilities, type WantedModel } from './capabilities';

/** The T3 Code connection Whombat hands work to: the first one at Manage that works now. */
export async function managedT3Connection(
  db: Db | Tx,
  burrowId: string,
): Promise<CatalogConnectionRow | null> {
  const [row] = await db
    .select()
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.burrowId, burrowId),
        eq(catalogConnections.catalogId, 't3code'),
        eq(catalogConnections.status, 'active'),
        eq(catalogConnections.access, 'manage'),
      ),
    )
    .limit(1);
  return (row as CatalogConnectionRow | undefined) ?? null;
}

/** A provider T3 Code can run now, with its models in its order. */
export interface T3Provider {
  instanceId: string;
  name: string;
  models: {
    id: string;
    label: string | null;
    options: { id: string; values: (string | boolean)[]; default: string | boolean | null }[];
  }[];
}

/**
 * Whether an option is how hard a model thinks: Codex's `reasoningEffort`, Claude's and Muse's `effort`, Antigravity's
 * `thought_level`.
 */
export const isEffortOption = (id: string) => /effort|thought_level/i.test(id);

/** The providers T3 Code can run now: no constraint (switched off, not signed in, not installed) and some models. */
export function providersOf(body: unknown): T3Provider[] {
  return list(rec(body).providers)
    .map(rec)
    .flatMap((p): T3Provider[] => {
      const instanceId = str(p.providerInstanceId);
      if (!instanceId || instanceId.length > 40) return [];
      if (list(p.constraints).length) return [];
      const models = list(p.models)
        .map(rec)
        .flatMap((m) => {
          const id = str(m.id);
          if (!id || id.length > 80) return [];
          const options = list(m.options)
            .map(rec)
            .flatMap((o) => {
              const oid = str(o.id);
              const values = list(o.values).filter(
                (v): v is string | boolean => typeof v === 'string' || typeof v === 'boolean',
              );
              const def = o.default;
              return oid
                ? [
                    {
                      id: oid,
                      values,
                      default: typeof def === 'string' || typeof def === 'boolean' ? def : null,
                    },
                  ]
                : [];
            });
          return [{ id, label: str(m.label)?.slice(0, 60) ?? null, options }];
        });
      if (!models.length) return [];
      return [{ instanceId, name: (str(p.displayName) ?? instanceId).slice(0, 40), models }];
    });
}

/** “gpt-6.1-sol” → “GPT 6.1 Sol”; T3 Code's own label when it gives one. */
export function modelLabel(model: { id: string; label: string | null }): string {
  if (model.label) return model.label;
  const words = model.id
    .split(/[-_\s/]+/)
    .filter(Boolean)
    .map((w) => (/^(gpt|ai|llm)$/i.test(w) ? w.toUpperCase() : w[0]?.toUpperCase() + w.slice(1)));
  return words.join(' ').slice(0, 60) || model.id.slice(0, 60);
}

export type T3Model = T3Provider['models'][number];

/** A model's effort option: its id (“effort”, “reasoningEffort”), the values it takes and its default; null: none. */
export function effortOption(
  model: T3Model,
): { id: string; values: string[]; default: string | null } | null {
  const option = model.options.find((o) => isEffortOption(o.id));
  if (!option) return null;
  const values = option.values.filter((v): v is string => typeof v === 'string');
  return { id: option.id, values, default: typeof option.default === 'string' ? option.default : null };
}

/**
 * A model's fast tier: Codex's `serviceTier` (`priority` is fast) or a boolean option named fast (Claude's `fastMode`),
 * the values for on and off, and whether it is on unless chosen; null: it has none.
 */
export function fastOption(
  model: T3Model,
): { id: string; on: string | boolean; off: string | boolean; byDefault: boolean } | null {
  const tier = model.options.find((o) => /servicetier/i.test(o.id) && o.values.includes('priority'));
  if (tier) {
    const off = tier.values.find((v) => v !== 'priority') ?? 'default';
    return { id: tier.id, on: 'priority', off, byDefault: tier.default === 'priority' };
  }
  const flag = model.options.find((o) => /fast/i.test(o.id) && o.values.every((v) => typeof v === 'boolean'));
  return flag ? { id: flag.id, on: true, off: false, byDefault: flag.default === true } : null;
}

/**
 * A person's choice of AI (a prompt's, a job's) against what T3 Code runs now: the provider, model, its name and
 * the options to send (the effort and fast tier they chose; what they left to the model is left out). Null when T3 Code
 * can't run that model now, or the model doesn't take that effort.
 */
export function chosenAi(
  providers: readonly T3Provider[],
  choice: { provider: string; model: string; effort: string | null; fast: boolean | null },
): {
  provider: string;
  model: string;
  modelLabel: string;
  options: { id: string; value: string | boolean }[];
} | null {
  const p = providers.find((x) => x.instanceId === choice.provider);
  const m = p?.models.find((x) => x.id === choice.model);
  if (!p || !m) return null;
  const options: { id: string; value: string | boolean }[] = [];
  if (choice.effort !== null) {
    const effort = effortOption(m);
    if (!effort?.values.includes(choice.effort)) return null;
    options.push({ id: effort.id, value: choice.effort });
  }
  const fast = choice.fast === null ? null : fastOption(m);
  if (fast) options.push({ id: fast.id, value: choice.fast ? fast.on : fast.off });
  return { provider: p.instanceId, model: m.id, modelLabel: modelLabel(m), options };
}

/** What T3 Code can run now, for the model menus (`/code`, a prompt, a job's AI). */
export function providerOptions(providers: readonly T3Provider[]): CouncilProviderOption[] {
  return providers.map((p) => ({
    id: p.instanceId,
    name: p.name,
    models: p.models.slice(0, 30).map((m) => {
      const option = effortOption(m);
      return {
        id: m.id,
        label: modelLabel(m),
        efforts: (option?.values ?? []).slice(0, 12),
        defaultEffort: option?.default ?? null,
        fast: fastOption(m)?.byDefault ?? null,
      };
    }),
  }));
}

/** What T3 Code can run now (read at most once a few minutes per connection); null when it can't be reached. */
export async function t3Providers(
  services: Services,
  burrowId: string,
  wanted?: readonly WantedModel[],
): Promise<{ providers: T3Provider[] | null; t3: CouncilSetupResponse['t3'] }> {
  const connection = await managedT3Connection(services.db, burrowId);
  if (!connection) return { providers: null, t3: 'not_connected' };
  const body = await capabilities(services, connection, wanted).catch(() => null);
  return body ? { providers: providersOf(body), t3: 'ready' } : { providers: null, t3: 'unreachable' };
}
