/**
 * Local, in-memory ETS project review. Only the name, address and explicit datapoint type of a possible
 * light leave the file reader. A switch could also operate a gate. Neither its name nor its type tells
 * us whether it belongs to a light, or whether the address is for sending or for feedback.
 * `readEtsGroups` does the same for every type a KNX device can have, with the names of the groups above it.
 */
import { redactActivitySecrets } from '@whombat/core/text';
import { EtsProjectError, type EtsProjectProblem, rejectEts } from './etsProjectProblem';
import { scanEtsXml } from './etsProjectXml';
import { ETS_PROJECT_MAX_BYTES, openEtsProject } from './etsProjectZip';
import type { HomeMoveFileSource } from './homeMoveFile';

export type { EtsProjectProblem } from './etsProjectProblem';
export { ETS_PROJECT_MAX_BYTES } from './etsProjectZip';

export interface EtsProjectCandidate {
  readonly address: string;
  /** A plain label for review. Supply a name by hand when absent or unsafe. */
  readonly name: string | null;
  readonly dpt: '1.001' | '5.001';
  /** Another group in the file uses this address, even one we can't preview, or Home already uses it. */
  readonly duplicate: boolean;
  readonly alreadyMapped: boolean;
}

export type EtsProjectResult =
  | { ok: false; problem: EtsProjectProblem }
  | { ok: true; reviewRequired: true; candidates: readonly EtsProjectCandidate[]; skipped: number };

/** A group of any type the KNX form knows, for a person to search and choose from. */
export interface EtsGroup {
  readonly address: string;
  readonly name: string | null;
  readonly dpt: string;
  /** The names of the two ranges above it (“Blinds”, “Up and down”), outermost first. */
  readonly under: readonly string[];
  /** The file names this address more than once, so nobody can say which one is right. */
  readonly repeated: boolean;
}

export type EtsGroupsResult =
  | { ok: false; problem: EtsProjectProblem }
  | { ok: true; groups: readonly EtsGroup[]; skipped: number };

const MAX_GROUPS = 4096;
const INSTALLATION = 'KNX/Project/Installations/Installation';
const GROUP =
  /^KNX\/Project\/Installations\/Installation\/GroupAddresses\/GroupRanges(?:\/GroupRange)+\/GroupAddress$/;
/** How deep the first `GroupRange` sits: KNX, Project, Installations, Installation, GroupAddresses, GroupRanges. */
const RANGE_DEPTH = 7;
const NAMESPACE = /^http:\/\/knx\.org\/xml\/project\/(?:11|14|20|21|22|23)$/;

function displayName(raw: string | undefined): string | null {
  if (!raw || raw.length > 256) return null;
  const name = raw.replace(/[\p{Cc}\p{Cf}\p{Z}]+/gu, ' ').trim();
  if (!name || name.length > 80 || /[<>]|:\/\/|[a-f0-9]{32}/i.test(name)) return null;
  // Don't pin the entire project XML in memory behind one small substring.
  return redactActivitySecrets(name) === name ? Array.from(name).join('') : null;
}

type Attributes = ReadonlyMap<string, string>;

function checkProtection(attrs: Attributes) {
  for (const [key, value] of attrs) {
    if (!/password|encrypt|protect/i.test(key) || !value) continue;
    if (/(?:protected|encrypted)$/i.test(key) && /^(?:false|0)$/i.test(value)) continue;
    rejectEts('protected');
  }
}

/** Check the two documents belong to the same project before offering any groups. */
function projectDocument(
  xml: string,
  projectId: string,
  onGroup?: (attrs: Attributes, under: readonly string[]) => void,
): string {
  let namespace = '';
  let project = false;
  let found = false;
  const ranges: (string | null)[] = [];
  scanEtsXml(xml, (path, attrs) => {
    const tag = path[path.length - 1];
    if (path.length === 1) {
      if (tag !== 'KNX') rejectEts('not_project');
      namespace = attrs.get('xmlns') ?? '';
      if (!NAMESPACE.test(namespace)) rejectEts('unsupported');
      checkProtection(attrs);
      return;
    }
    if (tag && /^(?:Project)?(?:Password|PasswordHash|Encryption|EncryptedData|Protection)$/i.test(tag))
      rejectEts('protected');
    if (path[1] !== 'Project') rejectEts('unsupported');
    if (tag === 'Project') {
      if (project || path.length !== 2 || attrs.get('Id') !== projectId) rejectEts();
      project = true;
      checkProtection(attrs);
    }
    if (tag === 'ProjectInformation' || tag === 'Installation') {
      if (found || path.join('/') !== (onGroup ? INSTALLATION : 'KNX/Project/ProjectInformation'))
        rejectEts('unsupported');
      checkProtection(attrs);
      found = true;
    }
    if (tag === 'GroupAddress') {
      if (!found || !onGroup || !GROUP.test(path.join('/'))) rejectEts('unsupported');
      onGroup(
        attrs,
        ranges.slice(0, path.length - RANGE_DEPTH).filter((name) => name !== null),
      );
    }
    if (tag === 'GroupRange' && path.length >= RANGE_DEPTH) {
      ranges.length = path.length - RANGE_DEPTH;
      ranges.push(displayName(attrs.get('Name')));
    }
  });
  if (!found) rejectEts('unsupported');
  return namespace;
}

/** `DPST-9-1` as KNX writes it (`9.001`). Only an explicit subtype counts: a list or a main type alone says too little. */
function datapoint(type: string | undefined): string | null {
  const [, main, sub] = /^DPST-([1-9]\d{0,2})-(\d{1,3})$/.exec(type ?? '') ?? [];
  return main && sub ? `${main}.${sub.padStart(3, '0')}` : null;
}

/** Every group of one of `types`, in the order of the project. */
function projectGroups(bytes: Uint8Array, types: ReadonlySet<string>) {
  const archive = openEtsProject(bytes);
  const namespace = projectDocument(archive.information(), archive.id);
  const counts = new Map<string, number>();
  const groups: Omit<EtsGroup, 'repeated'>[] = [];
  let total = 0;
  const installation = projectDocument(archive.installation(), archive.id, (attrs, under) => {
    if (++total > MAX_GROUPS) rejectEts('too_big');
    const raw = attrs.get('Address') ?? '';
    // Zero is reserved for broadcast. ETS encodes all three address styles as a 16-bit integer.
    if (!/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > 65535) rejectEts();
    const value = Number(raw);
    const address = [value >>> 11, (value >>> 8) & 7, value & 255].join('/');
    counts.set(address, (counts.get(address) ?? 0) + 1);
    // Main types without an explicit subtype, conflicting lists and secured groups stay out.
    const dpt = datapoint(attrs.get('DatapointType'));
    if (!dpt || !types.has(dpt)) return;
    const security = attrs.get('Security');
    if (security !== undefined && security !== 'Off' && security !== 'Auto') return;
    groups.push({ address, name: displayName(attrs.get('Name')), dpt, under: under.slice(-2) });
  });
  if (installation !== namespace) rejectEts('unsupported');
  if (!groups.length) rejectEts('no_candidates');
  return {
    groups: groups.map((group) => ({ ...group, repeated: (counts.get(group.address) ?? 0) > 1 })),
    skipped: total - groups.length,
  };
}

function problemOf(error: unknown): { ok: false; problem: EtsProjectProblem } {
  return { ok: false, problem: error instanceof EtsProjectError ? error.problem : 'invalid' };
}

const LIGHT_TYPES: ReadonlySet<string> = new Set(['1.001', '5.001']);

/**
 * Preview a ZIP already in memory. Pass all existing KNX addresses (including feedback) in Home's
 * three-level form. Never pair two addresses, suggest a direction or produce a Home write here.
 */
export function parseEtsProject(
  bytes: Uint8Array,
  existingAddresses: readonly string[] = [],
): EtsProjectResult {
  try {
    const { groups, skipped } = projectGroups(bytes, LIGHT_TYPES);
    const used = new Set(existingAddresses);
    const candidates = groups.map(({ address, name, dpt, repeated }) => {
      const alreadyMapped = used.has(address);
      return {
        address,
        name,
        dpt: dpt === '1.001' ? ('1.001' as const) : ('5.001' as const),
        duplicate: alreadyMapped || repeated,
        alreadyMapped,
      };
    });
    return { ok: true, reviewRequired: true, candidates, skipped };
  } catch (error) {
    return problemOf(error);
  }
}

/** The groups of `types` in a project already in memory. Which address does what stays the person's to say. */
export function parseEtsGroups(bytes: Uint8Array, types: ReadonlySet<string>): EtsGroupsResult {
  try {
    return { ok: true, ...projectGroups(bytes, types) };
  } catch (error) {
    return problemOf(error);
  }
}

/** The picker must stop at the requested byte count even when the device can't report a size. */
async function readFile<T>(
  file: HomeMoveFileSource,
  parse: (bytes: Uint8Array) => T,
): Promise<T | { ok: false; problem: EtsProjectProblem }> {
  try {
    if (!/\.knxproj$/i.test(file.name)) return { ok: false, problem: 'not_project' };
    if (file.size !== null && file.size > ETS_PROJECT_MAX_BYTES) return { ok: false, problem: 'too_big' };
    const bytes = await file.read(ETS_PROJECT_MAX_BYTES + 1);
    if (bytes.length > ETS_PROJECT_MAX_BYTES) return { ok: false, problem: 'too_big' };
    if (file.size !== null && file.size !== bytes.length) return { ok: false, problem: 'unreadable' };
    return parse(bytes);
  } catch {
    return { ok: false, problem: 'unreadable' };
  }
}

export function readEtsProject(
  file: HomeMoveFileSource,
  existingAddresses: readonly string[] = [],
): Promise<EtsProjectResult> {
  return readFile(file, (bytes) => parseEtsProject(bytes, existingAddresses));
}

export function readEtsGroups(
  file: HomeMoveFileSource,
  types: ReadonlySet<string>,
): Promise<EtsGroupsResult> {
  return readFile(file, (bytes) => parseEtsGroups(bytes, types));
}
