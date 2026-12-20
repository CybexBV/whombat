/**
 * Local, in-memory ETS project review. Only the name, address and explicit datapoint type of a possible
 * light leave the file reader. A switch could also operate a gate. Neither its name nor its type tells
 * us whether it belongs to a light, or whether the address is for sending or for feedback.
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

const MAX_GROUPS = 4096;
const INSTALLATION = 'KNX/Project/Installations/Installation';
const GROUP =
  /^KNX\/Project\/Installations\/Installation\/GroupAddresses\/GroupRanges(?:\/GroupRange)+\/GroupAddress$/;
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
function projectDocument(xml: string, projectId: string, onGroup?: (attrs: Attributes) => void): string {
  let namespace = '';
  let project = false;
  let found = false;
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
      onGroup(attrs);
    }
  });
  if (!found) rejectEts('unsupported');
  return namespace;
}

/**
 * Preview a ZIP already in memory. Pass all existing KNX addresses (including feedback) in Home's
 * three-level form. Never pair two addresses, suggest a direction or produce a Home write here.
 */
export function parseEtsProject(
  bytes: Uint8Array,
  existingAddresses: readonly string[] = [],
): EtsProjectResult {
  try {
    const archive = openEtsProject(bytes);
    const namespace = projectDocument(archive.information(), archive.id);
    const counts = new Map<string, number>();
    const groups: Pick<EtsProjectCandidate, 'address' | 'name' | 'dpt'>[] = [];
    let total = 0;
    const installation = projectDocument(archive.installation(), archive.id, (attrs) => {
      if (++total > MAX_GROUPS) rejectEts('too_big');
      const raw = attrs.get('Address') ?? '';
      // Zero is reserved for broadcast. ETS encodes all three address styles as a 16-bit integer.
      if (!/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > 65535) rejectEts();
      const value = Number(raw);
      const address = [value >>> 11, (value >>> 8) & 7, value & 255].join('/');
      counts.set(address, (counts.get(address) ?? 0) + 1);
      const type = attrs.get('DatapointType');
      // Main types without an explicit subtype, conflicting lists and secured groups stay out.
      if (type !== 'DPST-1-1' && type !== 'DPST-5-1') return;
      const security = attrs.get('Security');
      if (security !== undefined && security !== 'Off' && security !== 'Auto') return;
      groups.push({
        address,
        name: displayName(attrs.get('Name')),
        dpt: type === 'DPST-1-1' ? '1.001' : '5.001',
      });
    });
    if (installation !== namespace) rejectEts('unsupported');
    if (!groups.length) rejectEts('no_candidates');
    const used = new Set(existingAddresses);
    const candidates = groups.map((group) => {
      const alreadyMapped = used.has(group.address);
      const duplicate = alreadyMapped || (counts.get(group.address) ?? 0) > 1;
      return { ...group, duplicate, alreadyMapped };
    });
    return { ok: true, reviewRequired: true, candidates, skipped: total - candidates.length };
  } catch (error) {
    return { ok: false, problem: error instanceof EtsProjectError ? error.problem : 'invalid' };
  }
}

/** The picker must stop at the requested byte count even when the device can't report a size. */
export async function readEtsProject(
  file: HomeMoveFileSource,
  existingAddresses: readonly string[] = [],
): Promise<EtsProjectResult> {
  try {
    if (!/\.knxproj$/i.test(file.name)) return { ok: false, problem: 'not_project' };
    if (file.size !== null && file.size > ETS_PROJECT_MAX_BYTES) return { ok: false, problem: 'too_big' };
    const bytes = await file.read(ETS_PROJECT_MAX_BYTES + 1);
    if (bytes.length > ETS_PROJECT_MAX_BYTES) return { ok: false, problem: 'too_big' };
    if (file.size !== null && file.size !== bytes.length) return { ok: false, problem: 'unreadable' };
    return parseEtsProject(bytes, existingAddresses);
  } catch {
    return { ok: false, problem: 'unreadable' };
  }
}
