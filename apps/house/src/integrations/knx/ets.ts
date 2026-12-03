// ETS project and group address import parsers:
// - ETS Group Address Export XML (`.xml`, unencrypted)
// - ETS Group Address Export CSV (`.csv`, EN/NL/DE/FR, `,`/`;`/`\t`, 3-level or flat)
// - Unencrypted ETS Project ZIP (`.knxproj`, via `fflate` + `fast-xml-parser`), including ETS 6 `<Function>` blocks
//   and `<ComObjectInstanceRef>` DPT fallbacks. Password-protected `.knxproj` files are detected and refused cleanly.
import { XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import { normalizeDpt } from './dpt.js';
import { normalizeGroupAddress } from './protocol.js';

export interface EtsGroupAddress {
  /** ETS XML Id when available (e.g. `P-01A2-0_GA-1`), else null. */
  id: string | null;
  /** Canonical 3-level group address (`1/0/1`). */
  address: string;
  name: string;
  /** Normalized DPT (`1.001`, `5.001`, `9.001`, ...), or null when omitted. */
  dpt: string | null;
  /** Enclosing GroupRange names from outermost to innermost (e.g. `['Lighting', 'Living room']`). */
  groupPath: string[];
  description: string | null;
}

export interface EtsFunctionRef {
  /** Canonical 3-level group address (`1/0/1`). */
  address: string;
  /** ETS 6 `GroupAddressRef/@Role` attribute (e.g. `SwitchOnOff`, `InfoOnOff`, `DimmingValue`). */
  role: string | null;
}

export interface EtsFunction {
  id: string;
  name: string;
  /** ETS function type code (e.g. `FT-1`, `FT-6`, `FT-7`, `FT-8`, `FT-9`, or custom). */
  type: string | null;
  /** Nearest enclosing Room / Corridor / Stairway / Space name. */
  roomName: string | null;
  groupAddresses: EtsFunctionRef[];
}

export interface EtsProject {
  format: 'xml' | 'csv' | 'knxproj';
  name: string | null;
  groupAddresses: EtsGroupAddress[];
  functions: EtsFunction[];
}

export type EtsParseResult =
  | { ok: true; project: EtsProject }
  | { ok: false; reason: 'password_protected' | 'invalid_file' | 'empty'; detail: string | null };

const MAX_EXTRACTED_ENTRY_BYTES = 32 * 1024 * 1024;
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: true,
  allowBooleanAttributes: true,
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function asRec(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function attrStr(obj: Record<string, unknown> | null, key: string): string | null {
  if (!obj) return null;
  const v = obj[`@_${key}`];
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  );
}

/**
 * Scans ZIP Local File Headers and Central Directory Headers for encrypted entries
 * (general purpose bit flag bit 0 or WinZip AES compression method 99).
 */
function zipHasEncryptedEntry(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Check local file headers (0x04034b50) and central directory headers (0x02014b50).
  for (let i = 0; i + 30 <= bytes.length; i++) {
    if (bytes[i] !== 0x50 || bytes[i + 1] !== 0x4b) continue;
    const b2 = bytes[i + 2];
    const b3 = bytes[i + 3];
    if (b2 === 0x03 && b3 === 0x04) {
      const flags = view.getUint16(i + 6, true);
      const method = view.getUint16(i + 8, true);
      if ((flags & 0x0001) !== 0 || method === 99) return true;
    } else if (b2 === 0x01 && b3 === 0x02 && i + 46 <= bytes.length) {
      const flags = view.getUint16(i + 8, true);
      const method = view.getUint16(i + 10, true);
      if ((flags & 0x0001) !== 0 || method === 99) return true;
    }
  }
  return false;
}

/** Detects file kind by content magic bytes and filename, then parses ETS group addresses and functions. */
export function parseEtsFile(fileName: string, bytes: Uint8Array): EtsParseResult {
  if (bytes.length === 0) {
    return { ok: false, reason: 'empty', detail: null };
  }
  const lowerName = fileName.trim().toLowerCase();

  if (isZipMagic(bytes) || lowerName.endsWith('.knxproj') || lowerName.endsWith('.zip')) {
    return parseKnxProj(bytes);
  }

  const text = stripBom(utf8Decoder.decode(bytes)).trimStart();
  if (!text) {
    return { ok: false, reason: 'empty', detail: null };
  }
  if (text.startsWith('<') || lowerName.endsWith('.xml')) {
    return parseGroupAddressXml(text);
  }
  return parseGroupAddressCsv(text);
}

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

// ---------------------------------------------------------------------------------------------------------------
// 1. ETS Group Address Export XML (`.xml`)
// ---------------------------------------------------------------------------------------------------------------

export function parseGroupAddressXml(xmlText: string): EtsParseResult {
  let doc: unknown;
  try {
    doc = xmlParser.parse(xmlText);
  } catch (err) {
    return {
      ok: false,
      reason: 'invalid_file',
      detail: err instanceof Error ? err.message.slice(0, 200) : 'XML parse error',
    };
  }

  const root = asRec(doc);
  if (!root) return { ok: false, reason: 'invalid_file', detail: null };

  // Support standard `<GroupAddress-Export>` as well as raw `<KNX>` project XML directly.
  const gaExport = asRec(root['GroupAddress-Export']);
  if (gaExport) {
    const out: EtsGroupAddress[] = [];
    collectGroupRanges(gaExport, [], out);
    if (out.length === 0) return { ok: false, reason: 'empty', detail: null };
    return {
      ok: true,
      project: { format: 'xml', name: null, groupAddresses: out, functions: [] },
    };
  }

  if (asRec(root.KNX)) {
    const parsed = parseKnxProjectXml(xmlText, 'xml');
    return parsed;
  }

  return { ok: false, reason: 'invalid_file', detail: 'Not an ETS GroupAddress-Export XML file' };
}

function lookupFallbackDpt(
  id: string | null,
  fallbackDptByGaId?: ReadonlyMap<string, string>,
): string | null {
  if (!id || !fallbackDptByGaId) return null;
  const direct = fallbackDptByGaId.get(id);
  if (direct) return direct;
  // ETS 6 (schema 20+) stores short ids (`GA-4`) in ComObjectInstanceRef/@Links while GroupAddress/@Id is `P-xxxx-0_GA-4`.
  const sep = id.lastIndexOf('_');
  if (sep > 0) {
    return fallbackDptByGaId.get(id.slice(sep + 1)) ?? null;
  }
  return null;
}

function collectGroupRanges(
  container: Record<string, unknown>,
  path: string[],
  out: EtsGroupAddress[],
  idToAddress?: Map<string, string>,
  fallbackDptByGaId?: ReadonlyMap<string, string>,
): void {
  for (const rawRange of asArray(container.GroupRange)) {
    const range = asRec(rawRange);
    if (!range) continue;
    const rangeName = attrStr(range, 'Name');
    const nextPath = rangeName ? [...path, rangeName] : path;
    collectGroupRanges(range, nextPath, out, idToAddress, fallbackDptByGaId);
  }

  for (const rawGa of asArray(container.GroupAddress)) {
    const ga = asRec(rawGa);
    if (!ga) continue;
    const rawAddr = attrStr(ga, 'Address');
    if (!rawAddr) continue;
    const address = normalizeGroupAddress(rawAddr);
    if (!address) continue;
    const id = attrStr(ga, 'Id');
    if (id && idToAddress) idToAddress.set(id, address);
    const name = attrStr(ga, 'Name') ?? address;
    const rawDpt = attrStr(ga, 'DPTs') ?? attrStr(ga, 'DatapointType');
    const dpt = normalizeDpt(rawDpt) ?? lookupFallbackDpt(id, fallbackDptByGaId);
    const description = attrStr(ga, 'Description');
    out.push({ id, address, name, dpt, groupPath: path, description });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 2. ETS Group Address Export CSV (`.csv`)
// ---------------------------------------------------------------------------------------------------------------

const MAIN_HEADERS = new Set(['main', 'hoofdgroep', 'hauptgruppe', 'groupe principal', 'gruppo principale']);
const MIDDLE_HEADERS = new Set([
  'middle',
  'middengroep',
  'mittelgruppe',
  'groupe médian',
  'gruppo intermedio',
]);
const SUB_HEADERS = new Set([
  'sub',
  'subgroep',
  'untergruppe',
  'sous-groupe',
  'group name',
  'groepsnaam',
  'gruppenname',
  'name',
  'naam',
]);
const ADDR_HEADERS = new Set(['address', 'adres', 'adresse', 'indirizzo', 'group address']);
const DPT_HEADERS = new Set([
  'datapointtype',
  'datapoint type',
  'datapunttype',
  'datentyp',
  'dpt',
  'dpts',
  'type de point de données',
]);
const DESC_HEADERS = new Set(['description', 'beschrijving', 'omschrijving', 'beschreibung']);

const RANGE_ADDR_RE = /^\d+\/(?:-\/-|-|\d+\/-)$/;
const CONCRETE_ADDR_RE = /^\d+\/\d+(?:\/\d+)?$/;

export function parseGroupAddressCsv(csvText: string): EtsParseResult {
  const lines = splitCsvLines(csvText);
  if (lines.length === 0) return { ok: false, reason: 'empty', detail: null };

  const delimiter = detectCsvDelimiter(lines[0] as string);
  const rows = lines.map((line) => parseCsvRow(line, delimiter));
  if (rows.length === 0) return { ok: false, reason: 'empty', detail: null };

  const headerIdx = findCsvHeaderIndices(rows[0] as string[]);
  const startRow = headerIdx.hasHeader ? 1 : 0;
  const cols = headerIdx.hasHeader ? headerIdx : inferCsvColumnIndices(rows);

  if (cols.address < 0) {
    return { ok: false, reason: 'invalid_file', detail: 'No KNX group address column found in CSV' };
  }

  let currentMain: string | null = null;
  let currentMiddle: string | null = null;
  const out: EtsGroupAddress[] = [];

  for (let i = startRow; i < rows.length; i++) {
    const row = rows[i] as string[];
    const cell = (idx: number): string => (idx >= 0 && idx < row.length ? (row[idx] ?? '').trim() : '');
    const main = cell(cols.main);
    const middle = cell(cols.middle);
    const sub = cell(cols.sub);
    const rawAddr = cell(cols.address);
    const rawDpt = cell(cols.dpt);
    const desc = cell(cols.description) || null;

    if (!rawAddr) {
      if (main && !middle && !sub) {
        currentMain = main;
        currentMiddle = null;
      } else if (middle && !sub) {
        currentMiddle = middle;
      }
      continue;
    }

    if (RANGE_ADDR_RE.test(rawAddr)) {
      if (rawAddr.endsWith('/-/-') || !rawAddr.includes('/', rawAddr.indexOf('/') + 1)) {
        if (main || sub) currentMain = main || sub;
        currentMiddle = null;
      } else {
        if (middle || sub) currentMiddle = middle || sub;
      }
      continue;
    }

    const address = normalizeGroupAddress(rawAddr);
    if (!address) continue;

    if (main && cols.main >= 0 && cols.main !== cols.sub) currentMain = main;
    if (middle && cols.middle >= 0 && cols.middle !== cols.sub) currentMiddle = middle;

    const name = sub || middle || main || address;
    const groupPath: string[] = [];
    if (currentMain && currentMain !== name) groupPath.push(currentMain);
    if (currentMiddle && currentMiddle !== name) groupPath.push(currentMiddle);

    out.push({
      id: null,
      address,
      name,
      dpt: normalizeDpt(rawDpt),
      groupPath,
      description: desc,
    });
  }

  if (out.length === 0) return { ok: false, reason: 'empty', detail: null };
  return {
    ok: true,
    project: { format: 'csv', name: null, groupAddresses: out, functions: [] },
  };
}

function splitCsvLines(text: string): string[] {
  const lines: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '""';
        i++;
      } else {
        inQuotes = !inQuotes;
        cur += ch;
      }
    } else if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (cur.trim().length > 0) lines.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) lines.push(cur);
  return lines;
}

function detectCsvDelimiter(firstLine: string): string {
  const counts: [string, number][] = [
    [';', 0],
    [',', 0],
    ['\t', 0],
  ];
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i] as string;
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      for (const pair of counts) {
        if (pair[0] === ch) pair[1]++;
      }
    }
  }
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0] && counts[0][1] > 0 ? counts[0][0] : ',';
}

function parseCsvRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

interface CsvColumns {
  hasHeader: boolean;
  main: number;
  middle: number;
  sub: number;
  address: number;
  dpt: number;
  description: number;
}

function findCsvHeaderIndices(headerRow: string[]): CsvColumns {
  let main = -1;
  let middle = -1;
  let sub = -1;
  let address = -1;
  let dpt = -1;
  let description = -1;

  for (let i = 0; i < headerRow.length; i++) {
    const norm = (headerRow[i] ?? '').trim().toLowerCase();
    if (main < 0 && MAIN_HEADERS.has(norm)) main = i;
    else if (middle < 0 && MIDDLE_HEADERS.has(norm)) middle = i;
    else if (sub < 0 && SUB_HEADERS.has(norm)) sub = i;
    else if (address < 0 && ADDR_HEADERS.has(norm)) address = i;
    else if (dpt < 0 && DPT_HEADERS.has(norm)) dpt = i;
    else if (description < 0 && DESC_HEADERS.has(norm)) description = i;
  }

  const hasHeader = address >= 0 && (sub >= 0 || main >= 0);
  return { hasHeader, main, middle, sub, address, dpt, description };
}

function inferCsvColumnIndices(rows: string[][]): CsvColumns {
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  let address = -1;
  let dpt = -1;
  for (let c = 0; c < maxCols; c++) {
    let addrHits = 0;
    let dptHits = 0;
    for (const r of rows) {
      const val = (r[c] ?? '').trim();
      if (CONCRETE_ADDR_RE.test(val) || RANGE_ADDR_RE.test(val)) addrHits++;
      if (normalizeDpt(val) !== null) dptHits++;
    }
    if (address < 0 && addrHits > 0) address = c;
    else if (dpt < 0 && dptHits > 0 && c !== address) dpt = c;
  }
  const main = address >= 3 ? 0 : address === 2 ? 0 : -1;
  const middle = address >= 3 ? 1 : -1;
  const sub = address >= 1 ? address - 1 : 0;
  return { hasHeader: false, main, middle, sub, address, dpt, description: -1 };
}

// ---------------------------------------------------------------------------------------------------------------
// 3. ETS Project Archive (`.knxproj`)
// ---------------------------------------------------------------------------------------------------------------

export function parseKnxProj(bytes: Uint8Array): EtsParseResult {
  if (!isZipMagic(bytes)) {
    return { ok: false, reason: 'invalid_file', detail: 'Not a valid .knxproj ZIP archive' };
  }
  if (zipHasEncryptedEntry(bytes)) {
    return { ok: false, reason: 'password_protected', detail: null };
  }

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter(file) {
        if (file.originalSize > MAX_EXTRACTED_ENTRY_BYTES) return false;
        const name = file.name.replaceAll('\\', '/');
        return (
          /^P-[^/]+\/0\.xml$/i.test(name) ||
          /^P-[^/]+\/project\.xml$/i.test(name) ||
          /^P-[^/]+\.zip$/i.test(name)
        );
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/encrypt|password|unsupported compression/i.test(msg)) {
      return { ok: false, reason: 'password_protected', detail: null };
    }
    return { ok: false, reason: 'invalid_file', detail: msg.slice(0, 200) };
  }

  const names = Object.keys(entries);
  const projectXmlPath = names.find((n) => /^P-[^/]+\/0\.xml$/i.test(n.replaceAll('\\', '/')));
  const metaXmlPath = names.find((n) => /^P-[^/]+\/project\.xml$/i.test(n.replaceAll('\\', '/')));
  const innerZipPath = names.find((n) => /^P-[^/]+\.zip$/i.test(n.replaceAll('\\', '/')));

  let zeroXmlBytes: Uint8Array | null = projectXmlPath ? (entries[projectXmlPath] ?? null) : null;

  // ETS 5/6 stores password-protected project data in a nested encrypted `P-XXXX.zip`.
  if (!zeroXmlBytes && innerZipPath) {
    const innerBytes = entries[innerZipPath];
    if (!innerBytes || zipHasEncryptedEntry(innerBytes)) {
      return { ok: false, reason: 'password_protected', detail: null };
    }
    try {
      const innerEntries = unzipSync(innerBytes, {
        filter(file) {
          return file.originalSize <= MAX_EXTRACTED_ENTRY_BYTES && /(?:^|\/)0\.xml$/i.test(file.name);
        },
      });
      const innerZero = Object.keys(innerEntries).find((n) => /(?:^|\/)0\.xml$/i.test(n));
      zeroXmlBytes = innerZero ? (innerEntries[innerZero] ?? null) : null;
    } catch {
      return { ok: false, reason: 'password_protected', detail: null };
    }
  }

  if (!zeroXmlBytes) {
    // Check if project.xml itself declares password protection (PasswordHash attribute).
    if (metaXmlPath && entries[metaXmlPath]) {
      const metaText = utf8Decoder.decode(entries[metaXmlPath]);
      if (/PasswordHash\s*=\s*"[^"]+"/i.test(metaText)) {
        return { ok: false, reason: 'password_protected', detail: null };
      }
    }
    return { ok: false, reason: 'invalid_file', detail: 'Missing project data (0.xml) in .knxproj' };
  }

  let projectName: string | null = null;
  if (metaXmlPath && entries[metaXmlPath]) {
    try {
      const metaDoc = asRec(xmlParser.parse(stripBom(utf8Decoder.decode(entries[metaXmlPath]))));
      const knx = asRec(metaDoc?.KNX);
      const proj = asRec(asArray(knx?.Project)[0]);
      const info = asRec(proj?.ProjectInformation);
      projectName = attrStr(info, 'Name');
    } catch {
      // Optional metadata; ignore malformed project.xml when 0.xml is valid.
    }
  }

  const res = parseKnxProjectXml(stripBom(utf8Decoder.decode(zeroXmlBytes)), 'knxproj');
  if (res.ok && projectName && !res.project.name) {
    res.project.name = projectName;
  }
  return res;
}

function parseKnxProjectXml(xmlText: string, format: 'xml' | 'knxproj'): EtsParseResult {
  let doc: unknown;
  try {
    doc = xmlParser.parse(xmlText);
  } catch (err) {
    return {
      ok: false,
      reason: 'invalid_file',
      detail: err instanceof Error ? err.message.slice(0, 200) : 'XML parse error',
    };
  }

  const root = asRec(doc);
  const knx = asRec(root?.KNX);
  const proj = asRec(asArray(knx?.Project)[0]);
  if (!proj) {
    return { ok: false, reason: 'invalid_file', detail: 'Missing <KNX><Project> element' };
  }

  const projectInfo = asRec(proj.ProjectInformation);
  const projectName = attrStr(projectInfo, 'Name');
  const installations = asRec(proj.Installations);
  const installationList = asArray(installations?.Installation);

  const groupAddresses: EtsGroupAddress[] = [];
  const functions: EtsFunction[] = [];
  const idToAddress = new Map<string, string>();

  for (const rawInst of installationList) {
    const inst = asRec(rawInst);
    if (!inst) continue;

    // Fresh per-installation map so short Links ids (`GA-1`) never collide across installations.
    const fallbackDptByGaId = new Map<string, string>();

    // Pass 1: collect fallback DPTs from DeviceInstance ComObjectInstanceRefs when GA omits DatapointType.
    collectComObjectDpts(inst.Topology, fallbackDptByGaId);

    // Pass 2: collect GroupAddresses from GroupRanges.
    const gaContainer = asRec(inst.GroupAddresses);
    const groupRanges = asRec(gaContainer?.GroupRanges);
    if (groupRanges) {
      collectGroupRanges(groupRanges, [], groupAddresses, idToAddress, fallbackDptByGaId);
    }

    // Pass 3: collect ETS 6 `<Locations>` / ETS 5 `<Buildings>` functions and room names.
    if (inst.Locations) collectFunctionsFromTree(inst.Locations, null, idToAddress, functions);
    if (inst.Buildings) collectFunctionsFromTree(inst.Buildings, null, idToAddress, functions);
  }

  if (groupAddresses.length === 0) {
    return { ok: false, reason: 'empty', detail: null };
  }

  return {
    ok: true,
    project: { format, name: projectName, groupAddresses, functions },
  };
}

function collectComObjectDpts(node: unknown, out: Map<string, string>): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectComObjectDpts(item, out);
    return;
  }
  const rec = node as Record<string, unknown>;
  for (const rawRef of asArray(rec.ComObjectInstanceRef)) {
    const ref = asRec(rawRef);
    if (!ref) continue;
    const dpt = normalizeDpt(attrStr(ref, 'DatapointType'));
    if (!dpt) continue;
    // ETS 6 (schema 20+): space-separated short GA ids in `@Links` (e.g. `GA-1 GA-5`).
    const links = attrStr(ref, 'Links');
    if (links) {
      for (const linkId of links.split(/\s+/)) {
        if (linkId && !out.has(linkId)) out.set(linkId, dpt);
      }
    }
    // ETS 4/5 (schema <= 14): `<Connectors><Send GroupAddressRefId="..."/><Receive .../></Connectors>`.
    const connectors = asRec(ref.Connectors);
    if (connectors) {
      for (const dir of ['Send', 'Receive'] as const) {
        for (const rawConn of asArray(connectors[dir])) {
          const conn = asRec(rawConn);
          const gaRefId = attrStr(conn, 'GroupAddressRefId');
          if (gaRefId && !out.has(gaRefId)) out.set(gaRefId, dpt);
        }
      }
    }
  }
  for (const [k, v] of Object.entries(rec)) {
    if (k.startsWith('@_') || k === 'ComObjectInstanceRef') continue;
    if (v && typeof v === 'object') collectComObjectDpts(v, out);
  }
}

const ROOM_SPACE_TYPES = new Set(['room', 'corridor', 'stairway', 'distributionboard', 'hallway', 'garage']);

function collectFunctionsFromTree(
  node: unknown,
  currentRoom: string | null,
  idToAddress: ReadonlyMap<string, string>,
  out: EtsFunction[],
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectFunctionsFromTree(item, currentRoom, idToAddress, out);
    return;
  }
  const rec = node as Record<string, unknown>;

  for (const spaceTag of ['Space', 'BuildingPart'] as const) {
    for (const rawSpace of asArray(rec[spaceTag])) {
      const space = asRec(rawSpace);
      if (!space) continue;
      const spaceType = (attrStr(space, 'Type') ?? '').toLowerCase();
      const spaceName = attrStr(space, 'Name');
      const nextRoom =
        spaceName && ROOM_SPACE_TYPES.has(spaceType)
          ? spaceName
          : (currentRoom ??
            (spaceName && spaceType !== 'building' && spaceType !== 'floor' ? spaceName : null));
      collectFunctionsFromTree(space, nextRoom, idToAddress, out);
    }
  }

  for (const rawFn of asArray(rec.Function)) {
    const fn = asRec(rawFn);
    if (!fn) continue;
    const id = attrStr(fn, 'Id');
    const name = attrStr(fn, 'Name');
    if (!id || !name) continue;
    const refs: EtsFunctionRef[] = [];
    for (const rawRef of asArray(fn.GroupAddressRef)) {
      const ref = asRec(rawRef);
      if (!ref) continue;
      const refId = attrStr(ref, 'RefId');
      if (!refId) continue;
      const address = idToAddress.get(refId) ?? normalizeGroupAddress(refId);
      if (!address) continue;
      refs.push({ address, role: attrStr(ref, 'Role') });
    }
    if (refs.length > 0) {
      out.push({
        id,
        name,
        type: attrStr(fn, 'Type'),
        roomName: currentRoom,
        groupAddresses: refs,
      });
    }
  }
}
