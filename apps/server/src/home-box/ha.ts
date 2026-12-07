/**
 * Home Assistant read by Whombat for the Home box (docs/decisions/home.md): the Home box never holds a Home Assistant
 * token, so Whombat reads it through its own connection. Compare asks for the states of the entities it compares
 * (`ha.states`): one read of all states serves every ask for two seconds, and the Home box gets only the entities it
 * named, with only the attributes Compare reads. Bring in's summary through the connection is read here too, and the
 * Home box's settings learn the connection's address and whether it answers.
 */
import {
  HA_STATE_ATTRIBUTES,
  HA_STATES_PER_ASK,
  type HaStateAttribute,
  type HaStateReading,
  type HomeAssistantSummary,
  Timestamp,
} from '@whombat/home-api';
import { and, asc, eq } from 'drizzle-orm';
import { externalEffect } from '../commit/scope';
import { signedConnectionFetch } from '../connections/http';
import { ConnectionAuthError } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { HA_REGISTRY_MAX_BYTES, openHomeAssistant } from '../things/kinds/ha-socket';
import { ReadProblem } from '../things/kinds/read';
import { type HaReadAccess, HaReadError, summaryFromHomeAssistant } from './bring-in/index';

/** How long one read of every state answers Compare's asks. */
export const HA_STATES_KEPT_MS = 2_000;
/** How long whether Home Assistant answers is told again without asking it. */
const REACHABLE_KEPT_MS = 30_000;
const STATES_MAX_BYTES = 32 * 1024 * 1024;
const READ_MS = 30_000;
const PROBE_MS = 5_000;

/** A Home Assistant Whombat reads: its address and how to read it. */
export interface HomeAssistantSource {
  /** The connection's own id: what a read of it is kept under. */
  id: string;
  url: string;
  access: HaReadAccess;
  /** Whether it answers now, quickly (left out: a read of `/api/`). */
  probe?: () => Promise<boolean>;
}

/** The Home Assistant Whombat reads for Home, or null without one. */
export type FindHomeAssistant = () => Promise<HomeAssistantSource | null>;

export class HaStatesError extends Error {
  constructor(readonly code: 'no_home_assistant' | 'home_assistant') {
    super(code === 'no_home_assistant' ? 'Whombat has no Home Assistant.' : 'Home Assistant didn’t answer.');
    this.name = 'HaStatesError';
  }
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const ATTRIBUTES = new Set<string>(HA_STATE_ATTRIBUTES);

/** A Home Assistant time as the Home API writes them, or null. */
function timeOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return Timestamp.safeParse(value).success ? value : new Date(ms).toISOString();
}

/** One state as Compare reads it: only the attributes on its list, each a short text, a number, true/false or null. */
export function stateReading(raw: unknown): HaStateReading | null {
  const s = rec(raw);
  const entity = s?.entity_id;
  if (typeof entity !== 'string' || entity.length < 3 || entity.length > 255) return null;
  const attributes: Partial<Record<HaStateAttribute, string | number | boolean | null>> = {};
  for (const [key, value] of Object.entries(rec(s?.attributes) ?? {})) {
    if (!ATTRIBUTES.has(key)) continue;
    if (typeof value === 'string') {
      if (value.length <= 255) attributes[key as HaStateAttribute] = value;
    } else if (
      (typeof value === 'number' && Number.isFinite(value)) ||
      typeof value === 'boolean' ||
      value === null
    )
      attributes[key as HaStateAttribute] = value;
  }
  return {
    entity,
    state: typeof s?.state === 'string' ? s.state.slice(0, 255) : '',
    attributes,
    changedAt: timeOf(s?.last_changed),
    updatedAt: timeOf(s?.last_updated),
  };
}

export class HomeAssistantReads {
  private statesRead: { id: string; at: number; read: Promise<{ all: unknown[]; readAt: string }> } | null =
    null;
  private reachableSaid: { id: string; at: number; reachable: boolean } | null = null;

  constructor(
    private readonly find: FindHomeAssistant,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The states of these entities now; one Home Assistant doesn't have is left out. Throws `HaStatesError`. */
  async states(entities: readonly string[]): Promise<{ states: HaStateReading[]; readAt: string }> {
    const source = await this.find().catch(() => null);
    if (!source) throw new HaStatesError('no_home_assistant');
    const { all, readAt } = await this.allStates(source);
    const wanted = new Set(entities.slice(0, HA_STATES_PER_ASK));
    const states: HaStateReading[] = [];
    for (const raw of all) {
      const id = rec(raw)?.entity_id;
      if (typeof id !== 'string' || !wanted.has(id)) continue;
      wanted.delete(id);
      const reading = stateReading(raw);
      if (reading) states.push(reading);
    }
    return { states, readAt };
  }

  private allStates(source: HomeAssistantSource): Promise<{ all: unknown[]; readAt: string }> {
    const now = this.clock().getTime();
    const kept = this.statesRead;
    if (kept && kept.id === source.id && now - kept.at <= HA_STATES_KEPT_MS) return kept.read;
    const read = (async () => {
      let res: { status: number; json: unknown };
      try {
        res = await source.access.getJson('/api/states', STATES_MAX_BYTES);
      } catch {
        throw new HaStatesError('home_assistant');
      }
      if (res.status !== 200 || !Array.isArray(res.json)) throw new HaStatesError('home_assistant');
      return { all: res.json, readAt: new Date(now).toISOString() };
    })();
    this.statesRead = { id: source.id, at: now, read };
    // A failed read isn't kept: the next ask tries again.
    read.catch(() => {
      if (this.statesRead?.read === read) this.statesRead = null;
    });
    return read;
  }

  /** What the Home box's settings show of Home Assistant: its address and whether it answers; null without one. */
  async settings(): Promise<{ url: string; reachable: boolean } | null> {
    const source = await this.find().catch(() => null);
    if (!source) return null;
    const now = this.clock().getTime();
    const kept = this.reachableSaid;
    if (kept && kept.id === source.id && now - kept.at <= REACHABLE_KEPT_MS)
      return { url: source.url, reachable: kept.reachable };
    const reachable = await (source.probe
      ? source.probe()
      : source.access.getJson('/api/', 64 * 1024).then((r) => r.status === 200)
    ).catch(() => false);
    this.reachableSaid = { id: source.id, at: now, reachable };
    return { url: source.url, reachable };
  }

  /** Bring in's summary through the connection; null without one. Throws `HaReadError`. */
  async summary(): Promise<HomeAssistantSummary | null> {
    const source = await this.find().catch(() => null);
    if (!source) return null;
    return summaryFromHomeAssistant(source.access, this.clock());
  }
}

/** The address people know Home Assistant by: the connection's base URL, when it is an http(s) one. */
function publicUrl(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * This Whombat's Home Assistant connection (the first one made, while it works), read as the connection: its requests
 * under its destination policy and signed with its own credential, a refused OAuth token refreshed once.
 */
export function connectionHomeAssistant(services: Services): FindHomeAssistant {
  return async () => {
    const [row] = await services.db
      .select()
      .from(catalogConnections)
      .where(and(eq(catalogConnections.catalogId, 'homeassistant'), eq(catalogConnections.status, 'active')))
      .orderBy(asc(catalogConnections.createdAt))
      .limit(1);
    const url = row ? publicUrl(row.baseUrl) : null;
    if (!row || !url) return null;
    const base = row.baseUrl.replace(/\/+$/, '');
    const get = (path: string, maxBytes: number, deadlineMs: number) =>
      externalEffect(
        'things.read',
        () =>
          signedConnectionFetch(
            services,
            row,
            { method: 'GET', url: `${base}${path}`, headers: { Accept: 'application/json' } },
            { deadlineMs, maxBytes },
          ),
        { idempotent: true },
      );
    const access: HaReadAccess = {
      async getJson(path, maxBytes) {
        let res: Awaited<ReturnType<typeof signedConnectionFetch>>;
        try {
          res = await get(path, maxBytes, READ_MS);
        } catch (err) {
          throw new HaReadError(err instanceof ConnectionAuthError ? 'refused' : 'unreachable');
        }
        let json: unknown = null;
        try {
          json = JSON.parse(res.body.toString('utf8'));
        } catch {
          json = null;
        }
        return { status: res.status, json };
      },
      async socket() {
        try {
          return await openHomeAssistant(services, row, READ_MS, { maxPayload: HA_REGISTRY_MAX_BYTES });
        } catch (err) {
          throw new HaReadError(err instanceof ReadProblem && err.refused ? 'refused' : 'unreachable');
        }
      },
    };
    const probe = () =>
      get('/api/', 64 * 1024, PROBE_MS).then(
        (r) => r.status === 200,
        () => false,
      );
    return { id: row.id, url, access, probe };
  };
}
