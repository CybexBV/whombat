/**
 * Home Assistant as Whombat reads it for the Home box, on the runtime's root socket (docs/decisions/home.md HOM-43):
 * support runs Bring in's read through the connection and Compare's state read on the box itself, without a Home box
 * paired, and sees what each of Home Assistant's parts answered. Both only read: GET requests and the websocket's
 * list commands, exactly the reads the Home box gets. Neither answers the connection's address, a credential or a
 * token, and each is logged by its counts only.
 *
 *   GET /home-box/ha-check               Bring in through the connection: each read and what it answered (`reads`),
 *                                        why it stopped (`problem`), the summary's counts, the KNX group addresses it
 *                                        found and the KNX entities (for `ha-states`)
 *   GET /home-box/ha-states?entity=…     what Whombat passes the Home box for Compare (`ha.states`), for up to 100
 *                                        `entity` ids
 */
import { HA_STATES_PER_ASK, type HomeAssistantSummary } from '@whombat/home-api';
import type { Services } from '../services';
import { type HaReadAccess, HaReadError, summaryFromHomeAssistant } from './bring-in/index';
import { connectionHomeAssistant, type FindHomeAssistant, HaStatesError, HomeAssistantReads } from './ha';

interface RootAnswer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): RootAnswer => ({ status: 200, body });
const problem = (status: number, code: string, message: string): RootAnswer => ({
  status,
  body: { error: { code, message } },
});

/** One read of Home Assistant and what it answered: an HTTP status, a websocket command's code, or why it failed. */
export interface HaReadSeen {
  read: string;
  ok: boolean;
  status?: number;
  code?: string;
  problem?: string;
}

/** A path as the check names it: the diagnostics' entry id left out. */
const readName = (path: string) =>
  path.replace(/^\/api\/diagnostics\/config_entry\/.*/, '/api/diagnostics/config_entry/<knx>');

/** The same access, noting each read and what it answered. */
function watched(access: HaReadAccess, seen: HaReadSeen[]): HaReadAccess {
  const failed = (read: string, err: unknown) => {
    seen.push({ read, ok: false, problem: err instanceof HaReadError ? err.problem : 'error' });
    return err;
  };
  return {
    async getJson(path, maxBytes) {
      const read = `GET ${readName(path)}`;
      try {
        const res = await access.getJson(path, maxBytes);
        seen.push({ read, ok: res.status === 200, status: res.status });
        return res;
      } catch (err) {
        throw failed(read, err);
      }
    },
    async socket() {
      let socket: Awaited<ReturnType<HaReadAccess['socket']>>;
      try {
        socket = await access.socket();
      } catch (err) {
        throw failed('websocket', err);
      }
      seen.push({ read: 'websocket', ok: true });
      return {
        async call(type, data, timeoutMs) {
          try {
            const answer = await socket.call(type, data, timeoutMs);
            seen.push(
              answer.success ? { read: type, ok: true } : { read: type, ok: false, code: answer.code },
            );
            return answer;
          } catch (err) {
            throw failed(type, err);
          }
        },
        close: () => socket.close(),
      };
    },
  };
}

const GROUP_ADDRESS = /^(\d{1,2}\/\d{1,2}\/\d{1,3}|\d{1,2}\/\d{1,4})$/;

/** Every KNX group address (3-level `a/b/c` or 2-level `a/b`) in the summary's `knx:` configuration and screens' entities. */
export function knxGroupAddresses(summary: HomeAssistantSummary): string[] {
  const found = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 32) return;
    if (typeof v === 'string') {
      const ga = v.trim().replace(/^!/, '');
      if (GROUP_ADDRESS.test(ga)) found.add(ga);
    } else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(summary.knx.yaml, 0);
  walk(summary.knx.ui, 0);
  return [...found].sort();
}

/** What the check says of a summary: counts and KNX's parts, never a name of a person or a place's address. */
function summed(summary: HomeAssistantSummary) {
  const kinds = (part: Record<string, unknown> | null) =>
    Object.fromEntries(
      Object.entries(part ?? {}).map(([k, v]) => [
        k,
        Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 1,
      ]),
    );
  const uiEntities = summary.knx.ui?.entities;
  return {
    knx: {
      interface: summary.knx.interface,
      yaml: summary.knx.yaml ? kinds(summary.knx.yaml) : null,
      ui: uiEntities && typeof uiEntities === 'object' ? kinds(uiEntities as Record<string, unknown>) : null,
    },
    areas: summary.areas.length,
    floors: summary.floors.length,
    devices: summary.devices.length,
    entities: summary.entities.length,
    knxEntities: summary.entities.filter((e) => e.platform === 'knx').length,
    integrations: summary.integrations.length,
    automations: summary.automations,
    scenes: summary.scenes,
  };
}

const ENTITY_ID = /^[a-z0-9_]{1,64}\.[a-z0-9_]{1,190}$/;

/** Answers `/home-box/…` on the runtime's root socket (`parts` without `home-box`). */
export async function homeBoxRootAnswer(
  services: Services,
  method: string,
  parts: readonly string[],
  searchParams: URLSearchParams,
  find: FindHomeAssistant = connectionHomeAssistant(services),
): Promise<RootAnswer> {
  if (parts.length !== 1 || (parts[0] !== 'ha-check' && parts[0] !== 'ha-states'))
    return problem(404, 'not_found', 'No such path.');
  if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');

  if (parts[0] === 'ha-states') {
    const entities = searchParams.getAll('entity');
    if (entities.length === 0 || entities.length > HA_STATES_PER_ASK)
      return problem(400, 'bad_request', `Name 1 to ${HA_STATES_PER_ASK} entities (entity=…).`);
    if (!entities.every((e) => ENTITY_ID.test(e)))
      return problem(400, 'bad_request', 'That isn’t an entity id.');
    try {
      const { states, readAt } = await new HomeAssistantReads(find, services.clock).states(entities);
      const found = new Set(states.map((s) => s.entity));
      services.log.info(
        { asked: entities.length, found: found.size },
        'root socket: read Home Assistant’s states',
      );
      return ok({
        readAt,
        asked: entities.length,
        found: found.size,
        missing: entities.filter((e) => !found.has(e)),
        states,
      });
    } catch (err) {
      if (err instanceof HaStatesError) return problem(502, err.code, err.message);
      throw err;
    }
  }

  const source = await find();
  if (!source) return ok({ connection: false, reads: [], problem: 'no_home_assistant', summary: null });
  const reads: HaReadSeen[] = [];
  const started = Date.now();
  try {
    const summary = await summaryFromHomeAssistant(watched(source.access, reads), services.clock());
    const knxEntities = summary.entities
      .filter((e) => e.platform === 'knx' && !e.disabled)
      .map((e) => e.entity)
      .sort();
    const groupAddresses = knxGroupAddresses(summary);
    const counts = summed(summary);
    services.log.info(
      { reads: reads.length, entities: counts.entities, groupAddresses: groupAddresses.length },
      'root socket: read Home Assistant for Bring in',
    );
    return ok({
      connection: true,
      reads,
      problem: null,
      ms: Date.now() - started,
      readAt: summary.readAt,
      summary: counts,
      groupAddresses,
      knxEntities,
    });
  } catch (err) {
    const why = err instanceof HaReadError ? err.problem : 'error';
    services.log.info({ reads: reads.length, problem: why }, 'root socket: read Home Assistant for Bring in');
    return ok({ connection: true, reads, problem: why, ms: Date.now() - started, summary: null });
  }
}
