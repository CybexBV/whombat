/**
 * Live safe Android network tests against a fixed non-personal endpoint allowlist (Item 8).
 *
 * Requires explicit owner confirmation (`confirmed: true`) and live safety checks
 * (idle line, no active mobile backup failover, verified device). Never accepts arbitrary
 * hosts, IPs, or URLs, and filters output on Android so local IPs/SSIDs/carrier names never leave.
 */

import type { ExpectedPixelDevice } from '../transport';
import { PixelMaintenanceError } from './errors';
import {
  assertSafetyPolicy,
  type PixelCallerSafetyContext,
  type PixelSafetySnapshot,
  readPixelSafetyState,
} from './safety';
import {
  iterKeyValueLines,
  type PixelMaintenanceSessionLike,
  parseFloatInRange,
  parseIntInRange,
  parseStrictBool,
  runBoundedCommand,
} from './shell';

export const DEFAULT_NETWORK_TEST_TIMEOUT_MS = 20_000;

export type PixelNetworkProbeId =
  | 'android_connectivity'
  | 'dns_cloudflare'
  | 'dns_google'
  | 'ip_cloudflare'
  | 'ip_google';

export type PixelNetworkProbeKind = 'dns_and_reachability' | 'ip_reachability';

export interface PixelNetworkProbeDescriptor {
  readonly id: PixelNetworkProbeId;
  readonly kind: PixelNetworkProbeKind;
  readonly host: string;
}

/** Closed catalog of fixed, trusted, non-personal public test endpoints. */
export const PIXEL_NETWORK_PROBES: readonly PixelNetworkProbeDescriptor[] = [
  { id: 'android_connectivity', kind: 'dns_and_reachability', host: 'connectivitycheck.gstatic.com' },
  { id: 'dns_cloudflare', kind: 'dns_and_reachability', host: 'one.one.one.one' },
  { id: 'dns_google', kind: 'dns_and_reachability', host: 'dns.google' },
  { id: 'ip_cloudflare', kind: 'ip_reachability', host: '1.1.1.1' },
  { id: 'ip_google', kind: 'ip_reachability', host: '8.8.8.8' },
] as const;

export const DEFAULT_NETWORK_PROBE_IDS: readonly PixelNetworkProbeId[] = [
  'android_connectivity',
  'dns_cloudflare',
  'ip_cloudflare',
] as const;

const PROBE_MAP = new Map<string, PixelNetworkProbeDescriptor>(PIXEL_NETWORK_PROBES.map((p) => [p.id, p]));

export type PixelNetworkProbeStatus =
  | 'ok'
  | 'dns_failed'
  | 'unreachable'
  | 'permission_denied'
  | 'timeout'
  | 'unsupported';

export interface PixelNetworkProbeResult {
  readonly id: PixelNetworkProbeId;
  readonly kind: PixelNetworkProbeKind;
  readonly status: PixelNetworkProbeStatus;
  /** For hostname probes: true if Android DNS resolved the host, false if resolution failed, null if unknown/IP-only. */
  readonly dnsResolved: boolean | null;
  readonly reachable: boolean | null;
  readonly packetsSent: number | null;
  readonly packetsReceived: number | null;
  readonly avgLatencyMs: number | null;
}

export type PixelDefaultTransport = 'wifi' | 'cellular' | 'ethernet' | 'vpn' | 'none' | 'unknown';
export type PixelPrivateDnsMode = 'off' | 'opportunistic' | 'strict' | 'unknown';
export type PixelNetworkTestSummary = 'healthy' | 'dns_issue' | 'no_internet' | 'partial' | 'inconclusive';

export interface PixelLiveNetworkState {
  readonly airplaneMode: boolean | null;
  readonly defaultTransport: PixelDefaultTransport;
  readonly validated: boolean | null;
  readonly captivePortal: boolean | null;
  readonly metered: boolean | null;
  readonly vpnActive: boolean | null;
  readonly internetCapability: boolean | null;
  readonly privateDnsMode: PixelPrivateDnsMode;
  readonly dnsServersConfigured: boolean | null;
  readonly privateDnsValidated: boolean | null;
}

export interface RunNetworkTestOptions {
  /** Must be explicitly true after owner permission. */
  readonly confirmed: boolean;
  /** Optional subset of `PIXEL_NETWORK_PROBES` IDs (defaults to `DEFAULT_NETWORK_PROBE_IDS`). */
  readonly probes?: readonly PixelNetworkProbeId[];
  readonly context?: PixelCallerSafetyContext;
  readonly expectedDevice?: ExpectedPixelDevice;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly nowMs?: number;
}

export interface PixelNetworkTestResult {
  readonly testedAtMs: number;
  readonly network: PixelLiveNetworkState;
  readonly probes: readonly PixelNetworkProbeResult[];
  readonly summary: PixelNetworkTestSummary;
  readonly safety: PixelSafetySnapshot;
}

const WS = '[ \t]';
const CAP_SEP = '[& \t]';
const CAP_END = '([]& \t]|$)';

export const NETWORK_STATE_CMD =
  'exec 2>/dev/null; ' +
  `settings get global airplane_mode_on | sed -nE 's/^([01])$/net.air=\\1/p' | head -n 1; ` +
  `settings get global private_dns_mode | sed -nE 's/^(off|opportunistic|hostname|null)$/dns.mode=\\1/p' | head -n 1; ` +
  `tr='WIFI|CELLULAR|ETHERNET|VPN|BLUETOOTH|USB|LOWPAN|WIFI_AWARE|SATELLITE'; ` +
  `conn=$(dumpsys -t 2 connectivity | sed -nE '/^(Network Requests:|Event log:|Local logs:|Connectivity diagnostics:)/q; /^${WS}*(Active default network:|NetworkAgentInfo|NetworkCapabilities|LinkProperties|lp\\{|nc\\{|\\[ Transports:)/p'); ` +
  `netid=$(printf '%s\\n' "$conn" | sed -nE 's/^${WS}*Active default network:${WS}*([0-9]+|none).*$/\\1/p' | head -n 1); ` +
  `if [ "$netid" = none ]; then echo net.tr=none; elif [ -n "$netid" ]; then ` +
  `printf '%s\\n' "$conn" | sed -nE '/network\\{'"$netid"'\\}/,/NetworkAgentInfo/{` +
  '\n' +
  `/network\\{'"$netid"'\\}/!{` +
  '\n' +
  `/NetworkAgentInfo/q` +
  '\n' +
  `}` +
  '\n' +
  `h; ` +
  `s/^.*Transports:${WS}*(('"$tr"')(\\|('"$tr"'))*).*$/net.tr=\\1/p; g; ` +
  `/Capabilities:/s/^.*$/net.caps=1/p; g; ` +
  `/Capabilities:.*${CAP_SEP}VALIDATED${CAP_END}/s/^.*$/net.val=1/p; g; ` +
  `/Capabilities:.*${CAP_SEP}CAPTIVE_PORTAL${CAP_END}/s/^.*$/net.cap=1/p; g; ` +
  `/Capabilities:.*${CAP_SEP}NOT_METERED${CAP_END}/s/^.*$/net.nmet=1/p; g; ` +
  `/Capabilities:.*${CAP_SEP}NOT_VPN${CAP_END}/s/^.*$/net.nvpn=1/p; g; ` +
  `/Capabilities:.*${CAP_SEP}INTERNET${CAP_END}/s/^.*$/net.inet=1/p; g; ` +
  `/DnsAddresses:${WS}*\\[${WS}*\\]/s/^.*$/dns.srv=0/p; g; ` +
  `/DnsAddresses:${WS}*\\[[^]]*[0-9a-fA-F][^]]*\\]/s/^.*$/dns.srv=1/p; g; ` +
  `/PrivateDnsBroken/s/^.*$/dns.brk=1/p` +
  '\n' +
  `}' | head -n 20; ` +
  `dumpsys -t 1 dnsresolver | sed -nE '/^${WS}*NetId:${WS}*'"$netid"'([^0-9]|$)/,/^${WS}*NetId:/{` +
  '\n' +
  `/^${WS}*NetId:${WS}*'"$netid"'([^0-9]|$)/!{` +
  '\n' +
  `/^${WS}*NetId:/q` +
  '\n' +
  `}` +
  '\n' +
  `/status\\{success\\}/s/^.*$/dns.pdok=true/p` +
  '\n' +
  `/status\\{fail\\}/s/^.*$/dns.pdok=false/p` +
  '\n' +
  `}' | head -n 4; fi; true`;

function buildFixedProbeCommand(host: string, numericOnly: boolean): string {
  const flag = numericOnly ? '-n ' : '';
  return (
    `out=$(ping ${flag}-c 2 -W 2 ${host} 2>&1); rc=$?; ` +
    `echo "p.rc=$rc"; ` +
    `case "$out" in ` +
    `*"Permission denied"*|*"Operation not permitted"*) echo p.err=perm;; ` +
    `*"not found"*|*"No such file"*) echo p.err=nosup;; ` +
    `*"unknown host"*|*"bad address"*|*"Name or service not known"*|*"Temporary failure in name resolution"*|*"No address associated"*) echo p.dns=fail;; ` +
    `*"PING "*) echo p.dns=ok;; ` +
    `esac; ` +
    `printf '%s\\n' "$out" | sed -nE '` +
    `s/^([0-9]+) packets transmitted, ([0-9]+) received.*$/p.pkts=\\1,\\2/p` +
    '\n' +
    `s/^rtt min\\/avg\\/max\\/mdev = [0-9.]+\\/([0-9.]+)\\/[0-9.]+\\/[0-9.]+ ms.*$/p.rtt=\\1/p` +
    '\n' +
    `s/^round-trip min\\/avg\\/max = [0-9.]+\\/([0-9.]+)\\/[0-9.]+ ms.*$/p.rtt=\\1/p' | head -n 4; true`
  );
}

/** Static pre-built command table indexed strictly by closed `PixelNetworkProbeId`. */
export const NETWORK_PROBE_COMMANDS: Readonly<Record<PixelNetworkProbeId, string>> = {
  android_connectivity: buildFixedProbeCommand('connectivitycheck.gstatic.com', false),
  dns_cloudflare: buildFixedProbeCommand('one.one.one.one', false),
  dns_google: buildFixedProbeCommand('dns.google', false),
  ip_cloudflare: buildFixedProbeCommand('1.1.1.1', true),
  ip_google: buildFixedProbeCommand('8.8.8.8', true),
};

function mapDefaultTransport(raw: string): PixelDefaultTransport {
  if (raw === 'none') return 'none';
  const parts = raw.split('|');
  if (parts.includes('VPN')) return 'vpn';
  if (parts.includes('ETHERNET')) return 'ethernet';
  if (parts.includes('WIFI')) return 'wifi';
  if (parts.includes('CELLULAR')) return 'cellular';
  return 'unknown';
}

export function parseLiveNetworkStateOutput(stdout: string): PixelLiveNetworkState {
  let airplaneMode: boolean | null = null;
  let defaultTransport: PixelDefaultTransport = 'unknown';
  let sawCaps = false;
  let capVal = false;
  let capPortal = false;
  let capNotMetered = false;
  let capNotVpn = false;
  let capInet = false;
  let privateDnsMode: PixelPrivateDnsMode = 'unknown';
  let dnsServersConfigured: boolean | null = null;
  let dnsBroken = false;
  let pdOk: boolean | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'net.air':
        if (airplaneMode === null) airplaneMode = parseStrictBool(v);
        break;
      case 'net.tr':
        if (defaultTransport === 'unknown') defaultTransport = mapDefaultTransport(v);
        break;
      case 'net.caps':
        if (v === '1') sawCaps = true;
        break;
      case 'net.val':
        if (v === '1') capVal = true;
        break;
      case 'net.cap':
        if (v === '1') capPortal = true;
        break;
      case 'net.nmet':
        if (v === '1') capNotMetered = true;
        break;
      case 'net.nvpn':
        if (v === '1') capNotVpn = true;
        break;
      case 'net.inet':
        if (v === '1') capInet = true;
        break;
      case 'dns.mode':
        if (privateDnsMode === 'unknown') {
          if (v === 'off') privateDnsMode = 'off';
          else if (v === 'opportunistic' || v === 'null') privateDnsMode = 'opportunistic';
          else if (v === 'hostname') privateDnsMode = 'strict';
        }
        break;
      case 'dns.srv':
        if (dnsServersConfigured === null) dnsServersConfigured = parseStrictBool(v);
        break;
      case 'dns.brk':
        if (v === '1') dnsBroken = true;
        break;
      case 'dns.pdok':
        if (pdOk === null) pdOk = parseStrictBool(v);
        break;
    }
  }

  const privateDnsValidated: boolean | null = dnsBroken ? false : pdOk;

  return {
    airplaneMode,
    defaultTransport,
    validated: sawCaps ? capVal : null,
    captivePortal: sawCaps ? capPortal : null,
    metered: sawCaps ? !capNotMetered : null,
    vpnActive: sawCaps ? !capNotVpn : null,
    internetCapability: sawCaps ? capInet : null,
    privateDnsMode,
    dnsServersConfigured,
    privateDnsValidated,
  };
}

export function parseNetworkProbeOutput(
  descriptor: PixelNetworkProbeDescriptor,
  stdout: string,
): PixelNetworkProbeResult {
  let rc: number | null = null;
  let errKind: string | null = null;
  let dnsState: 'ok' | 'fail' | null = null;
  let tx: number | null = null;
  let rx: number | null = null;
  let avgLatencyMs: number | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'p.rc':
        if (rc === null) rc = parseIntInRange(v, 0, 255);
        break;
      case 'p.err':
        if (errKind === null) errKind = v;
        break;
      case 'p.dns':
        if (dnsState === null && (v === 'ok' || v === 'fail')) dnsState = v;
        break;
      case 'p.pkts': {
        if (tx !== null) break;
        const parts = v.split(',');
        if (parts.length === 2) {
          const sent = parseIntInRange(parts[0] ?? '', 0, 100);
          const recvd = parseIntInRange(parts[1] ?? '', 0, 100);
          if (sent !== null && recvd !== null && recvd <= sent) {
            tx = sent;
            rx = recvd;
          }
        }
        break;
      }
      case 'p.rtt': {
        if (avgLatencyMs === null) {
          const ms = parseFloatInRange(v, 0, 60_000);
          if (ms !== null) avgLatencyMs = Math.round(ms * 10) / 10;
        }
        break;
      }
    }
  }

  const isHostname = descriptor.kind === 'dns_and_reachability';

  if (errKind === 'perm') {
    return {
      id: descriptor.id,
      kind: descriptor.kind,
      status: 'permission_denied',
      dnsResolved: null,
      reachable: null,
      packetsSent: null,
      packetsReceived: null,
      avgLatencyMs: null,
    };
  }
  if (errKind === 'nosup' || (rc === null && dnsState === null && tx === null)) {
    return {
      id: descriptor.id,
      kind: descriptor.kind,
      status: 'unsupported',
      dnsResolved: null,
      reachable: null,
      packetsSent: null,
      packetsReceived: null,
      avgLatencyMs: null,
    };
  }
  if (isHostname && dnsState === 'fail') {
    return {
      id: descriptor.id,
      kind: descriptor.kind,
      status: 'dns_failed',
      dnsResolved: false,
      reachable: false,
      packetsSent: tx ?? 0,
      packetsReceived: 0,
      avgLatencyMs: null,
    };
  }

  const dnsResolved: boolean | null = isHostname ? dnsState === 'ok' || (rx !== null && rx > 0) : null;

  if (rx !== null && rx > 0) {
    return {
      id: descriptor.id,
      kind: descriptor.kind,
      status: 'ok',
      dnsResolved,
      reachable: true,
      packetsSent: tx,
      packetsReceived: rx,
      avgLatencyMs,
    };
  }

  if (tx !== null && rx === 0) {
    return {
      id: descriptor.id,
      kind: descriptor.kind,
      status: 'unreachable',
      dnsResolved,
      reachable: false,
      packetsSent: tx,
      packetsReceived: 0,
      avgLatencyMs: null,
    };
  }

  // Exit code 2 with no packets on a hostname probe usually indicates DNS failure.
  if (isHostname && rc === 2) {
    return {
      id: descriptor.id,
      kind: descriptor.kind,
      status: 'dns_failed',
      dnsResolved: false,
      reachable: false,
      packetsSent: 0,
      packetsReceived: 0,
      avgLatencyMs: null,
    };
  }

  return {
    id: descriptor.id,
    kind: descriptor.kind,
    status: rc === 0 ? 'ok' : 'unreachable',
    dnsResolved,
    reachable: rc === 0,
    packetsSent: tx,
    packetsReceived: rx,
    avgLatencyMs,
  };
}

export function summarizeNetworkProbes(probes: readonly PixelNetworkProbeResult[]): PixelNetworkTestSummary {
  const decisive = probes.filter(
    (p) => p.status === 'ok' || p.status === 'dns_failed' || p.status === 'unreachable',
  );
  if (decisive.length === 0) return 'inconclusive';

  const okCount = decisive.filter((p) => p.status === 'ok').length;
  if (okCount === decisive.length) return 'healthy';

  const anyIpOk = decisive.some((p) => p.kind === 'ip_reachability' && p.status === 'ok');
  const anyDnsFailed = decisive.some((p) => p.status === 'dns_failed');
  if (anyDnsFailed && (anyIpOk || okCount === 0)) {
    return 'dns_issue';
  }
  if (okCount === 0) return 'no_internet';
  return 'partial';
}

/**
 * Run owner-permitted DNS and reachability tests from the Pixel against fixed trusted endpoints.
 */
export async function runPixelNetworkTest(
  session: PixelMaintenanceSessionLike,
  options: RunNetworkTestOptions,
): Promise<PixelNetworkTestResult> {
  if (options.confirmed !== true) {
    throw new PixelMaintenanceError('confirmation_required');
  }

  const rawIds = options.probes ?? DEFAULT_NETWORK_PROBE_IDS;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > PIXEL_NETWORK_PROBES.length) {
    throw new PixelMaintenanceError('invalid_probe');
  }

  const seen = new Set<PixelNetworkProbeId>();
  const descriptors: PixelNetworkProbeDescriptor[] = [];
  for (const id of rawIds) {
    const desc = PROBE_MAP.get(id);
    if (!desc) {
      throw new PixelMaintenanceError('invalid_probe');
    }
    if (!seen.has(desc.id)) {
      seen.add(desc.id);
      descriptors.push(desc);
    }
  }

  const totalTimeoutMs = options.timeoutMs ?? DEFAULT_NETWORK_TEST_TIMEOUT_MS;
  const deadlineMs = Date.now() + totalTimeoutMs;
  const remaining = () => Math.max(1, deadlineMs - Date.now());

  const safety = await readPixelSafetyState(session, {
    context: options.context,
    expectedDevice: options.expectedDevice,
    signal: options.signal,
    timeoutMs: Math.min(remaining(), 5_000),
    nowMs: options.nowMs,
  });
  assertSafetyPolicy(safety, 'network_test');

  const stateRes = await runBoundedCommand(session, NETWORK_STATE_CMD, {
    signal: options.signal,
    timeoutMs: Math.min(remaining(), 5_000),
    maxStdoutBytes: 8 * 1024,
  });
  const network = parseLiveNetworkStateOutput(stateRes.stdout);

  const results: PixelNetworkProbeResult[] = [];
  for (let i = 0; i < descriptors.length; i += 1) {
    const desc = descriptors[i] as PixelNetworkProbeDescriptor;
    if (options.signal?.aborted) {
      throw new PixelMaintenanceError('aborted');
    }
    const leftMs = deadlineMs - Date.now();
    if (leftMs <= 0) {
      results.push({
        id: desc.id,
        kind: desc.kind,
        status: 'timeout',
        dnsResolved: null,
        reachable: false,
        packetsSent: null,
        packetsReceived: 0,
        avgLatencyMs: null,
      });
      continue;
    }
    const probesLeft = descriptors.length - i;
    const perProbeTimeoutMs = Math.min(6_000, Math.max(250, Math.floor(leftMs / probesLeft)));
    const cmd = NETWORK_PROBE_COMMANDS[desc.id];
    try {
      const probeRes = await runBoundedCommand(session, cmd, {
        signal: options.signal,
        timeoutMs: perProbeTimeoutMs,
        maxStdoutBytes: 2_048,
      });
      if (probeRes.stderrPermissionDenied) {
        results.push({
          id: desc.id,
          kind: desc.kind,
          status: 'permission_denied',
          dnsResolved: null,
          reachable: null,
          packetsSent: null,
          packetsReceived: null,
          avgLatencyMs: null,
        });
      } else {
        results.push(parseNetworkProbeOutput(desc, probeRes.stdout));
      }
    } catch (err) {
      if (err instanceof PixelMaintenanceError && err.code === 'timeout') {
        results.push({
          id: desc.id,
          kind: desc.kind,
          status: 'timeout',
          dnsResolved: null,
          reachable: false,
          packetsSent: null,
          packetsReceived: 0,
          avgLatencyMs: null,
        });
        continue;
      }
      throw err;
    }
  }

  return {
    testedAtMs: options.nowMs ?? Date.now(),
    network,
    probes: results,
    summary: summarizeNetworkProbes(results),
    safety,
  };
}
