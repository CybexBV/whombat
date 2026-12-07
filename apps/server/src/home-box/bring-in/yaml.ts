/**
 * Reads the `knx:` part of `configuration.yaml` the way Home Assistant does, includes and all, while opening nothing
 * else. Parsing never reads a file: an include tag only leaves a marker. Only the markers inside `knx:` are then
 * followed, each through the allow-list, so `automation: !include automations.yaml` or `http: !include http.yaml` stay
 * unread. `!secret`, `!env_var`, `!input` and any tag we don't know become null: a secret is never looked up.
 */
import { posix } from 'node:path';
import { isMap, isScalar, isSeq, parseDocument, Scalar, type ScalarTag, visit } from 'yaml';
import { CONFIGURATION_YAML, type HaConfigFiles, isAllowedYamlPath, resolveInclude } from './files';

const INCLUDE_KINDS = [
  '!include',
  '!include_dir_list',
  '!include_dir_named',
  '!include_dir_merge_list',
  '!include_dir_merge_named',
] as const;
type IncludeKind = (typeof INCLUDE_KINDS)[number];

class IncludeMarker {
  constructor(
    readonly kind: IncludeKind,
    readonly arg: string,
  ) {}
}

/** Included files followed in one Bring in, and how deep includes may nest. */
export const MAX_INCLUDED_FILES = 500;
export const MAX_INCLUDE_DEPTH = 16;

export class YamlUnreadable extends Error {
  override name = 'YamlUnreadable';
}
export class YamlTooBig extends Error {
  override name = 'YamlTooBig';
}

const CUSTOM_TAGS: ScalarTag[] = [
  ...INCLUDE_KINDS.map(
    (kind): ScalarTag => ({ tag: kind, resolve: (value: string) => new IncludeMarker(kind, value) }),
  ),
  ...['!secret', '!env_var', '!input'].map((tag): ScalarTag => ({ tag, resolve: () => null })),
];
const KNOWN_TAGS = new Set(CUSTOM_TAGS.map((t) => t.tag));

/** One YAML file as plain data, include tags left as markers and every other unknown tag as null. */
export function parseHaYaml(text: string): unknown {
  const doc = parseDocument(text, {
    customTags: CUSTOM_TAGS,
    uniqueKeys: false,
    merge: true,
  });
  if (doc.errors.length > 0) throw new YamlUnreadable(doc.errors[0]?.message ?? 'YAML error');
  visit(doc, (_key, node) => {
    if (
      (isScalar(node) || isMap(node) || isSeq(node)) &&
      node.tag &&
      !node.tag.startsWith('tag:yaml.org,2002:')
    ) {
      if (isScalar(node) && KNOWN_TAGS.has(node.tag)) return;
      return new Scalar(null);
    }
  });
  return doc.toJS({ maxAliasCount: 100 });
}

interface Walk {
  files: HaConfigFiles;
  /** Files being read now, to stop a file that includes itself. */
  stack: Set<string>;
  count: number;
  onBytes(n: number): void;
}

const decoder = new TextDecoder('utf-8', { fatal: false });

async function loadFile(walk: Walk, path: string, depth: number): Promise<unknown> {
  // Only YAML is included: a registry is JSON (which YAML would happily read) and is never part of `knx:`.
  if (!isAllowedYamlPath(path) || walk.stack.has(path) || depth > MAX_INCLUDE_DEPTH) return null;
  if (++walk.count > MAX_INCLUDED_FILES) throw new YamlTooBig('too many included files');
  const file = await walk.files.read(path);
  if (file.kind === 'missing') return null;
  if (file.kind === 'too_big') throw new YamlTooBig(path);
  walk.onBytes(file.bytes.byteLength);
  walk.stack.add(path);
  try {
    return await resolveMarkers(walk, parseHaYaml(decoder.decode(file.bytes)), path, depth);
  } finally {
    walk.stack.delete(path);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof IncludeMarker);

async function followInclude(
  walk: Walk,
  marker: IncludeMarker,
  fromFile: string,
  depth: number,
): Promise<unknown> {
  const target = resolveInclude(fromFile, marker.arg);
  if (target === null) return null;
  if (marker.kind === '!include') return loadFile(walk, target, depth + 1);

  const listed = (await walk.files.list(target)) ?? [];
  const yamlFiles = listed.filter((p) => /\.ya?ml$/i.test(p)).sort();
  if (marker.kind === '!include_dir_list') {
    const out: unknown[] = [];
    for (const p of yamlFiles) out.push(await loadFile(walk, p, depth + 1));
    return out;
  }
  if (marker.kind === '!include_dir_merge_list') {
    const out: unknown[] = [];
    for (const p of yamlFiles) {
      const loaded = await loadFile(walk, p, depth + 1);
      if (Array.isArray(loaded)) out.push(...loaded);
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const p of yamlFiles) {
    const loaded = await loadFile(walk, p, depth + 1);
    if (marker.kind === '!include_dir_named') out[posix.basename(p).replace(/\.ya?ml$/i, '')] = loaded;
    else if (isRecord(loaded)) Object.assign(out, loaded);
  }
  return out;
}

async function resolveMarkers(walk: Walk, value: unknown, fromFile: string, depth: number): Promise<unknown> {
  if (value instanceof IncludeMarker) return followInclude(walk, value, fromFile, depth);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolveMarkers(walk, item, fromFile, depth));
    return out;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = await resolveMarkers(walk, v, fromFile, depth);
    return out;
  }
  return value;
}

/**
 * The `knx:` part of the configuration with its includes read in (only those), or null when there is none.
 * `configurationYaml` is `configuration.yaml`'s text; `onBytes` counts what the includes read.
 */
export async function readKnxYaml(
  files: HaConfigFiles,
  configurationYaml: string,
  onBytes: (n: number) => void = () => undefined,
): Promise<unknown> {
  const config = parseHaYaml(configurationYaml);
  if (!isRecord(config) || !('knx' in config)) return null;
  const walk: Walk = { files, stack: new Set([CONFIGURATION_YAML]), count: 0, onBytes };
  return resolveMarkers(walk, config.knx, CONFIGURATION_YAML, 0);
}
