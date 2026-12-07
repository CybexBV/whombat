/**
 * The summary from a copy of Home Assistant's configuration folder (a GitHub repository or an uploaded zip): the
 * `knx:` part of `configuration.yaml` with what it includes, and the five registries in `.storage`. A copy has no KNX
 * config store and no states, so `knx.ui` is null and automations and scenes are counted from the entity registry.
 */
import type { HomeAssistantSummary } from '@whombat/home-api';
import { BringInError, bringInError, SummaryTooBigError } from './errors';
import {
  CONFIGURATION_YAML,
  guardedFiles,
  type HaConfigFiles,
  REGISTRY_FILES,
  TOTAL_MAX_BYTES,
} from './files';
import { buildSummary } from './summary';
import { readKnxYaml, YamlTooBig, YamlUnreadable } from './yaml';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const decoder = new TextDecoder('utf-8', { fatal: false });

/** The KNX entry's host; the first KNX entry that isn't turned off, else the first. */
function knxHost(entries: unknown[]): unknown {
  const knx = entries.filter((e): e is Record<string, unknown> => isRecord(e) && e.domain === 'knx');
  const entry = knx.find((e) => e.disabled_by === null || e.disabled_by === undefined) ?? knx[0];
  return entry && isRecord(entry.data) ? entry.data.host : null;
}

export async function summaryFromFiles(
  source: HaConfigFiles,
  from: 'github' | 'upload',
  readAt: Date,
): Promise<HomeAssistantSummary> {
  const files = guardedFiles(source);
  let total = 0;
  const count = (n: number) => {
    total += n;
    if (total > TOTAL_MAX_BYTES) throw bringInError(from, 'too_big');
  };

  const readText = async (path: string): Promise<string | null> => {
    const file = await files.read(path);
    if (file.kind === 'missing') return null;
    if (file.kind === 'too_big') throw bringInError(from, 'too_big');
    count(file.bytes.byteLength);
    return decoder.decode(file.bytes);
  };

  /** A registry's `data.<key>` list; an empty list when the file isn't there. */
  const registry = async (path: string, key: string): Promise<unknown[]> => {
    const content = await readText(path);
    if (content === null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw bringInError(from, 'unreadable');
    }
    const list = isRecord(parsed) && isRecord(parsed.data) ? parsed.data[key] : undefined;
    return Array.isArray(list) ? list : [];
  };

  try {
    const configuration = await readText(CONFIGURATION_YAML);
    if (configuration === null) throw bringInError(from, 'no_config');
    const knxYaml = await readKnxYaml(files, configuration, count);

    const [areas, floors, devices, entities, allEntries] = [
      await registry(REGISTRY_FILES.areas, 'areas'),
      await registry(REGISTRY_FILES.floors, 'floors'),
      await registry(REGISTRY_FILES.devices, 'devices'),
      await registry(REGISTRY_FILES.entities, 'entities'),
      await registry(REGISTRY_FILES.configEntries, 'entries'),
    ];
    // Of the config entries only these are kept: the rest of an entry's data can hold passwords and tokens.
    const configEntries = allEntries
      .filter(isRecord)
      .map((e) => ({ entry_id: e.entry_id, domain: e.domain }));
    const host = knxHost(allEntries);

    const entityIds = entities.flatMap((e) =>
      isRecord(e) && typeof e.entity_id === 'string' ? [e.entity_id] : [],
    );
    return buildSummary(
      {
        areas,
        floors,
        devices,
        entities,
        configEntries,
        knxYaml,
        knxUi: null,
        knxHost: host,
        automations: entityIds.filter((e) => e.startsWith('automation.')).length,
        scenes: entityIds.filter((e) => e.startsWith('scene.')).length,
      },
      from,
      readAt,
    );
  } catch (err) {
    if (err instanceof BringInError) throw err;
    if (err instanceof YamlTooBig || err instanceof SummaryTooBigError) throw bringInError(from, 'too_big');
    if (err instanceof YamlUnreadable) throw bringInError(from, 'unreadable');
    throw err;
  }
}
