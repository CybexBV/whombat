/**
 * Reads `turn.timing` lines from runner logs (files or stdin, including systemd `journalctl`
 * text and `-o json` output, raw `[runner]` stdout, or bare JSONL) and summarizes baseline
 * latency, engine overhead, peak pod memory, and prompt-cache read share per engine and pod
 * state (`warm` vs `opened` after idle). Turns that waited behind another turn are left out.
 */
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export type PodMode = 'warm' | 'opened' | 'none';

export interface PhaseOffsetsEntry {
  claim: number | null;
  ready: number | null;
  firstModelRequest: number | null;
  firstVisibleText: number | null;
  final: number | null;
}

export interface ModelCallEntry {
  startFromSendMs: number | null;
  startFromClaimMs: number;
  endFromSendMs: number | null;
  endFromClaimMs: number | null;
  overheadMs: number | null;
  usedSpare?: boolean;
}

export interface MemoryEntry {
  cgroupPath?: string;
  samples?: number;
  startCurrentBytes?: number | null;
  endCurrentBytes?: number | null;
  maxCurrentBytes?: number | null;
  cgroupPeakBytes?: number | null;
  peakBytes: number | null;
}

export interface UsageEntry {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cacheReadRatio: number | null;
  costUsd?: number;
}

export interface TimingLogEntry {
  v: 1;
  dispatchId: string;
  trigger: string;
  outcome: string;
  engine: string;
  provider: string;
  route: string;
  model: string | null;
  pod: PodMode;
  waited: boolean;
  attempt: number;
  resumed: boolean;
  sendAtMs: number | null;
  claimAtMs: number;
  fromSend: PhaseOffsetsEntry;
  fromClaim: PhaseOffsetsEntry;
  modelCalls: ModelCallEntry[];
  tools: unknown[];
  memory: MemoryEntry | null;
  usage: UsageEntry | null;
}

export interface MetricStats {
  count: number;
  p50: number | null;
  p90: number | null;
}

export interface SpareCallsSummary {
  used: number;
  fresh: number;
  sendToFirstVisibleTextSpareMs: MetricStats;
  sendToFirstVisibleTextFreshMs: MetricStats;
}

export interface GroupSummary {
  engine: string;
  pod: 'warm' | 'opened';
  turns: number;
  sendToFirstVisibleTextMs: MetricStats;
  overheadBeforeFirstRequestMs: MetricStats;
  overheadPerFurtherModelCallMs: MetricStats;
  peakPodMemoryBytes: MetricStats;
  cacheReadShare: MetricStats;
  spareCalls?: SpareCallsSummary;
}

export interface SummarizeOptions {
  engine?: string;
  provider?: string;
  route?: string;
  model?: string;
  trigger?: string;
  includeNonDone?: boolean;
}

export interface TimingReport {
  v: 1;
  totalRecords: number;
  includedTurns: number;
  excluded: {
    waited: number;
    nonDone: number;
    noPod: number;
    filtered: number;
  };
  filters: {
    engine: string | null;
    provider: string | null;
    route: string | null;
    model: string | null;
    trigger: string | null;
    includeNonDone: boolean;
  };
  groups: GroupSummary[];
}

const TIMING_TAG = /(?:^|[\s:])turn\.timing\s+(\{.*\})$/;
const ENGINE_ORDER = ['hermes', 'digger'];
const POD_ORDER: readonly ('warm' | 'opened')[] = ['warm', 'opened'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTimingEntry(value: unknown): value is TimingLogEntry {
  if (!isObject(value)) return false;
  if (value.v !== 1) return false;
  if (typeof value.dispatchId !== 'string' || typeof value.engine !== 'string') return false;
  if (value.pod !== 'warm' && value.pod !== 'opened' && value.pod !== 'none') return false;
  if (typeof value.waited !== 'boolean' || typeof value.outcome !== 'string') return false;
  if (!isObject(value.fromSend) || !isObject(value.fromClaim)) return false;
  if (!Array.isArray(value.modelCalls) || !Array.isArray(value.tools)) return false;
  return true;
}

function decodeJournalMessage(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && raw.every((n) => typeof n === 'number' && n >= 0 && n <= 255)) {
    return Buffer.from(raw).toString('utf8');
  }
  return null;
}

/** Extracts one `turn.timing` record from a runner, journalctl, or JSONL log line; returns null for other lines. */
export function parseTimingLine(line: string): TimingLogEntry | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isTimingEntry(parsed)) return parsed;
      if (isObject(parsed) && 'MESSAGE' in parsed) {
        const message = decodeJournalMessage(parsed.MESSAGE);
        if (message !== null) return parseTimingLine(message);
      }
    } catch {
      return null;
    }
    return null;
  }
  const match = TIMING_TAG.exec(trimmed);
  if (!match?.[1]) return null;
  try {
    const parsed: unknown = JSON.parse(match[1]);
    return isTimingEntry(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Extracts all `turn.timing` records from a multi-line log string. */
export function parseTimingLog(text: string): TimingLogEntry[] {
  const entries: TimingLogEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const entry = parseTimingLine(line);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** Linear-interpolated percentile (p in [0, 1]), or null when `values` is empty. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0] as number;
  const clamped = Math.min(1, Math.max(0, p));
  const pos = clamped * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const lower = sorted[lo] as number;
  const upper = sorted[hi] as number;
  return lower + (upper - lower) * (pos - lo);
}

function summarizeMetric(values: readonly number[], round: (n: number) => number): MetricStats {
  const p50 = percentile(values, 0.5);
  const p90 = percentile(values, 0.9);
  return {
    count: values.length,
    p50: p50 === null ? null : round(p50),
    p90: p90 === null ? null : round(p90),
  };
}

const roundInt = (n: number) => Math.round(n);
const roundRatio = (n: number) => Math.round(n * 10_000) / 10_000;

function cacheReadShareOf(usage: UsageEntry | null | undefined): number | null {
  if (!usage) return null;
  if (isFiniteNumber(usage.cacheReadRatio)) return usage.cacheReadRatio;
  if (isFiniteNumber(usage.cacheReadTokens) && isFiniteNumber(usage.inputTokens) && usage.inputTokens > 0) {
    return usage.cacheReadTokens / usage.inputTokens;
  }
  return null;
}

function compareGroup(a: GroupSummary, b: GroupSummary): number {
  const ea = ENGINE_ORDER.indexOf(a.engine);
  const eb = ENGINE_ORDER.indexOf(b.engine);
  if (ea !== eb) {
    if (ea === -1) return 1;
    if (eb === -1) return -1;
    return ea - eb;
  }
  if (a.engine !== b.engine) return a.engine.localeCompare(b.engine);
  return POD_ORDER.indexOf(a.pod) - POD_ORDER.indexOf(b.pod);
}

function matchesFilters(entry: TimingLogEntry, options: SummarizeOptions): boolean {
  if (options.engine && entry.engine !== options.engine) return false;
  if (options.provider && entry.provider !== options.provider) return false;
  if (options.route && entry.route !== options.route) return false;
  if (options.model && entry.model !== options.model) return false;
  if (options.trigger && entry.trigger !== options.trigger) return false;
  return true;
}

/** Summarizes parsed `turn.timing` entries by engine and pod state, excluding waited turns. */
export function summarizeTimings(
  entries: readonly TimingLogEntry[],
  options: SummarizeOptions = {},
): TimingReport {
  const excluded = { waited: 0, nonDone: 0, noPod: 0, filtered: 0 };
  const buckets = new Map<string, { engine: string; pod: 'warm' | 'opened'; items: TimingLogEntry[] }>();
  let includedTurns = 0;

  for (const entry of entries) {
    if (!matchesFilters(entry, options)) {
      excluded.filtered++;
      continue;
    }
    if (!options.includeNonDone && entry.outcome !== 'done') {
      excluded.nonDone++;
      continue;
    }
    if (entry.waited) {
      excluded.waited++;
      continue;
    }
    if (entry.pod !== 'warm' && entry.pod !== 'opened') {
      excluded.noPod++;
      continue;
    }
    includedTurns++;
    const key = `${entry.engine}\0${entry.pod}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { engine: entry.engine, pod: entry.pod, items: [] };
      buckets.set(key, bucket);
    }
    bucket.items.push(entry);
  }

  const groups: GroupSummary[] = [];
  for (const bucket of buckets.values()) {
    const sendToFirst: number[] = [];
    const sendToFirstSpare: number[] = [];
    const sendToFirstFresh: number[] = [];
    const preFirstReq: number[] = [];
    const furtherOverheads: number[] = [];
    const peakMem: number[] = [];
    const cacheShares: number[] = [];
    let spareUsed = 0;
    let spareFresh = 0;

    for (const item of bucket.items) {
      if (isFiniteNumber(item.fromSend.firstVisibleText)) {
        sendToFirst.push(item.fromSend.firstVisibleText);
        const firstCall = item.modelCalls[0];
        if (firstCall?.usedSpare === true) sendToFirstSpare.push(item.fromSend.firstVisibleText);
        else if (firstCall?.usedSpare === false) sendToFirstFresh.push(item.fromSend.firstVisibleText);
      }
      if (isFiniteNumber(item.fromClaim.firstModelRequest))
        preFirstReq.push(item.fromClaim.firstModelRequest);
      for (const call of item.modelCalls) {
        if (call?.usedSpare === true) spareUsed += 1;
        else if (call?.usedSpare === false) spareFresh += 1;
      }
      for (const call of item.modelCalls.slice(1)) {
        if (isFiniteNumber(call?.overheadMs)) furtherOverheads.push(call.overheadMs);
      }
      if (isFiniteNumber(item.memory?.peakBytes)) peakMem.push(item.memory.peakBytes);
      const ratio = cacheReadShareOf(item.usage);
      if (ratio !== null) cacheShares.push(ratio);
    }

    const hasSpareData = spareUsed + spareFresh > 0;
    groups.push({
      engine: bucket.engine,
      pod: bucket.pod,
      turns: bucket.items.length,
      sendToFirstVisibleTextMs: summarizeMetric(sendToFirst, roundInt),
      overheadBeforeFirstRequestMs: summarizeMetric(preFirstReq, roundInt),
      overheadPerFurtherModelCallMs: summarizeMetric(furtherOverheads, roundInt),
      peakPodMemoryBytes: summarizeMetric(peakMem, roundInt),
      cacheReadShare: summarizeMetric(cacheShares, roundRatio),
      ...(hasSpareData
        ? {
            spareCalls: {
              used: spareUsed,
              fresh: spareFresh,
              sendToFirstVisibleTextSpareMs: summarizeMetric(sendToFirstSpare, roundInt),
              sendToFirstVisibleTextFreshMs: summarizeMetric(sendToFirstFresh, roundInt),
            },
          }
        : {}),
    });
  }
  groups.sort(compareGroup);

  return {
    v: 1,
    totalRecords: entries.length,
    includedTurns,
    excluded,
    filters: {
      engine: options.engine ?? null,
      provider: options.provider ?? null,
      route: options.route ?? null,
      model: options.model ?? null,
      trigger: options.trigger ?? null,
      includeNonDone: Boolean(options.includeNonDone),
    },
    groups,
  };
}

function formatMs(ms: number | null): string {
  if (ms === null) return '-';
  if (Math.abs(ms) >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '-';
  const mib = bytes / (1024 * 1024);
  if (mib >= 10) return `${Math.round(mib)} MiB`;
  if (mib >= 1) return `${mib.toFixed(1)} MiB`;
  return `${Math.round(bytes / 1024)} KiB`;
}

function formatPct(ratio: number | null): string {
  if (ratio === null) return '-';
  return `${Math.round(ratio * 100)}%`;
}

function formatPair(stats: MetricStats, fmt: (n: number | null) => string, showCount = false): string {
  if (stats.count === 0) return '-';
  const base = `${fmt(stats.p50)} / ${fmt(stats.p90)}`;
  return showCount ? `${base} (n=${stats.count})` : base;
}

/** Formats a `TimingReport` as a short aligned plain-text table. */
export function formatTimingTable(report: TimingReport): string {
  const excludedParts: string[] = [];
  if (report.excluded.waited > 0) excludedParts.push(`${report.excluded.waited} waited`);
  if (report.excluded.nonDone > 0) excludedParts.push(`${report.excluded.nonDone} non-done`);
  if (report.excluded.noPod > 0) excludedParts.push(`${report.excluded.noPod} no-pod`);
  if (report.excluded.filtered > 0) excludedParts.push(`${report.excluded.filtered} filtered`);
  const exclText = excludedParts.length > 0 ? `; excluded: ${excludedParts.join(', ')}` : '';
  const unit = report.includedTurns === 1 ? 'turn' : 'turns';
  const headerLine = `Timing summary (${report.includedTurns} ${unit} included${exclText})`;

  if (report.groups.length === 0) {
    return `${headerLine}\n\nNo matching pod turns found.`;
  }

  const showSpare = report.groups.some((g) => g.spareCalls !== undefined);
  const headers = [
    'Engine',
    'Pod',
    'Turns',
    'Send->1st text (p50/p90)',
    'Pre-1st req (p50/p90)',
    'Further call ovh (p50/p90)',
    'Peak pod mem (p50/p90)',
    'Cache read (p50/p90)',
    ...(showSpare ? ['Spare calls'] : []),
  ];
  const rightAlign = new Set([2]);
  const formatSpare = (s: SpareCallsSummary | undefined): string => {
    if (!s) return '-';
    const total = s.used + s.fresh;
    if (total === 0) return '-';
    return `${s.used}/${total} (${Math.round((s.used / total) * 100)}%)`;
  };
  const rows = report.groups.map((g) => [
    g.engine,
    g.pod,
    String(g.turns),
    formatPair(g.sendToFirstVisibleTextMs, formatMs),
    formatPair(g.overheadBeforeFirstRequestMs, formatMs),
    formatPair(g.overheadPerFurtherModelCallMs, formatMs, true),
    formatPair(g.peakPodMemoryBytes, formatBytes),
    formatPair(g.cacheReadShare, formatPct),
    ...(showSpare ? [formatSpare(g.spareCalls)] : []),
  ]);

  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const renderRow = (cells: readonly string[]) =>
    cells
      .map((cell, i) => {
        const w = widths[i] ?? cell.length;
        return rightAlign.has(i) ? cell.padStart(w) : cell.padEnd(w);
      })
      .join('  ')
      .trimEnd();
  const divider = widths.map((w) => '-'.repeat(w)).join('  ');

  return [headerLine, '', renderRow(headers), divider, ...rows.map(renderRow)].join('\n');
}

export type OutputFormat = 'table' | 'json' | 'both';

export interface CliArgs {
  files: string[];
  format: OutputFormat;
  options: SummarizeOptions;
  help: boolean;
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const files: string[] = [];
  let format: OutputFormat = 'table';
  const options: SummarizeOptions = {};
  let help = false;

  const needValue = (flag: string, i: number): string => {
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('-')) throw new Error(`${flag} requires a value`);
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--json') {
      format = 'json';
    } else if (arg === '--table') {
      format = 'table';
    } else if (arg === '--both') {
      format = 'both';
    } else if (arg === '--format') {
      const val = needValue(arg, i++);
      if (val !== 'table' && val !== 'json' && val !== 'both') {
        throw new Error(`--format must be table, json, or both (got ${val})`);
      }
      format = val;
    } else if (arg === '--engine') {
      options.engine = needValue(arg, i++);
    } else if (arg === '--provider') {
      options.provider = needValue(arg, i++);
    } else if (arg === '--route') {
      options.route = needValue(arg, i++);
    } else if (arg === '--model') {
      options.model = needValue(arg, i++);
    } else if (arg === '--trigger') {
      options.trigger = needValue(arg, i++);
    } else if (arg === '--include-non-done') {
      options.includeNonDone = true;
    } else if (arg === '--') {
      files.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new Error(`unknown option: ${arg}`);
    } else {
      files.push(arg);
    }
  }

  return { files, format, options, help };
}

const USAGE = `Usage: timing-report.ts [options] [file ...]

Reads \`turn.timing\` lines from runner logs (files or stdin; journalctl text,
journalctl -o json, raw \`[runner]\` stdout, or bare JSONL) and reports baseline
latency, overhead, peak pod memory, and prompt-cache reads per engine and pod
state (warm vs opened). Turns that waited behind another turn are excluded.

Options:
  --table                Print readable table output (default)
  --json                 Print JSON output
  --both                 Print readable table followed by JSON
  --format <mode>        Output format: table | json | both
  --engine <name>        Filter by engine (hermes, digger)
  --provider <name>      Filter by provider (claude, openai, ...)
  --route <form>         Filter by route (subscription, gateway, api_key, local, scripted)
  --model <name>         Filter by model id
  --trigger <kind>       Filter by trigger kind
  --include-non-done     Include failed/aborted/refused turns (still excludes waited turns)
  -h, --help             Show this help`;

async function readStreamEntries(stream: NodeJS.ReadableStream, into: TimingLogEntry[]): Promise<void> {
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    const entry = parseTimingLine(line);
    if (entry) into.push(entry);
  }
}

async function runCli(argv: readonly string[]): Promise<void> {
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  const entries: TimingLogEntry[] = [];
  const sources = parsed.files.length > 0 ? parsed.files : ['-'];
  for (const src of sources) {
    if (src === '-') {
      await readStreamEntries(process.stdin, entries);
    } else {
      await readStreamEntries(createReadStream(src, { encoding: 'utf8' }), entries);
    }
  }
  const report = summarizeTimings(entries, parsed.options);
  if (parsed.format === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else if (parsed.format === 'both') {
    console.log(formatTimingTable(report));
    console.log('');
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTimingTable(report));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(`timing-report: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
