/**
 * The box's own models available for Finance AI reading (`finance.aiReadingModels`, opt-in per business), with
 * readiness and where a document would really go (`currentAiRoute`): the owner's own network, a model on the internet,
 * a cloud vendor directly, or a cloud vendor through the AI gateway. Only models a runner listed are offered: without a
 * list Settings says so (`unlisted`), never guessed names.
 */
import {
  type AgentProvider,
  CHAT_PROVIDERS,
  type FinanceAiModelChoice,
  type FinanceAiModelWhere,
  type LocalModelView,
  parseVaultUrl,
  vaultEntryAddress,
} from '@whombat/core';
import { burrowLocalModel, providerModels } from '../../chats/thread-runtime';
import type { Db } from '../../db/client';
import { gatewayName, switchedGateway } from '../../gateway/store';
import { type LocalModelRoute, localModelRoute } from '../../local-model/check';
import { agentRuntimeOf, loadAgentRow, type PrincipalRow } from '../../read/principals';
import { providerReadiness } from '../../runtime/readiness';
import type { Services } from '../../services';

/**
 * Where a provider's model takes a document right now: for `local` its address resolved and classified (null when it
 * can't be reached there); for a cloud provider the AI gateway switched on for it, or the vendor directly.
 */
export async function currentAiRoute(
  services: Services,
  burrowId: string,
  provider: AgentProvider,
  localModel?: LocalModelView | null,
): Promise<FinanceAiModelWhere | null> {
  if (provider === 'local') {
    const local = localModel === undefined ? await burrowLocalModel(services.db, burrowId) : localModel;
    const route = await localModelRoute(services, local);
    return route ? localWhere(route) : null;
  }
  const gateway = await switchedGateway(services.db as Db, burrowId, provider);
  if (!gateway) return cloudWhere(provider);
  // A switch left on for a connection that is gone goes nowhere: a gateway is known by its address.
  return gateway.connection
    ? gatewayWhere(provider, {
        connectionId: gateway.connection.id,
        name: gatewayName(gateway.connection),
        baseUrl: gateway.connection.baseUrl,
      })
    : null;
}

/** A model on the network as a read's route: shown by its address, known by its scheme, address, port and path. */
export function localWhere(route: LocalModelRoute): FinanceAiModelWhere {
  return { kind: route.kind, label: route.label, host: route.host, id: route.id };
}

const vendorOf = (provider: 'claude' | 'codex') => (provider === 'claude' ? 'Anthropic' : 'OpenAI');

/**
 * A cloud model through the AI gateway: known by the gateway connection, its address (scheme, address, port and path)
 * and the vendor behind it, not by its name. The same connection at another address is another place.
 */
export function gatewayWhere(
  provider: 'claude' | 'codex',
  gateway: { connectionId: string; name: string | null; baseUrl: string },
): FinanceAiModelWhere {
  const vendor = vendorOf(provider);
  const parsed = parseVaultUrl(gateway.baseUrl);
  const place = parsed.ok
    ? `${parsed.url.scheme}://${parsed.url.hostKind === 'ipv6' ? `[${parsed.url.host}]` : parsed.url.host}:${parsed.url.port}${parsed.url.basePath}`
    : gateway.baseUrl.trim();
  return {
    kind: 'gateway',
    label: gateway.name ?? 'AI gateway',
    host: vendor,
    address: vaultEntryAddress(gateway.baseUrl).slice(0, 200),
    id: `gateway:${gateway.connectionId}:${vendor}:${place}`.slice(0, 400),
  };
}

/** A cloud model at its vendor directly. */
export function cloudWhere(provider: 'claude' | 'codex'): FinanceAiModelWhere {
  const vendor = vendorOf(provider);
  return { kind: 'cloud', label: vendor, host: null, id: `cloud:${vendor}` };
}

/** Every model the box knows across its configured providers, with readiness and where each runs. */
export async function listFinanceAiModels(
  services: Services,
  burrowId: string,
  person: Pick<PrincipalRow, 'accountId'> | null,
): Promise<{
  models: FinanceAiModelChoice[];
  defaultProvider: AgentProvider | null;
  defaultModel: string | null;
  unlisted: AgentProvider[];
}> {
  const [agent, localModel] = await Promise.all([
    loadAgentRow(services.db, burrowId),
    burrowLocalModel(services.db, burrowId),
  ]);
  const agentRuntime = agent ? agentRuntimeOf(agent.runtime) : null;
  const models: FinanceAiModelChoice[] = [];
  const unlisted: AgentProvider[] = [];

  for (const provider of CHAT_PROVIDERS) {
    const listed = providerModels(services, provider, localModel);
    if (!listed || listed.length === 0) {
      if (provider !== 'local') unlisted.push(provider);
      continue;
    }
    const [where, readiness] = await Promise.all([
      currentAiRoute(services, burrowId, provider, localModel),
      agent ? providerReadiness(services, agent, provider, person) : Promise.resolve({ ok: false as const }),
    ]);
    for (const m of listed) {
      models.push({
        provider,
        model: m.id,
        label: m.label,
        description: m.description ?? '',
        isDefault: m.isDefault,
        ready: readiness.ok && where !== null,
        where,
      });
    }
  }

  const defaultProvider =
    (agentRuntime?.provider as AgentProvider | undefined) ?? models.find((m) => m.ready)?.provider ?? null;
  const providerList = defaultProvider ? models.filter((m) => m.provider === defaultProvider) : models;
  const defaultModel =
    (agentRuntime?.model && providerList.some((m) => m.model === agentRuntime.model)
      ? agentRuntime.model
      : null) ??
    providerList.find((m) => m.isDefault)?.model ??
    providerList[0]?.model ??
    null;

  return { models: models.slice(0, 60), defaultProvider, defaultModel, unlisted };
}

/** The display label of a business's saved provider + model, and where a read would go now (null: can't be reached). */
export async function resolveAiModelInfo(
  services: Services,
  burrowId: string,
  provider: AgentProvider,
  model: string,
): Promise<{ label: string; where: FinanceAiModelWhere | null }> {
  const localModel = provider === 'local' ? await burrowLocalModel(services.db, burrowId) : null;
  const where = await currentAiRoute(services, burrowId, provider, localModel);
  const match = providerModels(services, provider, localModel)?.find((m) => m.id === model);
  return { label: match?.label ?? model, where };
}
