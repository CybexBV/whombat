// Pure parser for Nibe's own Modbus register CSV exports: ModbusManager (F-series) and S-series pump USB exports.
import {
  NIBE_CSV_MAX_BYTES,
  type NibeModbusRegisterType,
  type NibeRegister,
  type NibeRegisterOption,
  type NibeTransportKind,
  type NibeValueSize,
  registerKey,
} from './schema.js';
import { fitsSize } from './value.js';

export type CsvParseResult =
  | { ok: true; model: string | null; registers: NibeRegister[]; skippedRows: number }
  | { ok: false; reason: string };

const SIZE_ALIASES: Readonly<Record<string, NibeValueSize>> = {
  // Nibe S-series USB export numeric "Size of variable" codes
  '1': 's8',
  '2': 's16',
  '3': 's32',
  '4': 'u8',
  '5': 'u16',
  '6': 'u32',
  // Named data type aliases (ModbusManager F-series and documented exports)
  s8: 's8',
  int8: 's8',
  sint: 's8',
  signed8: 's8',
  u8: 'u8',
  uint8: 'u8',
  usint: 'u8',
  unsigned8: 'u8',
  s16: 's16',
  int16: 's16',
  int: 's16',
  signed16: 's16',
  u16: 'u16',
  uint16: 'u16',
  uint: 'u16',
  word: 'u16',
  unsigned16: 'u16',
  s32: 's32',
  int32: 's32',
  dint: 's32',
  signed32: 's32',
  u32: 'u32',
  uint32: 'u32',
  udint: 'u32',
  dword: 'u32',
  unsigned32: 'u32',
};

const REGISTER_TYPE_ALIASES: Readonly<Record<string, NibeModbusRegisterType>> = {
  modbus_input_register: 'input',
  input_register: 'input',
  inputregister: 'input',
  input: 'input',
  ir: 'input',
  fc04: 'input',
  fc4: 'input',
  modbus_holding_register: 'holding',
  holding_register: 'holding',
  holdingregister: 'holding',
  holding: 'holding',
  hr: 'holding',
  fc03: 'holding',
  fc3: 'holding',
  modbus_coil: 'coil',
  coil: 'coil',
  fc01: 'coil',
  fc1: 'coil',
  modbus_discrete_input: 'discrete',
  discrete_input: 'discrete',
  discreteinput: 'discrete',
  discrete: 'discrete',
  fc02: 'discrete',
  fc2: 'discrete',
};

/** Untitled internal placeholders in S-series exports (e.g. `id:40004`). */
const UNTITLED_ID_RE = /^id:\s*\d+$/i;

/** Decodes CSV bytes as UTF-8 first, falling back to Windows-1252 (common for ModbusManager's °C byte 0xB0). */
export function decodeCsvBytes(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/** RFC 4180 CSV/TSV parser supporting quoted fields, doubled quotes and embedded newlines. */
function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows;
}

function normalizeHeader(cell: string): string {
  return cell
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ColumnMap {
  title: number;
  info: number;
  id: number;
  unit: number;
  size: number;
  factor: number;
  min: number;
  max: number;
  defaultVal: number;
  mode: number;
  registerType: number;
}

function mapColumns(headerRow: readonly string[]): ColumnMap | null {
  const cols: ColumnMap = {
    title: -1,
    info: -1,
    id: -1,
    unit: -1,
    size: -1,
    factor: -1,
    min: -1,
    max: -1,
    defaultVal: -1,
    mode: -1,
    registerType: -1,
  };

  headerRow.forEach((rawCell, index) => {
    const h = normalizeHeader(rawCell);
    if (!h) return;
    if (cols.title < 0 && (h === 'title' || h === 'name' || h === 'parameter' || h === 'variable')) {
      cols.title = index;
    } else if (cols.title < 0 && h === 'description') {
      cols.title = index;
    } else if (
      cols.info < 0 &&
      (h === 'info' || h === 'information' || h === 'comment' || h === 'notes' || h === 'description')
    ) {
      cols.info = index;
    } else if (
      cols.id < 0 &&
      (h === 'id' ||
        h === 'register' ||
        h === 'address' ||
        h === 'register id' ||
        h === 'register address' ||
        h === 'modbus register' ||
        h === 'modbus address' ||
        h === 'coil')
    ) {
      cols.id = index;
    } else if (
      cols.registerType < 0 &&
      (h === 'register type' ||
        h === 'type of register' ||
        h === 'modbus type' ||
        h === 'modbus register type' ||
        h === 'type')
    ) {
      cols.registerType = index;
    } else if (cols.unit < 0 && (h === 'unit' || h === 'unit of measurement')) {
      cols.unit = index;
    } else if (
      cols.size < 0 &&
      (h === 'size' ||
        h === 'size of variable' ||
        h === 'variable size' ||
        h === 'data type' ||
        h === 'datatype' ||
        h === 'format')
    ) {
      cols.size = index;
    } else if (
      cols.factor < 0 &&
      (h === 'factor' ||
        h === 'division factor' ||
        h === 'scale' ||
        h === 'scale factor' ||
        h === 'scaling' ||
        h === 'divisor')
    ) {
      cols.factor = index;
    } else if (cols.min < 0 && (h === 'min' || h === 'min value' || h === 'minimum')) {
      cols.min = index;
    } else if (cols.max < 0 && (h === 'max' || h === 'max value' || h === 'maximum')) {
      cols.max = index;
    } else if (cols.defaultVal < 0 && (h === 'default' || h === 'default value' || h === 'def')) {
      cols.defaultVal = index;
    } else if (
      cols.mode < 0 &&
      (h === 'mode' ||
        h === 'access' ||
        h === 'access mode' ||
        h === 'r/w' ||
        h === 'rw' ||
        h === 'read/write')
    ) {
      cols.mode = index;
    }
  });

  if (cols.id < 0 || cols.title < 0) return null;
  // Require at least one Nibe register metadata column so arbitrary two-column CSVs are rejected.
  if (cols.size < 0 && cols.factor < 0 && cols.mode < 0 && cols.registerType < 0) return null;
  return cols;
}

function detectHeader(
  text: string,
): { delimiter: string; headerIndex: number; columns: ColumnMap; rows: string[][] } | null {
  // Check tab first so tab-separated S-series exports are never mis-split on commas/semicolons inside Info.
  for (const delimiter of ['\t', ';', ',']) {
    const rows = parseCsvRows(text, delimiter);
    const limit = Math.min(rows.length, 30);
    for (let i = 0; i < limit; i++) {
      const row = rows[i];
      if (!row || row.length < 3) continue;
      const columns = mapColumns(row);
      if (columns) {
        return { delimiter, headerIndex: i, columns, rows };
      }
    }
  }
  return null;
}

const NIBE_MODEL_RE = /\b((?:F|S|VVM|SMO)\s?S?\d{2,4}(?:-\d{1,2})?)\b/i;

function extractModelHint(preambleRows: readonly string[][]): string | null {
  for (const row of preambleRows) {
    const joined = row.filter(Boolean).join(' ').trim();
    if (!joined) continue;
    const explicit = joined.match(/(?:model|product|pump)\s*[:=]\s*([A-Za-z0-9 _-]{2,40})/i);
    if (explicit?.[1]) return explicit[1].trim().slice(0, 80);
    const model = joined.match(NIBE_MODEL_RE);
    if (model?.[1]) return model[1].toUpperCase().replace(/\s+/g, ' ').slice(0, 80);
  }
  return null;
}

function parseIntCell(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned === '-' || cleaned.toLowerCase() === 'n/a') return null;
  if (!/^-?\d+$/.test(cleaned)) return null;
  const n = Number.parseInt(cleaned, 10);
  return Number.isSafeInteger(n) ? n : null;
}

function parseFactorCell(raw: string | undefined): number | null {
  if (!raw) return 1;
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned || cleaned === '-') return 1;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function parseSizeCell(raw: string | undefined, registerType: NibeModbusRegisterType): NibeValueSize | null {
  if (!raw?.trim()) {
    return registerType === 'coil' || registerType === 'discrete' ? 'u8' : 's16';
  }
  const normalized = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SIZE_ALIASES[normalized] ?? null;
}

function parseRegisterTypeCell(raw: string | undefined): NibeModbusRegisterType | null {
  if (!raw?.trim()) return null;
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .trim();
  return REGISTER_TYPE_ALIASES[normalized] ?? null;
}

function parseModeWritable(
  modeRaw: string | undefined,
  registerType: NibeModbusRegisterType | null,
  hasModeColumn: boolean,
): boolean {
  if (registerType === 'input' || registerType === 'discrete') return false;
  if (hasModeColumn && modeRaw !== undefined) {
    const m = modeRaw
      .trim()
      .toUpperCase()
      .replace(/[\s_-]+/g, '');
    if (m === 'R/W' || m === 'RW' || m === 'W' || m === 'READ/WRITE' || m === 'WRITE') return true;
    if (m === 'R' || m === 'RO' || m === 'READ' || m === 'READONLY') return false;
  }
  if (!hasModeColumn && (registerType === 'holding' || registerType === 'coil')) return true;
  return false;
}

function parseOptionsCandidate(
  rawCandidate: string,
  size: NibeValueSize,
  rawMin: number,
  rawMax: number,
): NibeRegisterOption[] | undefined {
  // Strip a leading prose header ending with ":" (e.g. "Menu 4: 0=Auto, 1=Manual") when it contains letters.
  const candidate = rawCandidate
    .trim()
    .replace(/^(?=[^:=]*[a-zA-Z])[^=]*?:\s*(?=-?\d+\s*[=:])/, '')
    .trim();

  const useEquals = candidate.includes('=');
  if (!useEquals && !candidate.includes(':')) return undefined;

  let segments = candidate
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Support space-separated `0=Off 1=On` lists inside a single segment when `=` is used.
  if (useEquals && segments.length === 1 && segments[0]) {
    const spaced = segments[0]
      .split(/(?=\s+-?\d+\s*=)/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (spaced.length >= 2) segments = spaced;
  }

  if (segments.length < 2 || segments.length > 64) return undefined;

  const entryRe = useEquals ? /^(-?\d+)\s*=\s*([^=]+)$/ : /^(-?\d+)\s*:\s*([^:=]+)$/;
  const options: NibeRegisterOption[] = [];
  const seenRaw = new Set<number>();
  const seenLabels = new Set<string>();

  for (const seg of segments) {
    const match = seg.match(entryRe);
    if (!match?.[1] || !match[2]) return undefined;
    const raw = Number.parseInt(match[1], 10);
    const label = match[2].replace(/\.$/, '').trim().slice(0, 120);
    if (!Number.isSafeInteger(raw) || !label) return undefined;
    if (/^\d+(?:\.\d+)?$/.test(label)) return undefined;
    if (!fitsSize(raw, size) || raw < rawMin || raw > rawMax) return undefined;
    if (seenRaw.has(raw)) return undefined;
    const uniqueLabel = seenLabels.has(label.toLowerCase()) ? `${label} (${raw})` : label;
    seenRaw.add(raw);
    seenLabels.add(uniqueLabel.toLowerCase());
    options.push({ raw, label: uniqueLabel });
  }

  return options.length >= 2 ? options : undefined;
}

/**
 * Extracts discrete enum choices from Nibe's Info descriptions only when the export provides explicit
 * Min/Max bounds and every choice fits inside them. Uses one consistent separator (`=` or `:`) after
 * stripping any prose prefix such as `"Menu 4: "` so menu numbers can never be mistaken for option codes.
 */
export function parseInfoOptions(
  info: string,
  size: NibeValueSize,
  factor: number,
  rawMin: number | null,
  rawMax: number | null,
): NibeRegisterOption[] | undefined {
  if (!info || factor !== 1) return undefined;
  if (rawMin === null || rawMax === null || rawMin >= rawMax) return undefined;

  // Try any parenthesised option list first so surrounding prose does not interfere, then fall back to the full text.
  for (const match of info.matchAll(/\(([^()]+)\)/g)) {
    const inner = match[1];
    if (!inner) continue;
    const parsed = parseOptionsCandidate(inner, size, rawMin, rawMax);
    if (parsed) return parsed;
  }

  return parseOptionsCandidate(info, size, rawMin, rawMax);
}

function cleanUnit(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '""') return null;
  if (trimmed === 'C' || trimmed === 'degC' || trimmed === '°c') return '°C';
  if (trimmed === 'F' || trimmed === 'degF' || trimmed === '°f') return '°F';
  return trimmed.slice(0, 32);
}

/**
 * Parses a Nibe ModbusManager (F-series) or S-series USB Modbus CSV/TSV export into normalized registers.
 */
export function parseNibeCsv(
  input: Uint8Array | string,
  opts: { transport: NibeTransportKind },
): CsvParseResult {
  if (typeof input !== 'string' && input.byteLength > NIBE_CSV_MAX_BYTES) {
    return { ok: false, reason: 'CSV file exceeds the 8 MiB limit.' };
  }
  const text =
    typeof input === 'string' ? (input.startsWith('\uFEFF') ? input.slice(1) : input) : decodeCsvBytes(input);
  if (!text.trim()) {
    return { ok: false, reason: 'CSV file is empty.' };
  }

  const detected = detectHeader(text);
  if (!detected) {
    return {
      ok: false,
      reason:
        'Could not find a Nibe register header row (expected Title, ID/Register, Size, Factor and Mode columns).',
    };
  }

  const { headerIndex, columns, rows } = detected;
  const model = extractModelHint(rows.slice(0, headerIndex));
  const registers: NibeRegister[] = [];
  const seenKeys = new Set<string>();
  let skippedRows = 0;

  for (let i = headerIndex + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.every((c) => !c)) continue;

    const id = parseIntCell(row[columns.id]);
    const title = (row[columns.title] ?? '').trim().slice(0, 120);
    if (id === null || id < 0 || id > 0xffff || !title || UNTITLED_ID_RE.test(title)) {
      skippedRows++;
      continue;
    }

    const parsedType = columns.registerType >= 0 ? parseRegisterTypeCell(row[columns.registerType]) : null;
    const writable = parseModeWritable(
      columns.mode >= 0 ? row[columns.mode] : undefined,
      parsedType,
      columns.mode >= 0,
    );
    const registerType: NibeModbusRegisterType = parsedType ?? (writable ? 'holding' : 'input');
    const size = parseSizeCell(columns.size >= 0 ? row[columns.size] : undefined, registerType);
    const factor = parseFactorCell(columns.factor >= 0 ? row[columns.factor] : undefined);
    if (!size || factor === null) {
      skippedRows++;
      continue;
    }

    let rawMin = columns.min >= 0 ? parseIntCell(row[columns.min]) : null;
    let rawMax = columns.max >= 0 ? parseIntCell(row[columns.max]) : null;
    const rawDefault = columns.defaultVal >= 0 ? parseIntCell(row[columns.defaultVal]) : null;
    // Exports often write 0/0 for unbounded sensors; only keep bounds when min < max.
    if (rawMin !== null && rawMax !== null && rawMin >= rawMax) {
      rawMin = null;
      rawMax = null;
    }
    if (rawMin !== null && !fitsSize(rawMin, size)) rawMin = null;
    if (rawMax !== null && !fitsSize(rawMax, size)) rawMax = null;

    const info = columns.info >= 0 ? (row[columns.info] ?? '').trim().slice(0, 400) : '';
    const unit = cleanUnit(columns.unit >= 0 ? row[columns.unit] : undefined);
    const options = writable ? parseInfoOptions(info, size, factor, rawMin, rawMax) : undefined;

    const reg: NibeRegister = {
      id,
      title,
      info,
      unit,
      size,
      factor,
      rawMin,
      rawMax,
      rawDefault,
      writable,
      registerType,
      ...(options ? { options } : {}),
    };

    const key = registerKey(opts.transport, reg);
    if (seenKeys.has(key)) {
      skippedRows++;
      continue;
    }
    seenKeys.add(key);
    registers.push(reg);
  }

  if (registers.length === 0) {
    return { ok: false, reason: 'No valid Nibe registers found in the CSV file.' };
  }

  return { ok: true, model, registers, skippedRows };
}
