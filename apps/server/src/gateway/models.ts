/** ChatGPT models for the connection that will take the turn. Only picker reads and the gateway poll do I/O. */
import { chatgptModelLabel } from '@whombat/agent-runtime/providers';
import {
  AGENT_EFFORTS,
  MODEL_CONTEXT_WINDOW_MAX,
  MODEL_ID_MAX,
  PROVIDER_MODELS_MAX,
  type ProviderModel,
  ProviderModels,
} from '@whombat/core';
import { connectionFetch, jsonOf, pinOf } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { upstreamUrl } from './relay-logic';
import { gatewayKeyOf, isGatewayCatalogId } from './store';

const REFRESH_MS = 15 * 60_000;
const RETRY_MS = 60_000;
const KEEP_MS = 24 * 60 * 60_000;

type Listed = Pick<ProviderModel, 'id'> & {
  efforts: ProviderModel['efforts'] | null;
  contextWindow?: number;
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function positiveContextWindow(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isInteger(n) && n > 0 && n <= MODEL_CONTEXT_WINDOW_MAX ? n : null;
}

/** Plain OpenAI lists mix ChatGPT with other providers, image generators, speech and search models. */
function chatModelId(id: string): boolean {
  return (
    /^(gpt-\d|o\d)/.test(id) &&
    !/-(audio|realtime|tts|transcribe|image|search|embedding|moderation)(-|$)/.test(id)
  );
}

/** Keep the catalog's order. Ignore its instructions, examples and any reasoning levels Whombat can't send. */
export function listedChatgptModels(body: unknown): Listed[] {
  const { models, data } = record(body);
  const native = Array.isArray(models);
  const rows = native ? models : Array.isArray(data) ? data : [];
  const out = new Map<string, Listed>();
  for (const raw of rows) {
    const m = record(raw);
    if (m.hidden === true || (m.visibility !== undefined && m.visibility !== 'list')) continue;
    const id = native ? m.slug : m.id;
    if (typeof id !== 'string' || id.length > MODEL_ID_MAX || !/^[\w][\w./-]*$/.test(id) || out.has(id))
      continue;
    if (!native && !chatModelId(id)) continue;
    const levels = m.supported_reasoning_levels;
    const efforts = Array.isArray(levels)
      ? AGENT_EFFORTS.filter((e) => levels.some((level) => record(level).effort === e))
      : null;
    const contextWindow =
      positiveContextWindow(m.context_window) ?? positiveContextWindow(m.max_input_tokens);
    out.set(id, { id, efforts, ...(contextWindow ? { contextWindow } : {}) });
    if (out.size === PROVIDER_MODELS_MAX) break;
  }
  return [...out.values()];
}

/** Use the same client and destination as a turn. A Fusebox management key never goes to a model endpoint. */
async function readModels(services: Services, row: CatalogConnectionRow): Promise<Listed[]> {
  const { usable, key } = gatewayKeyOf(services, row);
  if (!usable) return [];
  const get = (path: string) =>
    connectionFetch(
      services,
      upstreamUrl(row.baseUrl, path, ''),
      {
        method: 'GET',
        headers: { accept: 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      },
      { deadlineMs: 3000, maxBytes: 1024 * 1024, effect: 'gateway.models', ...pinOf(row) },
    );
  // Fusebox serves the Codex catalog here without requiring a particular Codex CLI version.
  if (row.catalogId === 'fusebox') {
    const res = await get('/backend-api/codex/models');
    if (res.status === 200) return listedChatgptModels(jsonOf(res));
    if (res.status !== 404 && res.status !== 422) return [];
  }
  const res = await get('/v1/models');
  return res.status === 200 ? listedChatgptModels(jsonOf(res)) : [];
}

interface Entry {
  version: number;
  baseUrl: string;
  next: number;
  reading?: Promise<void>;
  last?: { at: number; models: Listed[] };
}

/** A short-lived list per gateway. A failed read leaves the last good list usable on that same connection. */
export class GatewayModels {
  readonly #entries = new Map<string, Entry>();

  constructor(private readonly services: Services) {}

  async refresh(row: CatalogConnectionRow, force = false): Promise<void> {
    if (!isGatewayCatalogId(row.catalogId) || this.services.maintenance.paused) return;
    const now = this.services.clock().getTime();
    let entry = this.#entries.get(row.id);
    if (!entry || entry.version !== row.credentialVersion || entry.baseUrl !== row.baseUrl) {
      for (const [id, old] of this.#entries) {
        if (!old.reading && now - (old.last?.at ?? old.next) >= KEEP_MS) this.#entries.delete(id);
      }
      entry = { version: row.credentialVersion, baseUrl: row.baseUrl, next: 0 };
      this.#entries.set(row.id, entry);
    }
    if (entry.reading) return entry.reading;
    if (!force && now < entry.next) return;
    entry.reading = readModels(this.services, row)
      .catch(() => [])
      .then((models) => {
        const at = this.services.clock().getTime();
        if (models.length) entry.last = { at, models };
        entry.next = at + (models.length ? REFRESH_MS : RETRY_MS);
        delete entry.reading;
      });
    return entry.reading;
  }

  /** The runner still chooses the default. Marking the first result as default would drop its id when picked. */
  known(connectionId: string, runner: ProviderModel[] | undefined): ProviderModel[] | undefined {
    const last = this.#entries.get(connectionId)?.last;
    if (!last || this.services.clock().getTime() - last.at >= KEEP_MS) return runner;
    return ProviderModels.parse(
      last.models.map(({ id, efforts, contextWindow }) => {
        const local = runner?.find((m) => m.id === id);
        const window = contextWindow ?? local?.contextWindow ?? null;
        return {
          id,
          label: chatgptModelLabel(id),
          description: null,
          efforts: efforts ?? local?.efforts ?? [],
          isDefault: local?.isDefault ?? false,
          ...(window ? { contextWindow: window } : {}),
        };
      }),
    );
  }
}
