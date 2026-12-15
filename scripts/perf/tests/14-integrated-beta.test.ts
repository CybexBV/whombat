import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type FileFingerprint,
  fingerprintBytes,
  fingerprintFile,
  PHRASE_HEX_PROXIMITY_RE,
} from '../build-integrated-dataset.ts';
import {
  compareReleaseIds,
  type EvaluateBetaInput,
  evaluateBetaRelease,
  readChannelPaused,
  type VerifyBetaOptions,
} from '../verify-beta-release.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const DATA_PATH = resolve(REPO_ROOT, 'docs/perf/integrated-beta-speedups-data.json');
const REPORT_PATH = resolve(REPO_ROOT, 'docs/perf/integrated-beta-speedups-report.md');

function makeValidInput(): EvaluateBetaInput {
  const tupleSha = 'a'.repeat(64);
  const runtimeSha = 'b'.repeat(64);
  const hostSha = 'c'.repeat(64);
  const options: VerifyBetaOptions = {
    releaseId: 'whombat-20261215.18',
    channel: 'development',
    forbidChannel: 'production',
    metadataUrl: 'https://releases.whombat.com/',
    offlineDir: null,
    rootPath: resolve(REPO_ROOT, 'appliance/manifest/prod/tuf-root.json'),
    tuplePath: null,
    skipSignatureCheck: false,
    expectTupleSha256: tupleSha,
    expectRuntimeIndexSha256: runtimeSha,
    expectHostIndexSha256: hostSha,
    expectCommit: '7256f13',
    expectHost: 'whombat-20261215.17',
    jsonPath: null,
  };
  return {
    checkedAt: '2026-12-15T12:00:00Z',
    metadataSource: 'https://releases.whombat.com/',
    options,
    timestamp: {
      signed: {
        version: 11367,
        expires: '2026-12-18T12:00:00Z',
        meta: { 'snapshot.json': { version: 11321 } },
      },
    },
    snapshot: {
      signed: {
        version: 11321,
        expires: '2026-12-18T12:00:00Z',
        meta: { 'development.json': { version: 578 }, 'production.json': { version: 32 } },
      },
    },
    channelMeta: {
      signatures: [{ keyid: '14d993838e34' }],
      signed: {
        version: 578,
        expires: '2027-03-15T12:00:00Z',
        targets: {
          'development/releases/whombat-20261215.9.json': { length: 880, hashes: { sha256: '1'.repeat(64) } },
          'development/releases/whombat-20261215.18.json': { length: 882, hashes: { sha256: tupleSha } },
          'development/runtime/0.2.0-20261215114624.7256f13/whombat-runtime.index.json': {
            length: 26913,
            hashes: { sha256: runtimeSha },
          },
          'development/host/whombat-20261215.17/whombat-host.index.json': {
            length: 913719,
            hashes: { sha256: hostSha },
          },
        },
      },
    },
    forbiddenMeta: {
      signatures: [{ keyid: '8fdcff0412ca' }],
      signed: {
        version: 32,
        expires: '2027-04-11T12:00:00Z',
        targets: {
          'production/releases/whombat-20261212.4.json': { length: 880, hashes: { sha256: '2'.repeat(64) } },
        },
      },
    },
    tuple: {
      releaseId: 'whombat-20261215.18',
      host: { version: 'whombat-20261215.17' },
      manager: { version: '0.3.0-20261215114339.fc2913d' },
      runtime: {
        version: '0.2.0-20261215114624.7256f13',
        protocol: { min: 5000, max: 5137 },
        schemaReads: { min: 77, max: 214 },
        schemaWrites: 214,
      },
    },
    tupleBytesSha256: tupleSha,
    signatures: [
      {
        channel: 'development',
        passed: true,
        verifiedLines: [
          'verified: root v4',
          'verified: timestamp v11367',
          'verified: snapshot v11321',
          'verified: targets v10603',
          'verified: development v578',
        ],
        detail: '5 TUF roles verified',
      },
      {
        channel: 'production',
        passed: true,
        verifiedLines: [
          'verified: root v4',
          'verified: timestamp v11367',
          'verified: snapshot v11321',
          'verified: targets v10603',
          'verified: production v32',
        ],
        detail: '5 TUF roles verified',
      },
    ],
  };
}

describe('verify-beta-release logic', () => {
  it('compares Whombat release IDs numerically by date and sequence', () => {
    expect(compareReleaseIds('whombat-20261215.9', 'whombat-20261215.18')).toBeLessThan(0);
    expect(compareReleaseIds('whombat-20261215.18', 'whombat-20261215.9')).toBeGreaterThan(0);
    expect(compareReleaseIds('whombat-20261214.99', 'whombat-20261215.1')).toBeLessThan(0);
    expect(compareReleaseIds('whombat-20261215.18', 'whombat-20261215.18')).toBe(0);
  });

  it('reads channel pause metadata and fails closed on malformed values', () => {
    expect(readChannelPaused({ version: 1, expires: '', targets: {} })).toEqual({ paused: false });
    expect(readChannelPaused({ version: 1, expires: '', targets: {}, whombat: { paused: false } })).toEqual({
      paused: false,
    });
    expect(readChannelPaused({ version: 1, expires: '', targets: {}, whombat: { paused: true } })).toEqual({
      paused: true,
    });
    expect(readChannelPaused({ version: 1, expires: '', targets: {}, whombat: 'bad' }).error).toBeTruthy();
    expect(
      readChannelPaused({ version: 1, expires: '', targets: {}, whombat: { paused: 'yes' } }).error,
    ).toBeTruthy();
  });

  it('passes when release is newest in unpaused Beta, absent from production, and signatures match', () => {
    const report = evaluateBetaRelease(makeValidInput());
    expect(report.ok).toBe(true);
    expect(report.failures).toEqual([]);
    expect(report.channel.newestRelease).toBe('whombat-20261215.18');
    expect(report.forbiddenChannel.newestRelease).toBe('whombat-20261212.4');
    expect(report.forbiddenChannel.containsTarget).toBe(false);
  });

  it('fails closed when paused, leaked to production, superseded, expired, or hash/version mismatched', () => {
    const paused = makeValidInput();
    paused.channelMeta.signed.whombat = { paused: true };
    expect(evaluateBetaRelease(paused).ok).toBe(false);

    const leaked = makeValidInput();
    leaked.forbiddenMeta.signed.targets['production/releases/whombat-20261215.18.json'] = {
      length: 882,
      hashes: { sha256: 'a'.repeat(64) },
    };
    expect(evaluateBetaRelease(leaked).ok).toBe(false);

    const older = makeValidInput();
    older.channelMeta.signed.targets['development/releases/whombat-20261215.19.json'] = {
      length: 882,
      hashes: { sha256: '9'.repeat(64) },
    };
    expect(evaluateBetaRelease(older).ok).toBe(false);

    const badHash = makeValidInput();
    badHash.tupleBytesSha256 = 'f'.repeat(64);
    expect(evaluateBetaRelease(badHash).ok).toBe(false);

    const badCommit = makeValidInput();
    badCommit.options.expectCommit = 'deadbee';
    expect(evaluateBetaRelease(badCommit).ok).toBe(false);

    const expired = makeValidInput();
    expired.timestamp.signed.expires = '2026-12-15T11:59:59Z';
    expect(evaluateBetaRelease(expired).ok).toBe(false);

    const versionSkew = makeValidInput();
    const devSig = versionSkew.signatures[0];
    if (devSig) {
      devSig.verifiedLines = devSig.verifiedLines.map((l) => l.replace('v578', 'v577'));
    }
    expect(evaluateBetaRelease(versionSkew).ok).toBe(false);
  });
});

describe('committed integrated Beta report and dataset integrity', () => {
  it('covers all 13 paths, combined stacks, Beta verification, and contains no private paths or hostnames', () => {
    expect(existsSync(DATA_PATH), 'integrated-beta-speedups-data.json must exist').toBe(true);
    expect(existsSync(REPORT_PATH), 'integrated-beta-speedups-report.md must exist').toBe(true);

    const rawData = readFileSync(DATA_PATH, 'utf8');
    expect(rawData).not.toMatch(/(?<![A-Za-z0-9_.-])\/(scratch|home|Users)\//);
    expect(rawData).not.toMatch(/"host"\s*:/);

    const data = JSON.parse(rawData) as {
      provenance: {
        preProjectBaselineCommit: string;
        integratedCommit: string;
        integratedBetaRelease: string;
        stableProductionRelease: string;
        measurementHost: { rounds: number; quick: boolean };
      };
      pgCalibration: { serverVersion: string; transport: string };
      betaRelease: { ok: boolean; forbiddenChannel: { containsTarget: boolean } };
      nodeComparisons: Array<{
        pathId: string;
        baselineMedianMs: number;
        candidateMedianMs: number;
        speedupMedian: number;
        speedupCi95Low: number;
        speedupCi95High: number;
        noiseFloorRatio: number;
      }>;
      goBenchmarks: Array<{ pathId: string; medianNsPerOp: number }>;
      combinedE2e: { comparisons: Array<{ workload: string; speedupMedian: number; paritySha256: string }> };
      bench07WebMobile: { rows: Array<{ app: string; workload: string; speedupMedian: number }> };
      bench0212Integrated: { rows: Array<{ target: string; workload: string; outputParity: boolean }> };
      fileSha256: Record<string, FileFingerprint>;
    };

    expect(data.provenance.integratedBetaRelease).toBe('whombat-20261215.18');
    expect(data.provenance.stableProductionRelease).toBe('whombat-20261212.4');
    expect(data.provenance.measurementHost.rounds).toBeGreaterThanOrEqual(5);
    expect(data.provenance.measurementHost.quick).toBe(false);
    expect(data.pgCalibration.serverVersion.startsWith('17')).toBe(true);
    expect(data.pgCalibration.transport).toBe('unix-socket');
    expect(data.betaRelease.ok).toBe(true);
    expect(data.betaRelease.forbiddenChannel.containsTarget).toBe(false);

    const covered = new Set<string>();
    for (const c of data.nodeComparisons) {
      covered.add(c.pathId);
      expect(Number.isFinite(c.baselineMedianMs) && c.baselineMedianMs > 0).toBe(true);
      expect(Number.isFinite(c.candidateMedianMs) && c.candidateMedianMs > 0).toBe(true);
      expect(Number.isFinite(c.speedupMedian) && c.speedupMedian > 0).toBe(true);
      expect(Number.isFinite(c.speedupCi95Low) && c.speedupCi95Low > 0).toBe(true);
      expect(c.speedupCi95High).toBeGreaterThanOrEqual(c.speedupCi95Low);
      expect(c.noiseFloorRatio).toBeGreaterThanOrEqual(1);
    }
    for (const g of data.goBenchmarks) {
      covered.add(g.pathId);
      expect(Number.isFinite(g.medianNsPerOp) && g.medianNsPerOp > 0).toBe(true);
    }
    for (let i = 1; i <= 13; i++) {
      expect(covered.has(String(i).padStart(2, '0'))).toBe(true);
    }
    expect(data.combinedE2e.comparisons.some((c) => c.workload.startsWith('stackA.'))).toBe(true);
    expect(data.combinedE2e.comparisons.some((c) => c.workload.startsWith('stackB.'))).toBe(true);
    for (const c of data.combinedE2e.comparisons) {
      expect(c.paritySha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(data.bench07WebMobile.rows.length).toBe(6);
    expect(data.bench0212Integrated.rows.length).toBe(18);
    expect(data.bench0212Integrated.rows.every((r) => r.outputParity)).toBe(true);
    expect(rawData).not.toMatch(PHRASE_HEX_PROXIMITY_RE);
    expect(JSON.stringify(data)).not.toMatch(PHRASE_HEX_PROXIMITY_RE);
    expect(Object.keys(data.fileSha256).length).toBe(55);
    expect(data.fileSha256['apps/server/src/i18n/phrases.ts']).toBeDefined();
    for (const entry of Object.values(data.fileSha256)) {
      expect(entry.algorithm).toBe('sha256');
      expect(Number.isInteger(entry.bytes) && entry.bytes > 0).toBe(true);
      expect(entry.digest).toMatch(/^[0-9a-f]{64}$/);
    }

    const report = readFileSync(REPORT_PATH, 'utf8');
    expect(report).not.toMatch(/(?<![A-Za-z0-9_.-])\/(scratch|home|Users)\//);
    expect(report).not.toContain('COVERAGE_SUMMARY');
    for (const token of [
      'whombat-20261215.18',
      'whombat-20261214.24',
      'whombat-20261212.4',
      '711b14c57c',
      '7256f137bd',
      'c34670ea88',
      '1c',
      '4b',
      '8b',
      '8s-c',
      '9a',
      '12b',
      '13b',
      'verifyChain',
    ]) {
      expect(report, `report missing ${token}`).toContain(token);
    }
    for (let i = 1; i <= 13; i++) {
      const id = String(i).padStart(2, '0');
      expect(report, `report missing Path ${id}`).toContain(`Path ${id}`);
    }
  });

  it('formats source SHA-256 fingerprints cleanly without triggering phrase+hex proximity on affected, ordinary, or empty files', () => {
    const phrasesSample = fingerprintFile(resolve(REPO_ROOT, 'apps/server/src/i18n/phrases.ts'));
    const runSample = fingerprintFile(resolve(REPO_ROOT, 'scripts/perf/run.ts'));
    const phraseSample = fingerprintBytes(Buffer.alloc(0));
    const samples: Record<string, FileFingerprint> = {
      'apps/server/src/i18n/phrases.ts': phrasesSample,
      'scripts/perf/run.ts': runSample,
      phrase: phraseSample,
    };
    const phrasesBuf = readFileSync(resolve(REPO_ROOT, 'apps/server/src/i18n/phrases.ts'));
    expect(phrasesSample).toEqual({
      algorithm: 'sha256',
      bytes: phrasesBuf.byteLength,
      digest: createHash('sha256').update(phrasesBuf).digest('hex'),
    });
    const runBuf = readFileSync(resolve(REPO_ROOT, 'scripts/perf/run.ts'));
    expect(runSample).toEqual({
      algorithm: 'sha256',
      bytes: runBuf.byteLength,
      digest: createHash('sha256').update(runBuf).digest('hex'),
    });
    expect(phraseSample.bytes).toBe(0);
    expect(phraseSample.digest).toBe(createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
    expect(JSON.stringify(samples, null, 2)).not.toMatch(PHRASE_HEX_PROXIMITY_RE);
    expect(JSON.stringify(samples)).not.toMatch(PHRASE_HEX_PROXIMITY_RE);
  });
});
