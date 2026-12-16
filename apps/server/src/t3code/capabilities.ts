/**
 * What T3 Code can run now: its `orchestrator_capabilities` (read at most once a few minutes per connection), with the
 * models a person saved looked up when its first page leaves them out.
 */
import type { CouncilSetupResponse } from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { loadSoftware, modelsOf } from '../software/setup';
import { rarelyRead } from '../things/kinds/business/common';
import { callT3 } from '../things/kinds/business/t3code';
import { list, rec } from '../things/words';
import { managedT3Connection, providersOf, type T3Provider } from './providers';

export type WantedModel = { provider: string; model: string };

/** The first page may omit even a model the person uses every day. Never mix two accounts of one provider. */
export async function includeModels(
  body: unknown,
  wanted: readonly WantedModel[],
  search: (name: string) => Promise<unknown>,
) {
  const providers = list(rec(body).providers).map(rec);
  const missing = new Map<string, Set<string>>();
  for (const { provider, model } of wanted) {
    const p = providers.find((p) => p.providerInstanceId === provider);
    if (
      !p ||
      !(Number(p.omittedModels) > 0) ||
      list(p.constraints).length ||
      list(p.models).some((m) => rec(m).id === model)
    )
      continue;
    const accounts = missing.get(model) ?? new Set<string>();
    accounts.add(provider);
    missing.set(model, accounts);
  }
  if (!missing.size) return body;
  // Bound concurrent calls even with a different set of reviewers for every kind.
  const entries = [...missing];
  for (let i = 0; i < entries.length; i += 3) {
    await Promise.all(
      entries.slice(i, i + 3).map(async ([name, accounts]) => {
        const found = list(rec(await search(name)).providers).map(rec);
        for (const account of accounts) {
          const match = found.find((p) => p.providerInstanceId === account);
          if (!match || list(match.constraints).length) continue;
          const model = list(match.models).find((m) => rec(m).id === name);
          const idx = providers.findIndex((p) => p.providerInstanceId === account);
          const p = providers[idx];
          if (p && model) providers[idx] = { ...p, models: [...list(p.models), model] };
        }
      }),
    );
  }
  return { ...rec(body), providers };
}

export async function capabilities(
  services: Services,
  connection: CatalogConnectionRow,
  wanted?: readonly WantedModel[],
  fresh = false,
) {
  const read = (search?: string) =>
    rarelyRead(services, `t3code-caps:${connection.id}${search ? ':' + search : ''}`, connection, () =>
      callT3(services, connection, 'orchestrator_capabilities', search ? { search } : {}),
    );
  const body = fresh ? await callT3(services, connection, 'orchestrator_capabilities', {}) : await read();
  if (!list(rec(body).providers).some((p) => Number(rec(p).omittedModels) > 0)) return body;
  if (wanted) return includeModels(body, wanted, read);
  const software = await loadSoftware(services.db, connection.burrowId);
  return includeModels(body, software ? modelsOf(software.setup).map((m) => m.model) : [], read);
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
