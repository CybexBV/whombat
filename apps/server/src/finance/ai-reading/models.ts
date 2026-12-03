/**
 * The box's own models available for Finance AI reading (`finance.aiReadingModels`, opt-in per business), with
 * readiness and where each model runs (local network, cloud directly, or cloud through the AI gateway).
 */
import {
  type AgentProvider,
  CHAT_PROVIDERS,
  type FinanceAiModelChoice,
  type FinanceAiModelWhere,
  type LocalModelView,
  type ProviderModel,
} from '@whombat/core';
import { burrowLocalModel, providerModels } from '../../chats/thread-runtime';
import type { Db, Tx } from '../../db/client';
import { gatewayName, switchedGateway } from '../../gateway/store';
import { agentRuntimeOf, loadAgentRow, type PrincipalRow } from '../../read/principals';
import { providerReadiness } from '../../runtime/readiness';
import type { Services } from '../../services';

/** Fallback model list used only when no runner has reported models for a cloud provider yet. */
const FALLBACK_MODELS: Readonly<Record<'claude' | 'codex', readonly ProviderModel[]>> = {
  claude: [
    {
      id: 'sonnet',
      label: 'Sonnet',
      description: 'Anthropic Claude Sonnet',
      efforts: ['low', 'medium', 'high'],
      isDefault: true,
    },
    {
      id: 'opus',
      label: 'Opus',
      description: 'Anthropic Claude Opus',
      efforts: ['low', 'medium', 'high'],
      isDefault: false,
    },
    {
      id: 'haiku',
      label: 'Haiku',
      description: 'Anthropic Claude Haiku',
      efforts: ['low', 'medium', 'high'],
      isDefault: false,
    },
  ],
  codex: [
    {
      id: 'gpt-5.4',
      label: 'GPT-5.4',
      description: 'OpenAI GPT-5.4',
      efforts: ['low', 'medium', 'high'],
      isDefault: true,
    },
    {
      id: 'gpt-5.4-mini',
      label: 'GPT-5.4 mini',
      description: 'OpenAI GPT-5.4 mini',
      efforts: ['low', 'medium', 'high'],
      isDefault: false,
    },
  ],
};

function hostFromUrl(baseUrl: string | null | undefined): string | null {
  if (!baseUrl) return null;
  try {
    return new URL(baseUrl).host.slice(0, 200) || null;
  } catch {
    return null;
  }
}

/** Where a provider's model runs right now for this burrow: local network, cloud directly, or cloud via gateway. */
export async function aiModelWhereOf(
  db: Db | Tx,
  burrowId: string,
  provider: AgentProvider,
  localModel?: LocalModelView | null,
): Promise<FinanceAiModelWhere> {
  if (provider === 'local') {
    const local = localModel === undefined ? await burrowLocalModel(db as Db, burrowId) : localModel;
    return {
      kind: 'local',
      label: local?.label?.trim() || local?.model?.trim() || null,
      host: hostFromUrl(local?.baseUrl),
    };
  }
  const vendor = provider === 'claude' ? 'Anthropic' : 'OpenAI';
  const gateway = await switchedGateway(db as Db, burrowId, provider);
  if (gateway) {
    return {
      kind: 'gateway',
      label: gateway.connection ? gatewayName(gateway.connection) : 'AI gateway',
      host: vendor,
    };
  }
  return {
    kind: 'cloud',
    label: vendor,
    host: null,
  };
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
}> {
  const [agent, localModel] = await Promise.all([
    loadAgentRow(services.db, burrowId),
    burrowLocalModel(services.db, burrowId),
  ]);
  const agentRuntime = agent ? agentRuntimeOf(agent.runtime) : null;
  const models: FinanceAiModelChoice[] = [];

  for (const provider of CHAT_PROVIDERS) {
    const listed =
      providerModels(services, provider, localModel) ??
      (provider === 'local' ? null : [...FALLBACK_MODELS[provider]]);
    if (!listed || listed.length === 0) continue;
    const [where, readiness] = await Promise.all([
      aiModelWhereOf(services.db, burrowId, provider, localModel),
      agent ? providerReadiness(services, agent, provider, person) : Promise.resolve({ ok: false as const }),
    ]);
    for (const m of listed) {
      models.push({
        provider,
        model: m.id,
        label: m.label,
        description: m.description ?? '',
        isDefault: m.isDefault,
        ready: readiness.ok,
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

  return { models: models.slice(0, 60), defaultProvider, defaultModel };
}

/** Resolves display label and where-it-runs info for a business's saved provider + model. */
export async function resolveAiModelInfo(
  services: Services,
  burrowId: string,
  provider: AgentProvider,
  model: string,
): Promise<{ label: string; where: FinanceAiModelWhere }> {
  const localModel = provider === 'local' ? await burrowLocalModel(services.db, burrowId) : null;
  const where = await aiModelWhereOf(services.db, burrowId, provider, localModel);
  const listed =
    providerModels(services, provider, localModel) ??
    (provider === 'local' ? null : [...FALLBACK_MODELS[provider]]);
  const match = listed?.find((m) => m.id === model);
  return { label: match?.label ?? model, where };
}
