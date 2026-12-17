/**
 * Bounded Android application inventory and per-app / system resource telemetry (Items 11 & 12).
 *
 * Read-only, uid 2000, no root, no app data extraction, no arbitrary package arguments.
 * App APK verification and updates live in the separate `packages/` engine.
 */

import {
  iterKeyValueLines,
  LINK_GATEWAY_PACKAGE_DIGEST,
  MAX_INT32,
  type PixelMaintenanceSessionLike,
  parseCentiInRange,
  parseFloatInRange,
  parseIntInRange,
  parseStrictBool,
  runBoundedCommand,
} from './shell';

export const PIXEL_MAX_APPS_LIMIT = 300;
export const PIXEL_DEFAULT_APPS_LIMIT = 200;
export const DEFAULT_APPS_TIMEOUT_MS = 12_000;

export type PixelAppCategory = 'user' | 'system';
export type PixelAppFilter = 'all' | 'user' | 'system';
export type PixelAppSortBy = 'memory' | 'storage' | 'cpu' | 'name';

export interface PixelAppEntry {
  readonly packageName: string;
  readonly versionName: string | null;
  readonly versionCode: number | null;
  readonly category: PixelAppCategory;
  readonly updatedSystemApp: boolean;
  readonly enabled: boolean | null;
  readonly stopped: boolean | null;
  readonly suspended: boolean | null;
  readonly isLinkGateway: boolean;
  readonly running: boolean | null;
  readonly processCount: number | null;
  /** Resident proportional set size (PSS) summed across this app's processes, in KiB. */
  readonly memoryPssKb: number | null;
  /** Per-app CPU percentage from Android's recent cpuinfo window, when reported. */
  readonly cpuPercent: number | null;
  /** Total app + data + cache storage bytes from Android diskstats, when measurable. */
  readonly storageBytes: number | null;
  readonly appBytes: number | null;
  readonly dataBytes: number | null;
  readonly cacheBytes: number | null;
}

export interface PixelSystemResourceSummary {
  readonly cpuCores: number | null;
  readonly cpuUsagePercent: number | null;
  readonly load1m: number | null;
  readonly load5m: number | null;
  readonly load15m: number | null;
  readonly memoryTotalMb: number | null;
  readonly memoryAvailableMb: number | null;
  readonly memoryUsedPercent: number | null;
  readonly swapTotalMb: number | null;
  readonly swapFreeMb: number | null;
  readonly storageTotalMb: number | null;
  readonly storageFreeMb: number | null;
  readonly storageUsedPercent: number | null;
  readonly lowStorage: boolean | null;
}

export interface PixelAppMetricsAvailability {
  readonly memory: boolean;
  readonly cpu: boolean;
  readonly storage: boolean;
}

export interface ListPixelAppsOptions {
  readonly filter?: PixelAppFilter;
  readonly sortBy?: PixelAppSortBy;
  /** Clamped to `1..PIXEL_MAX_APPS_LIMIT` (default 200). */
  readonly limit?: number;
  /** Collect per-app memory, CPU, storage and system resource summary (default true). */
  readonly includeResources?: boolean;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** @internal Clock override for deterministic tests. */
  readonly nowMs?: number;
}

export interface PixelAppInventoryResult {
  readonly collectedAtMs: number;
  readonly filter: PixelAppFilter;
  readonly sortBy: PixelAppSortBy;
  readonly limit: number;
  readonly totalInstalled: number;
  readonly totalMatched: number;
  readonly truncated: boolean;
  readonly metricsAvailable: PixelAppMetricsAvailability;
  readonly system: PixelSystemResourceSummary | null;
  readonly apps: readonly PixelAppEntry[];
}

const WS = '[ \t]';
const NWS = '[^ \t]';
const PACKAGE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)+$/;
const VERSION_NAME_RE = /^[\x21-\x7E]{1,64}$/;
const MAX_PACKAGE_NAME_LEN = 160;
const MAX_STORAGE_BYTES = 1024 * 1024 * 1024 * 1024; // 1 TiB sanity upper bound
const MAX_MEMORY_PSS_KB = 64 * 1024 * 1024; // 64 GiB sanity upper bound

export const APPS_INVENTORY_CMD =
  'exec 2>/dev/null; ' +
  `cmd package list packages --user 0 -3 --show-versioncode | sed -nE 's/^package:([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+) versionCode:([0-9]+)$/L3=\\1:\\3/p; s/^package:([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+)$/L3=\\1:/p' | head -n 400; ` +
  `cmd package list packages --user 0 -s --show-versioncode | sed -nE 's/^package:([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+) versionCode:([0-9]+)$/LS=\\1:\\3/p; s/^package:([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+)$/LS=\\1:/p' | head -n 600; ` +
  `cmd package list packages --user 0 -d | sed -nE 's/^package:([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+)$/LD=\\1/p' | head -n 400; ` +
  `dumpsys -t 3 package packages | sed -nE '` +
  `/^${WS}*Hidden system packages:/q` +
  '\n' +
  `s/^${WS}*Package \\[([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+)\\].*$/P=\\1/p` +
  '\n' +
  `s/^${WS}*versionCode=([0-9]+).*$/V=\\1/p` +
  '\n' +
  `s/^${WS}*versionName=([^ \t\r\n]{1,64}).*$/N=\\1/p` +
  '\n' +
  `s/^${WS}*flags=\\[([^\\]]*)\\].*$/F=\\1/p` +
  '\n' +
  `/^${WS}*User 0: /{` +
  '\n' +
  `h; s/^.*installed=(true|false).*$/Ui=\\1/p; g; s/^.*stopped=(true|false).*$/Us=\\1/p; g; s/^.*suspended=(true|false).*$/Ux=\\1/p; g; s/^.*enabled=([0-4]).*$/Ue=\\1/p` +
  '\n' +
  `}' | head -n 4000; true`;

export const APPS_RESOURCES_CMD =
  'exec 2>/dev/null; ' +
  `nproc | sed -nE 's/^([0-9]{1,2})$/sys.cores=\\1/p' | head -n 1; ` +
  `sed -nE 's/^([0-9]+\\.[0-9]{2}) ([0-9]+\\.[0-9]{2}) ([0-9]+\\.[0-9]{2}) .*$/sys.ld=\\1,\\2,\\3/p' /proc/loadavg | head -n 1; ` +
  `sed -nE 's/^(MemTotal|MemAvailable|SwapTotal|SwapFree):${WS}*([0-9]+) kB${WS}*$/sys.mem.\\1=\\2/p' /proc/meminfo | head -n 8; ` +
  `df -k /data | sed -nE 's/^(${NWS}+${WS}+|${WS}*)([0-9]+)${WS}+[0-9]+${WS}+([0-9]+)${WS}+([0-9]{1,3})%${WS}+\\/data${WS}*$/sys.df=\\2,\\3,\\4/p' | head -n 1; ` +
  `dumpsys -t 1 devicestoragemonitor | sed -nE 's/^.*mIsLow=(true|false).*$/sys.low=\\1/p; s/^.*level=(NORMAL|LOW|FULL).*$/sys.lvl=\\1/p' | head -n 2; ` +
  `dumpsys -t 2 meminfo | sed -nE '` +
  `/^Total PSS by process:/,/^Total PSS by /{` +
  '\n' +
  `/^Total PSS by process:/s/^.*$/M.hdr=1/p` +
  '\n' +
  `s/^${WS}*([0-9,]+)K:${WS}+([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+)(:[a-zA-Z0-9_.-]+)?${WS}+\\(pid${WS}+[0-9]+.*$/M=\\2:\\1/p` +
  '\n' +
  `}' | head -n 400; ` +
  `dumpsys -t 2 cpuinfo | sed -nE '` +
  `s/^([0-9]{1,3})(\\.[0-9]+)?% TOTAL:.*$/C.tot=\\1/p` +
  '\n' +
  `s/^${WS}*([0-9]+(\\.[0-9]+)?)%${WS}+[0-9]+\\/([a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+)(:[a-zA-Z0-9_.-]+)?:.*$/C=\\3:\\1/p` +
  '\n' +
  `' | head -n 300; ` +
  `dumpsys -t 2 diskstats | sed -nE '` +
  `s/^Package Names:${WS}*(\\[.*\\])$/D.pkg=\\1/p` +
  '\n' +
  `s/^App Sizes:${WS}*(\\[.*\\])$/D.app=\\1/p` +
  '\n' +
  `s/^App Data Sizes:${WS}*(\\[.*\\])$/D.dat=\\1/p` +
  '\n' +
  `s/^Cache Sizes:${WS}*(\\[.*\\])$/D.cac=\\1/p` +
  '\n' +
  `' | head -n 4; true`;

interface RawPackageInfo {
  packageName: string;
  category: PixelAppCategory;
  updatedSystemApp: boolean;
  versionCode: number | null;
  versionName: string | null;
  installed: boolean | null;
  enabled: boolean | null;
  stopped: boolean | null;
  suspended: boolean | null;
}

interface ParsedResources {
  readonly system: PixelSystemResourceSummary | null;
  readonly memAvailable: boolean;
  readonly memByPackage: ReadonlyMap<string, { pssKb: number; processCount: number }>;
  readonly cpuAvailable: boolean;
  readonly cpuByPackage: ReadonlyMap<string, number>;
  readonly storageAvailable: boolean;
  readonly storageByPackage: ReadonlyMap<
    string,
    { appBytes: number; dataBytes: number; cacheBytes: number; totalBytes: number }
  >;
}

function isValidPackageName(name: string): boolean {
  return name.length > 0 && name.length <= MAX_PACKAGE_NAME_LEN && PACKAGE_NAME_RE.test(name);
}

/** Pure parser for `APPS_INVENTORY_CMD` output. */
export function parseAppInventoryOutput(stdout: string): Map<string, RawPackageInfo> {
  const packages = new Map<string, RawPackageInfo>();
  const disabledSet = new Set<string>();
  const listedUser = new Set<string>();
  const listedSystem = new Set<string>();

  const ensurePkg = (name: string, defaultCategory: PixelAppCategory): RawPackageInfo => {
    let existing = packages.get(name);
    if (!existing) {
      existing = {
        packageName: name,
        category: defaultCategory,
        updatedSystemApp: false,
        versionCode: null,
        versionName: null,
        installed: null,
        enabled: null,
        stopped: null,
        suspended: null,
      };
      packages.set(name, existing);
    }
    return existing;
  };

  let current: RawPackageInfo | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'L3':
      case 'LS': {
        const sep = v.indexOf(':');
        const pkgName = sep >= 0 ? v.slice(0, sep) : v;
        const vcRaw = sep >= 0 ? v.slice(sep + 1) : '';
        if (!isValidPackageName(pkgName)) break;
        const cat: PixelAppCategory = k === 'L3' ? 'user' : 'system';
        if (cat === 'user') listedUser.add(pkgName);
        else listedSystem.add(pkgName);
        const entry = ensurePkg(pkgName, cat);
        entry.category = cat;
        entry.installed = true;
        if (vcRaw.length > 0) {
          const vc = parseIntInRange(vcRaw, 0, MAX_INT32);
          if (vc !== null) entry.versionCode = vc;
        }
        break;
      }
      case 'LD': {
        if (isValidPackageName(v)) {
          disabledSet.add(v);
        }
        break;
      }
      case 'P': {
        if (!isValidPackageName(v)) {
          current = null;
          break;
        }
        const existing = packages.get(v);
        if (existing) {
          current = existing;
        } else if (listedUser.size === 0 && listedSystem.size === 0) {
          // Fallback when `cmd package list` was empty/unavailable: accept dumpsys entries.
          current = ensurePkg(v, 'user');
        } else {
          // Skip packages not installed for User 0 (e.g. other users or uninstalled stubs).
          current = null;
        }
        break;
      }
      case 'V': {
        if (current && current.versionCode === null) {
          const vc = parseIntInRange(v, 0, MAX_INT32);
          if (vc !== null) current.versionCode = vc;
        }
        break;
      }
      case 'N': {
        if (current && current.versionName === null && VERSION_NAME_RE.test(v)) {
          current.versionName = v;
        }
        break;
      }
      case 'F': {
        if (!current) break;
        const tokens = new Set(v.trim().split(/\s+/).filter(Boolean));
        if (tokens.has('UPDATED_SYSTEM_APP')) {
          current.updatedSystemApp = true;
          current.category = 'system';
        } else if (tokens.has('SYSTEM') && !listedUser.has(current.packageName)) {
          current.category = 'system';
        }
        break;
      }
      case 'Ui': {
        if (!current) break;
        const b = parseStrictBool(v);
        if (b !== null) current.installed = b;
        break;
      }
      case 'Us': {
        if (!current) break;
        const b = parseStrictBool(v);
        if (b !== null) current.stopped = b;
        break;
      }
      case 'Ux': {
        if (!current) break;
        const b = parseStrictBool(v);
        if (b !== null) current.suspended = b;
        break;
      }
      case 'Ue': {
        if (!current) break;
        const code = parseIntInRange(v, 0, 4);
        if (code !== null) {
          current.enabled = code === 0 || code === 1;
        }
        break;
      }
    }
  }

  // Remove packages explicitly reported as not installed for User 0 and apply disabled list.
  for (const [name, info] of packages) {
    if (info.installed === false) {
      packages.delete(name);
      continue;
    }
    if (disabledSet.has(name)) {
      info.enabled = false;
    } else if (info.enabled === null && (listedUser.size > 0 || listedSystem.size > 0)) {
      info.enabled = true;
    }
  }

  return packages;
}

function parseJsonStringArray(raw: string): string[] | null {
  if (raw.length > 128 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > 2_000) return null;
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') return null;
      out.push(item);
    }
    return out;
  } catch {
    return null;
  }
}

function parseJsonNonNegativeIntArray(raw: string): number[] | null {
  if (raw.length > 128 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > 2_000) return null;
    const out: number[] = [];
    for (const item of parsed) {
      if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0 || item > MAX_STORAGE_BYTES) {
        return null;
      }
      out.push(item);
    }
    return out;
  } catch {
    return null;
  }
}

/** Pure parser for `APPS_RESOURCES_CMD` output. */
export function parseAppResourcesOutput(stdout: string): ParsedResources {
  let cpuCores: number | null = null;
  let cpuUsagePercent: number | null = null;
  let load1m: number | null = null;
  let load5m: number | null = null;
  let load15m: number | null = null;

  let memTotalKb: number | null = null;
  let memAvailKb: number | null = null;
  let swapTotalKb: number | null = null;
  let swapFreeKb: number | null = null;

  let storageTotalMb: number | null = null;
  let storageFreeMb: number | null = null;
  let storageUsedPercent: number | null = null;
  let lowStorage: boolean | null = null;

  let memAvailable = false;
  const memByPackage = new Map<string, { pssKb: number; processCount: number }>();

  let cpuAvailable = false;
  const cpuByPackage = new Map<string, number>();

  let diskPkgsRaw: string | null = null;
  let diskAppRaw: string | null = null;
  let diskDatRaw: string | null = null;
  let diskCacRaw: string | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'sys.cores':
        if (cpuCores === null) cpuCores = parseIntInRange(v, 1, 64);
        break;
      case 'sys.ld': {
        if (load1m !== null) break;
        const parts = v.split(',');
        if (parts.length === 3) {
          const l1 = parseCentiInRange(parts[0] ?? '', 0, 6400);
          const l5 = parseCentiInRange(parts[1] ?? '', 0, 6400);
          const l15 = parseCentiInRange(parts[2] ?? '', 0, 6400);
          if (l1 !== null && l5 !== null && l15 !== null) {
            load1m = l1 / 100;
            load5m = l5 / 100;
            load15m = l15 / 100;
          }
        }
        break;
      }
      case 'sys.mem.MemTotal':
        if (memTotalKb === null) memTotalKb = parseIntInRange(v, 0, (1 << 20) * 1024);
        break;
      case 'sys.mem.MemAvailable':
        if (memAvailKb === null) memAvailKb = parseIntInRange(v, 0, (1 << 20) * 1024);
        break;
      case 'sys.mem.SwapTotal':
        if (swapTotalKb === null) swapTotalKb = parseIntInRange(v, 0, (1 << 20) * 1024);
        break;
      case 'sys.mem.SwapFree':
        if (swapFreeKb === null) swapFreeKb = parseIntInRange(v, 0, (1 << 20) * 1024);
        break;
      case 'sys.df': {
        if (storageTotalMb !== null) break;
        const parts = v.split(',');
        if (parts.length === 3) {
          const totK = parseIntInRange(parts[0] ?? '', 0, Number.MAX_SAFE_INTEGER);
          const availK = parseIntInRange(parts[1] ?? '', 0, Number.MAX_SAFE_INTEGER);
          const pct = parseIntInRange(parts[2] ?? '', 0, 100);
          if (totK !== null && availK !== null && pct !== null && availK <= totK) {
            const totM = Math.floor(totK / 1024);
            const freeM = Math.floor(availK / 1024);
            if (totM <= 1 << 24 && freeM <= totM) {
              storageTotalMb = totM;
              storageFreeMb = freeM;
              storageUsedPercent = pct;
            }
          }
        }
        break;
      }
      case 'sys.low':
        if (lowStorage === null) lowStorage = parseStrictBool(v);
        break;
      case 'sys.lvl':
        if (lowStorage === null) {
          if (v === 'NORMAL') lowStorage = false;
          else if (v === 'LOW' || v === 'FULL') lowStorage = true;
        }
        break;
      case 'M.hdr':
        if (v === '1') memAvailable = true;
        break;
      case 'M': {
        const sep = v.indexOf(':');
        if (sep <= 0) break;
        const pkg = v.slice(0, sep);
        const kbRaw = v.slice(sep + 1).replaceAll(',', '');
        if (!isValidPackageName(pkg)) break;
        const kb = parseIntInRange(kbRaw, 0, MAX_MEMORY_PSS_KB);
        if (kb === null) break;
        memAvailable = true;
        const prev = memByPackage.get(pkg);
        if (prev) {
          prev.pssKb = Math.min(prev.pssKb + kb, MAX_MEMORY_PSS_KB);
          prev.processCount += 1;
        } else {
          memByPackage.set(pkg, { pssKb: kb, processCount: 1 });
        }
        break;
      }
      case 'C.tot': {
        const pct = parseIntInRange(v, 0, 100);
        if (pct !== null) {
          cpuUsagePercent = pct;
          cpuAvailable = true;
        }
        break;
      }
      case 'C': {
        const sep = v.indexOf(':');
        if (sep <= 0) break;
        const pkg = v.slice(0, sep);
        const pctRaw = v.slice(sep + 1);
        if (!isValidPackageName(pkg)) break;
        const pct = parseFloatInRange(pctRaw, 0, 6400);
        if (pct === null) break;
        cpuAvailable = true;
        const prev = cpuByPackage.get(pkg) ?? 0;
        cpuByPackage.set(pkg, Math.round((prev + pct) * 10) / 10);
        break;
      }
      case 'D.pkg':
        if (diskPkgsRaw === null) diskPkgsRaw = v;
        break;
      case 'D.app':
        if (diskAppRaw === null) diskAppRaw = v;
        break;
      case 'D.dat':
        if (diskDatRaw === null) diskDatRaw = v;
        break;
      case 'D.cac':
        if (diskCacRaw === null) diskCacRaw = v;
        break;
    }
  }

  // Parse Android diskstats arrays strictly only when all 4 arrays exist and match in length.
  let storageAvailable = false;
  const storageByPackage = new Map<
    string,
    { appBytes: number; dataBytes: number; cacheBytes: number; totalBytes: number }
  >();
  if (diskPkgsRaw && diskAppRaw && diskDatRaw && diskCacRaw) {
    const names = parseJsonStringArray(diskPkgsRaw);
    const appSizes = parseJsonNonNegativeIntArray(diskAppRaw);
    const dataSizes = parseJsonNonNegativeIntArray(diskDatRaw);
    const cacheSizes = parseJsonNonNegativeIntArray(diskCacRaw);
    if (
      names &&
      appSizes &&
      dataSizes &&
      cacheSizes &&
      names.length === appSizes.length &&
      names.length === dataSizes.length &&
      names.length === cacheSizes.length
    ) {
      storageAvailable = true;
      for (let i = 0; i < names.length; i += 1) {
        const pkg = names[i] ?? '';
        if (!isValidPackageName(pkg)) continue;
        const appBytes = appSizes[i] ?? 0;
        const dataBytes = dataSizes[i] ?? 0;
        const cacheBytes = cacheSizes[i] ?? 0;
        const totalBytes = Math.min(appBytes + dataBytes + cacheBytes, MAX_STORAGE_BYTES);
        storageByPackage.set(pkg, { appBytes, dataBytes, cacheBytes, totalBytes });
      }
    }
  }

  let memoryTotalMb: number | null = null;
  let memoryAvailableMb: number | null = null;
  let memoryUsedPercent: number | null = null;
  if (memTotalKb !== null && memAvailKb !== null) {
    const tot = Math.floor(memTotalKb / 1024);
    const avail = Math.floor(memAvailKb / 1024);
    if (avail <= tot && tot <= 1 << 20) {
      memoryTotalMb = tot;
      memoryAvailableMb = avail;
      memoryUsedPercent = tot > 0 ? Math.min(100, Math.max(0, Math.round(((tot - avail) * 100) / tot))) : 0;
    }
  }

  let swapTotalMb: number | null = null;
  let swapFreeMb: number | null = null;
  if (swapTotalKb !== null && swapFreeKb !== null) {
    const st = Math.floor(swapTotalKb / 1024);
    const sf = Math.floor(swapFreeKb / 1024);
    if (sf <= st && st <= 1 << 20) {
      swapTotalMb = st;
      swapFreeMb = sf;
    }
  }

  const hasSystem =
    cpuCores !== null ||
    cpuUsagePercent !== null ||
    load1m !== null ||
    memoryTotalMb !== null ||
    swapTotalMb !== null ||
    storageTotalMb !== null ||
    lowStorage !== null;

  const system: PixelSystemResourceSummary | null = hasSystem
    ? {
        cpuCores,
        cpuUsagePercent,
        load1m,
        load5m,
        load15m,
        memoryTotalMb,
        memoryAvailableMb,
        memoryUsedPercent,
        swapTotalMb,
        swapFreeMb,
        storageTotalMb,
        storageFreeMb,
        storageUsedPercent,
        lowStorage,
      }
    : null;

  return {
    system,
    memAvailable,
    memByPackage,
    cpuAvailable,
    cpuByPackage,
    storageAvailable,
    storageByPackage,
  };
}

async function isLinkGatewayPackage(packageName: string): Promise<boolean> {
  if (!packageName.endsWith('.link.gateway')) return false;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;
  try {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(packageName));
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (const b of bytes) {
      hex += b.toString(16).padStart(2, '0');
    }
    return hex === LINK_GATEWAY_PACKAGE_DIGEST;
  } catch {
    return false;
  }
}

function compareNullableDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function sortApps(apps: PixelAppEntry[], sortBy: PixelAppSortBy): void {
  apps.sort((a, b) => {
    let cmp = 0;
    switch (sortBy) {
      case 'memory':
        cmp = compareNullableDesc(a.memoryPssKb, b.memoryPssKb);
        break;
      case 'storage':
        cmp = compareNullableDesc(a.storageBytes, b.storageBytes);
        break;
      case 'cpu':
        cmp = compareNullableDesc(a.cpuPercent, b.cpuPercent);
        break;
      case 'name':
        cmp = a.packageName.localeCompare(b.packageName);
        break;
    }
    if (cmp !== 0) return cmp;
    return a.packageName.localeCompare(b.packageName);
  });
}

/**
 * List installed Android applications on the paired Pixel with bounded counts and
 * measurable memory (PSS), CPU, and storage metrics.
 */
export async function listPixelApps(
  session: PixelMaintenanceSessionLike,
  options: ListPixelAppsOptions = {},
): Promise<PixelAppInventoryResult> {
  const filter: PixelAppFilter = options.filter ?? 'all';
  const sortBy: PixelAppSortBy = options.sortBy ?? 'memory';
  const requestedLimit = options.limit ?? PIXEL_DEFAULT_APPS_LIMIT;
  const limit = Math.min(PIXEL_MAX_APPS_LIMIT, Math.max(1, Math.floor(requestedLimit)));
  const includeResources = options.includeResources !== false;
  const totalTimeoutMs = options.timeoutMs ?? DEFAULT_APPS_TIMEOUT_MS;
  const startedAt = options.nowMs ?? Date.now();

  const invTimeout = includeResources ? Math.max(2_000, Math.floor(totalTimeoutMs * 0.55)) : totalTimeoutMs;
  const invRes = await runBoundedCommand(session, APPS_INVENTORY_CMD, {
    signal: options.signal,
    timeoutMs: invTimeout,
    maxStdoutBytes: 256 * 1024,
  });

  const pkgMap = parseAppInventoryOutput(invRes.stdout);

  let resources: ParsedResources = {
    system: null,
    memAvailable: false,
    memByPackage: new Map(),
    cpuAvailable: false,
    cpuByPackage: new Map(),
    storageAvailable: false,
    storageByPackage: new Map(),
  };

  if (includeResources) {
    const resTimeout = Math.max(2_000, totalTimeoutMs - invTimeout);
    const resOut = await runBoundedCommand(session, APPS_RESOURCES_CMD, {
      signal: options.signal,
      timeoutMs: resTimeout,
      maxStdoutBytes: 256 * 1024,
    });
    resources = parseAppResourcesOutput(resOut.stdout);
  }

  const allEntries: PixelAppEntry[] = [];
  for (const raw of pkgMap.values()) {
    if (filter === 'user' && raw.category !== 'user') continue;
    if (filter === 'system' && raw.category !== 'system') continue;

    const mem = resources.memByPackage.get(raw.packageName);
    const cpu = resources.cpuByPackage.get(raw.packageName);
    const storage = resources.storageByPackage.get(raw.packageName);
    const isLinkGateway = await isLinkGatewayPackage(raw.packageName);

    allEntries.push({
      packageName: raw.packageName,
      versionName: raw.versionName,
      versionCode: raw.versionCode,
      category: raw.category,
      updatedSystemApp: raw.updatedSystemApp,
      enabled: raw.enabled,
      stopped: raw.stopped,
      suspended: raw.suspended,
      isLinkGateway,
      running: resources.memAvailable ? mem !== undefined : null,
      processCount: resources.memAvailable ? (mem?.processCount ?? 0) : null,
      memoryPssKb: resources.memAvailable ? (mem?.pssKb ?? null) : null,
      cpuPercent: resources.cpuAvailable ? (cpu ?? null) : null,
      storageBytes: resources.storageAvailable ? (storage?.totalBytes ?? null) : null,
      appBytes: resources.storageAvailable ? (storage?.appBytes ?? null) : null,
      dataBytes: resources.storageAvailable ? (storage?.dataBytes ?? null) : null,
      cacheBytes: resources.storageAvailable ? (storage?.cacheBytes ?? null) : null,
    });
  }

  sortApps(allEntries, sortBy);

  const totalMatched = allEntries.length;
  const truncated = totalMatched > limit;
  const apps = truncated ? allEntries.slice(0, limit) : allEntries;

  return {
    collectedAtMs: options.nowMs ?? startedAt,
    filter,
    sortBy,
    limit,
    totalInstalled: pkgMap.size,
    totalMatched,
    truncated,
    metricsAvailable: {
      memory: resources.memAvailable,
      cpu: resources.cpuAvailable,
      storage: resources.storageAvailable,
    },
    system: resources.system,
    apps,
  };
}
