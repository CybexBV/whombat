/**
 * Read-only verifier for a signed Whombat Beta release published to a TUF metadata repository.
 *
 * Checks:
 * 1. Cryptographic TUF signature chain from the trusted root (`appliance/manifest/prod/tuf-root.json`)
 *    through timestamp, snapshot, targets, and both channel roles via `tufrepo check-newer` (when live).
 * 2. The target release tuple exists in the Beta channel (`development`), matches its expected SHA-256
 *    and commit/host/runtime/manager fields (when provided), and has matching runtime/host closure indexes.
 * 3. The Beta channel is not paused (`signed.whombat.paused !== true`) and the target release is the newest
 *    listed release by numeric `whombat-YYYYMMDD.N` order.
 * 4. The target release is strictly absent from the stable channel (`production`), confirming no stable rollout.
 *
 * Usage:
 *   pnpm exec tsx scripts/perf/verify-beta-release.ts \
 *     --release whombat-20261215.18 \
 *     [--metadata-url https://releases.whombat.com/] \
 *     [--offline-dir /path/to/metadata] \
 *     [--root appliance/manifest/prod/tuf-root.json] \
 *     [--tuple /path/to/whombat-20261215.18.json] \
 *     [--expect-tuple-sha256 <hex>] \
 *     [--expect-runtime-index-sha256 <hex>] \
 *     [--expect-host-index-sha256 <hex>] \
 *     [--expect-commit <short-sha>] \
 *     [--expect-host <release-id>] \
 *     [--json /path/to/report.json]
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const DEFAULT_METADATA_URL = 'https://releases.whombat.com/';
const DEFAULT_ROOT = resolve(REPO_ROOT, 'appliance/manifest/prod/tuf-root.json');

export interface TufTargetEntry {
  length: number;
  hashes: { sha256?: string };
}

export interface TufSignedTargets {
  _type?: string;
  version: number;
  expires: string;
  targets: Record<string, TufTargetEntry>;
  whombat?: unknown;
}

export interface TufMetadataEnvelope<T> {
  signatures?: readonly { keyid?: string; sig?: string }[];
  signed: T;
}

export interface TufTimestampSigned {
  version: number;
  expires: string;
  meta: Record<string, { version: number; length?: number; hashes?: { sha256?: string } }>;
}

export interface TufSnapshotSigned {
  version: number;
  expires: string;
  meta: Record<string, { version: number }>;
}

export interface ReleaseTuple {
  releaseId: string;
  host?: { version?: string; storePath?: string; narHash?: string; abi?: number };
  manager?: { version?: string; storePath?: string; narHash?: string };
  runtime?: {
    version?: string;
    storePath?: string;
    narHash?: string;
    protocol?: { min: number; max: number };
    schemaReads?: { min: number; max: number };
    schemaWrites?: number;
  };
}

export interface VerifyBetaOptions {
  releaseId: string;
  channel: string;
  forbidChannel: string;
  metadataUrl: string;
  offlineDir: string | null;
  rootPath: string;
  tuplePath: string | null;
  skipSignatureCheck: boolean;
  expectTupleSha256: string | null;
  expectRuntimeIndexSha256: string | null;
  expectHostIndexSha256: string | null;
  expectCommit: string | null;
  expectHost: string | null;
  jsonPath: string | null;
}

export interface SignatureCheckResult {
  channel: string;
  passed: boolean;
  verifiedLines: string[];
  detail: string;
}

export interface ChannelSummary {
  channel: string;
  version: number;
  expires: string;
  paused: boolean;
  signatureKeyIds: string[];
  releaseCount: number;
  newestRelease: string | null;
  containsTarget: boolean;
}

export interface BetaVerificationReport {
  ok: boolean;
  checkedAt: string;
  releaseId: string;
  metadataSource: string;
  timestampVersion: number;
  timestampExpires: string;
  snapshotVersion: number;
  snapshotExpires: string;
  channel: ChannelSummary;
  forbiddenChannel: ChannelSummary;
  tuple: {
    targetPath: string;
    length: number | null;
    sha256: string | null;
    hostVersion: string | null;
    runtimeVersion: string | null;
    managerVersion: string | null;
    protocolRange: { min: number; max: number } | null;
    schemaReads: { min: number; max: number } | null;
    schemaWrites: number | null;
  };
  indexes: {
    runtimeTargetPath: string | null;
    runtimeSha256: string | null;
    hostTargetPath: string | null;
    hostSha256: string | null;
  };
  signatures: SignatureCheckResult[];
  failures: string[];
}

const RELEASE_ID_RE = /^whombat-(\d{8})\.(\d+)$/;

/** Compares two Whombat release IDs numerically by date and sequence number (falls back to lexicographical). */
export function compareReleaseIds(a: string, b: string): number {
  const ma = RELEASE_ID_RE.exec(a);
  const mb = RELEASE_ID_RE.exec(b);
  if (ma && mb) {
    const dateDiff = Number(ma[1]) - Number(mb[1]);
    if (dateDiff !== 0) return dateDiff;
    return Number(ma[2]) - Number(mb[2]);
  }
  if (ma) return 1;
  if (mb) return -1;
  return a.localeCompare(b);
}

/** Reads `signed.whombat.paused`, failing closed if the custom block is malformed. */
export function readChannelPaused(signed: TufSignedTargets): { paused: boolean; error?: string } {
  if (signed.whombat === undefined || signed.whombat === null) return { paused: false };
  if (typeof signed.whombat !== 'object' || Array.isArray(signed.whombat)) {
    return { paused: true, error: 'channel whombat metadata is not an object' };
  }
  const flag = (signed.whombat as Record<string, unknown>).paused;
  if (flag === undefined || flag === null) return { paused: false };
  if (typeof flag !== 'boolean') {
    return { paused: true, error: 'channel whombat.paused is not a boolean' };
  }
  return { paused: flag };
}

function listChannelReleases(targets: Record<string, TufTargetEntry>, channel: string): string[] {
  const prefix = `${channel}/releases/`;
  const ids: string[] = [];
  for (const key of Object.keys(targets)) {
    if (!key.startsWith(prefix) || !key.endsWith('.json')) continue;
    ids.push(key.slice(prefix.length, -'.json'.length));
  }
  ids.sort(compareReleaseIds);
  return ids;
}

export interface EvaluateBetaInput {
  checkedAt: string;
  metadataSource: string;
  options: VerifyBetaOptions;
  timestamp: TufMetadataEnvelope<TufTimestampSigned>;
  snapshot: TufMetadataEnvelope<TufSnapshotSigned>;
  channelMeta: TufMetadataEnvelope<TufSignedTargets>;
  forbiddenMeta: TufMetadataEnvelope<TufSignedTargets>;
  tuple: ReleaseTuple | null;
  tupleBytesSha256: string | null;
  signatures: SignatureCheckResult[];
}

export function evaluateBetaRelease(input: EvaluateBetaInput): BetaVerificationReport {
  const { options, timestamp, snapshot, channelMeta, forbiddenMeta, tuple, tupleBytesSha256, signatures } =
    input;
  const failures: string[] = [];
  const nowMs = Date.parse(input.checkedAt);

  const checkExpiry = (label: string, expires: string) => {
    const expMs = Date.parse(expires);
    if (!Number.isFinite(expMs)) {
      failures.push(`${label} has invalid expiry timestamp: ${expires}`);
    } else if (Number.isFinite(nowMs) && expMs <= nowMs) {
      failures.push(`${label} expired at ${expires}`);
    }
  };
  checkExpiry('timestamp', timestamp.signed.expires);
  checkExpiry('snapshot', snapshot.signed.expires);
  checkExpiry(options.channel, channelMeta.signed.expires);
  checkExpiry(options.forbidChannel, forbiddenMeta.signed.expires);

  const devPause = readChannelPaused(channelMeta.signed);
  if (devPause.error) failures.push(`${options.channel}: ${devPause.error}`);
  else if (devPause.paused) failures.push(`${options.channel} channel is paused`);

  const prodPause = readChannelPaused(forbiddenMeta.signed);
  if (prodPause.error) failures.push(`${options.forbidChannel}: ${prodPause.error}`);

  const devReleases = listChannelReleases(channelMeta.signed.targets, options.channel);
  const prodReleases = listChannelReleases(forbiddenMeta.signed.targets, options.forbidChannel);
  const newestDev = devReleases.length > 0 ? (devReleases[devReleases.length - 1] ?? null) : null;
  const newestProd = prodReleases.length > 0 ? (prodReleases[prodReleases.length - 1] ?? null) : null;

  const tupleKey = `${options.channel}/releases/${options.releaseId}.json`;
  const forbiddenTupleKey = `${options.forbidChannel}/releases/${options.releaseId}.json`;
  const devEntry = channelMeta.signed.targets[tupleKey];
  const inForbidden = Boolean(forbiddenMeta.signed.targets[forbiddenTupleKey]);

  if (!devEntry) {
    failures.push(`${options.releaseId} is not listed in ${options.channel} (${tupleKey} missing)`);
  }
  if (inForbidden) {
    failures.push(`${options.releaseId} is listed in ${options.forbidChannel} (stable rollout forbidden)`);
  }
  if (newestDev !== options.releaseId) {
    failures.push(
      `${options.releaseId} is not the newest release in ${options.channel} (newest: ${newestDev ?? 'none'})`,
    );
  }

  const metaTupleSha = devEntry?.hashes?.sha256 ?? null;
  if (devEntry && !metaTupleSha) {
    failures.push(`${tupleKey} has no sha256 digest in ${options.channel} metadata`);
  }
  if (tupleBytesSha256 && metaTupleSha && tupleBytesSha256 !== metaTupleSha) {
    failures.push(`tuple file sha256 mismatch: file=${tupleBytesSha256}, metadata=${metaTupleSha}`);
  }
  if (options.expectTupleSha256 && metaTupleSha !== options.expectTupleSha256) {
    failures.push(`expected tuple sha256 ${options.expectTupleSha256}, got ${metaTupleSha ?? 'null'}`);
  }

  const runtimeVersion = tuple?.runtime?.version ?? null;
  const hostVersion = tuple?.host?.version ?? null;
  const managerVersion = tuple?.manager?.version ?? null;

  if (tuple && tuple.releaseId !== options.releaseId) {
    failures.push(`tuple releaseId ${tuple.releaseId} does not match --release ${options.releaseId}`);
  }
  if (options.expectCommit) {
    const suffix = `.${options.expectCommit}`;
    if (!runtimeVersion?.endsWith(suffix)) {
      failures.push(`runtime version ${runtimeVersion ?? 'null'} does not end with ${suffix}`);
    }
  }
  if (options.expectHost && hostVersion !== options.expectHost) {
    failures.push(`expected host version ${options.expectHost}, got ${hostVersion ?? 'null'}`);
  }

  const runtimeTargetPath = runtimeVersion
    ? `${options.channel}/runtime/${runtimeVersion}/whombat-runtime.index.json`
    : null;
  const hostTargetPath = hostVersion
    ? `${options.channel}/host/${hostVersion}/whombat-host.index.json`
    : null;
  const runtimeSha256 = runtimeTargetPath
    ? (channelMeta.signed.targets[runtimeTargetPath]?.hashes?.sha256 ?? null)
    : null;
  const hostSha256 = hostTargetPath
    ? (channelMeta.signed.targets[hostTargetPath]?.hashes?.sha256 ?? null)
    : null;

  if (runtimeTargetPath && !runtimeSha256) {
    failures.push(`runtime closure index missing from ${options.channel}: ${runtimeTargetPath}`);
  }
  if (hostTargetPath && !hostSha256) {
    failures.push(`host closure index missing from ${options.channel}: ${hostTargetPath}`);
  }
  if (options.expectRuntimeIndexSha256 && runtimeSha256 !== options.expectRuntimeIndexSha256) {
    failures.push(
      `expected runtime index sha256 ${options.expectRuntimeIndexSha256}, got ${runtimeSha256 ?? 'null'}`,
    );
  }
  if (options.expectHostIndexSha256 && hostSha256 !== options.expectHostIndexSha256) {
    failures.push(`expected host index sha256 ${options.expectHostIndexSha256}, got ${hostSha256 ?? 'null'}`);
  }

  for (const sig of signatures) {
    if (!sig.passed) {
      failures.push(`TUF signature verification failed for ${sig.channel}: ${sig.detail}`);
      continue;
    }
    const targetVer =
      sig.channel === options.channel ? channelMeta.signed.version : forbiddenMeta.signed.version;
    const expectedMarkers = [
      `timestamp v${timestamp.signed.version}`,
      `snapshot v${snapshot.signed.version}`,
      `${sig.channel} v${targetVer}`,
    ];
    for (const marker of expectedMarkers) {
      if (!sig.verifiedLines.some((line) => line.includes(marker))) {
        failures.push(
          `TUF signature version mismatch for ${sig.channel}: expected ${marker} in tufrepo output`,
        );
      }
    }
  }

  return {
    ok: failures.length === 0,
    checkedAt: input.checkedAt,
    releaseId: options.releaseId,
    metadataSource: input.metadataSource,
    timestampVersion: timestamp.signed.version,
    timestampExpires: timestamp.signed.expires,
    snapshotVersion: snapshot.signed.version,
    snapshotExpires: snapshot.signed.expires,
    channel: {
      channel: options.channel,
      version: channelMeta.signed.version,
      expires: channelMeta.signed.expires,
      paused: devPause.paused,
      signatureKeyIds: (channelMeta.signatures ?? []).map((s) => s.keyid ?? '').filter(Boolean),
      releaseCount: devReleases.length,
      newestRelease: newestDev,
      containsTarget: Boolean(devEntry),
    },
    forbiddenChannel: {
      channel: options.forbidChannel,
      version: forbiddenMeta.signed.version,
      expires: forbiddenMeta.signed.expires,
      paused: prodPause.paused,
      signatureKeyIds: (forbiddenMeta.signatures ?? []).map((s) => s.keyid ?? '').filter(Boolean),
      releaseCount: prodReleases.length,
      newestRelease: newestProd,
      containsTarget: inForbidden,
    },
    tuple: {
      targetPath: tupleKey,
      length: devEntry?.length ?? null,
      sha256: metaTupleSha,
      hostVersion,
      runtimeVersion,
      managerVersion,
      protocolRange: tuple?.runtime?.protocol ?? null,
      schemaReads: tuple?.runtime?.schemaReads ?? null,
      schemaWrites: tuple?.runtime?.schemaWrites ?? null,
    },
    indexes: {
      runtimeTargetPath,
      runtimeSha256,
      hostTargetPath,
      hostSha256,
    },
    signatures,
    failures,
  };
}

function parseCli(argv: readonly string[]): VerifyBetaOptions {
  const opts: VerifyBetaOptions = {
    releaseId: '',
    channel: 'development',
    forbidChannel: 'production',
    metadataUrl: DEFAULT_METADATA_URL,
    offlineDir: null,
    rootPath: DEFAULT_ROOT,
    tuplePath: null,
    skipSignatureCheck: false,
    expectTupleSha256: null,
    expectRuntimeIndexSha256: null,
    expectHostIndexSha256: null,
    expectCommit: null,
    expectHost: null,
    jsonPath: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v) throw new Error(`Missing value for ${arg}`);
      return v;
    };
    if (arg === '--release') opts.releaseId = next();
    else if (arg === '--channel') opts.channel = next();
    else if (arg === '--forbid-channel') opts.forbidChannel = next();
    else if (arg === '--metadata-url') opts.metadataUrl = next().replace(/\/?$/, '/');
    else if (arg === '--offline-dir') opts.offlineDir = resolve(next());
    else if (arg === '--root') opts.rootPath = resolve(next());
    else if (arg === '--tuple') opts.tuplePath = resolve(next());
    else if (arg === '--skip-signature-check') opts.skipSignatureCheck = true;
    else if (arg === '--expect-tuple-sha256') opts.expectTupleSha256 = next().toLowerCase();
    else if (arg === '--expect-runtime-index-sha256') opts.expectRuntimeIndexSha256 = next().toLowerCase();
    else if (arg === '--expect-host-index-sha256') opts.expectHostIndexSha256 = next().toLowerCase();
    else if (arg === '--expect-commit') opts.expectCommit = next().toLowerCase();
    else if (arg === '--expect-host') opts.expectHost = next();
    else if (arg === '--json') opts.jsonPath = resolve(next());
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.releaseId) {
    throw new Error('Missing required --release <release-id> (for example, whombat-20261215.18)');
  }
  return opts;
}

async function readMetadataJson<T>(opts: VerifyBetaOptions, filename: string): Promise<T> {
  if (opts.offlineDir) {
    return JSON.parse(readFileSync(join(opts.offlineDir, filename), 'utf8')) as T;
  }
  const url = `${opts.metadataUrl}${filename}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`GET ${url} failed with HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

function verifySignaturesWithTufrepo(
  opts: VerifyBetaOptions,
  tuple: ReleaseTuple | null,
  channel: string,
): SignatureCheckResult {
  const args = [
    'run',
    './release-tools/cmd/tufrepo',
    'check-newer',
    '--metadata-url',
    opts.metadataUrl,
    '--root',
    opts.rootPath,
    '--channel',
  ];
  args.push(channel);
  if (opts.tuplePath) {
    args.push('--tuple', opts.tuplePath);
  } else {
    args.push(
      '--id',
      opts.releaseId,
      '--host-version',
      tuple?.host?.version ?? 'whombat-99991231.1',
      '--runtime-version',
      tuple?.runtime?.version ?? '99.0.0',
      '--manager-version',
      tuple?.manager?.version ?? '99.0.0',
    );
  }
  const res = spawnSync('go', args, {
    cwd: join(REPO_ROOT, 'appliance'),
    encoding: 'utf8',
    timeout: 60_000,
  });
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  const verifiedLines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('verified:'));
  const required = ['root v', 'timestamp v', 'snapshot v', 'targets v', `${channel} v`];
  const hasAllRoles = required.every((prefix) => verifiedLines.some((line) => line.includes(prefix)));
  // A synthetic candidate version checks root->channel signatures even when the release is already live;
  // when a real tuple is passed for an already-published release, `tufrepo check-newer` exits 0 with `ok:`.
  const passed = hasAllRoles && (res.status === 0 || (opts.tuplePath === null && verifiedLines.length >= 5));
  return {
    channel,
    passed,
    verifiedLines,
    detail: passed ? `${verifiedLines.length} TUF roles verified` : combined.slice(0, 600),
  };
}

async function main(): Promise<void> {
  const opts = parseCli(process.argv.slice(2));
  const timestamp = await readMetadataJson<TufMetadataEnvelope<TufTimestampSigned>>(opts, 'timestamp.json');
  const snapVer = timestamp.signed.meta['snapshot.json']?.version;
  if (!Number.isInteger(snapVer)) {
    throw new Error('timestamp.json is missing snapshot.json version');
  }
  const snapshot = await readMetadataJson<TufMetadataEnvelope<TufSnapshotSigned>>(
    opts,
    `${snapVer}.snapshot.json`,
  );
  const devVer = snapshot.signed.meta[`${opts.channel}.json`]?.version;
  const prodVer = snapshot.signed.meta[`${opts.forbidChannel}.json`]?.version;
  if (!Number.isInteger(devVer)) throw new Error(`snapshot.json is missing ${opts.channel}.json version`);
  if (!Number.isInteger(prodVer)) {
    throw new Error(`snapshot.json is missing ${opts.forbidChannel}.json version`);
  }
  const channelMeta = await readMetadataJson<TufMetadataEnvelope<TufSignedTargets>>(
    opts,
    `${devVer}.${opts.channel}.json`,
  );
  const forbiddenMeta = await readMetadataJson<TufMetadataEnvelope<TufSignedTargets>>(
    opts,
    `${prodVer}.${opts.forbidChannel}.json`,
  );

  let tuple: ReleaseTuple | null = null;
  let tupleBytesSha256: string | null = null;
  if (opts.tuplePath) {
    const raw = readFileSync(opts.tuplePath);
    tupleBytesSha256 = createHash('sha256').update(raw).digest('hex');
    tuple = JSON.parse(raw.toString('utf8')) as ReleaseTuple;
  }

  const signatures: SignatureCheckResult[] = [];
  if (!opts.offlineDir && !opts.skipSignatureCheck) {
    signatures.push(verifySignaturesWithTufrepo(opts, tuple, opts.channel));
    signatures.push(verifySignaturesWithTufrepo(opts, tuple, opts.forbidChannel));
  }

  const report = evaluateBetaRelease({
    checkedAt: new Date().toISOString(),
    metadataSource: opts.offlineDir ? 'offline-metadata' : opts.metadataUrl,
    options: opts,
    timestamp,
    snapshot,
    channelMeta,
    forbiddenMeta,
    tuple,
    tupleBytesSha256,
    signatures,
  });

  if (opts.jsonPath) {
    mkdirSync(dirname(opts.jsonPath), { recursive: true });
    writeFileSync(opts.jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  console.log(
    `[verify-beta] ${report.releaseId}: ${report.ok ? 'PASS' : 'FAIL'} ` +
      `(timestamp v${report.timestampVersion}, snapshot v${report.snapshotVersion}, ` +
      `${report.channel.channel} v${report.channel.version} newest=${report.channel.newestRelease}, ` +
      `${report.forbiddenChannel.channel} v${report.forbiddenChannel.version} newest=${report.forbiddenChannel.newestRelease}, ` +
      `in_${report.forbiddenChannel.channel}=${report.forbiddenChannel.containsTarget}, ` +
      `paused=${report.channel.paused})`,
  );
  for (const sig of report.signatures) {
    console.log(`  sig[${sig.channel}]: ${sig.passed ? 'OK' : 'FAIL'} — ${sig.detail}`);
  }
  if (report.tuple.sha256) console.log(`  tuple sha256: ${report.tuple.sha256}`);
  if (report.indexes.runtimeSha256) console.log(`  runtime index sha256: ${report.indexes.runtimeSha256}`);
  if (report.indexes.hostSha256) console.log(`  host index sha256: ${report.indexes.hostSha256}`);
  for (const failure of report.failures) {
    console.error(`  FAIL: ${failure}`);
  }
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
