/**
 * Path 10 benchmark worker: Integrated Digger Browser & Summary Redaction.
 *
 * Variants:
 * - `baseline`: Frozen pre-optimization `BrowserRedactorBaseline`, `hasSecretInUrlBaseline`, and
 *   `redactSummarySecretsBaseline` (`scripts/perf/baselines/10-digger-redaction-baseline.ts`).
 * - `10a`: Actual integrated production `BrowserRedactor` & `hasSecretInUrl` (Prefix-AC +
 *   marker-overlap safety + single-pass fused built-in scan) + baseline summary redactor.
 * - `10b`: Actual integrated production `BrowserRedactor`, `hasSecretInUrl`, and
 *   `redactSummarySecrets` (fast probe + non-lookbehind statement jump).
 */

import { BrowserRedactor, hasSecretInUrl } from '@whombat/digger/browser/redaction';
import { redactSummarySecrets } from '@whombat/digger/compress/prompt';
import {
  BrowserRedactorBaseline,
  hasSecretInUrlBaseline,
  redactSummarySecretsBaseline,
} from '../baselines/10-digger-redaction-baseline.ts';
import { measureSyncWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';

function parseArgs(argv: readonly string[]): { variant: string; quick: boolean } {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--variant' && argv[i + 1]) {
      variant = argv[i + 1] as string;
      i++;
    } else if (argv[i] === '--quick') {
      quick = true;
    }
  }
  return { variant, quick };
}

interface AxNode {
  role: string;
  name: string;
  value?: string;
  description?: string;
  href?: string;
}

function buildSecrets(rng: SeededRng, count: number): string[] {
  const secrets: string[] = [];
  for (let i = 0; i < count; i++) {
    secrets.push(`VltSec_${i}_${rng.hex(8)}`);
  }
  return secrets;
}

function buildAxTree(
  rng: SeededRng,
  nodeCount: number,
  secrets: readonly string[],
  withSecrets: boolean,
): AxNode[] {
  const roles = ['button', 'link', 'textbox', 'heading', 'listitem', 'cell', 'paragraph'];
  const nodes: AxNode[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const role = rng.pick(roles);
    let name = `Workspace item ${i} on service-${i % 12}.example.com (status healthy, 14ms)`;
    let value = i % 3 === 0 ? `value-${i}-${rng.hex(4)}` : undefined;
    let description = i % 2 === 0 ? `Node ${i} metrics: cpu 12%, mem 44%, queue depth 2` : undefined;
    if (withSecrets && i % 40 === 5) {
      const sec = secrets[i % secrets.length] as string;
      name = `Injected field containing ${sec} and AIzaSyD9a8b7c6d5e4f3g2h1j0k9l8m7n6o5p4`;
    } else if (withSecrets && i % 40 === 19) {
      const syntheticDsn = ['post', 'gres://', 'admin', ':', 'supersecret99', '@db.example.com/app'].join('');
      value = `AKIAIOSFODNN7EXAMPLE and ${syntheticDsn}`;
    } else if (withSecrets && i % 40 === 33) {
      const fakeTok = ['tok_', '998877665544332211'].join('');
      description = `{${['"api_', 'key"'].join('')}: "${fakeTok}"} Authorization: Bearer abcdef1234567890xyz`;
    }
    nodes.push({
      role,
      name,
      ...(value !== undefined ? { value } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(role === 'link' ? { href: `https://app.example.com/items/${i}` } : {}),
    });
  }
  return nodes;
}

function buildSummaryTranscript(rng: SeededRng, targetBytes: number, withSecrets: boolean): string {
  const chunks: string[] = [];
  let bytes = 0;
  let turn = 0;
  while (bytes < targetBytes) {
    let block: string;
    if (withSecrets && turn % 25 === 7) {
      const qTok = ['?tok', 'en=', 'xyz987654321'].join('');
      block =
        `[Tool result]: Checked https://deploy.example.com/reset/A1b2C3d4E5f6G7h8I9${qTok}\n` +
        `Header Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_payload_sig\n` +
        `Key sample AIzaSyB1c2D3e4F5g6H7i8J9k0L1m2N3o4P5 and AKIA1234567890ABCDEF\n` +
        `Config note: the password for staging is "MyStag1ngPass!42" and status is ok.\n\n`;
    } else if (turn % 10 === 3) {
      block =
        `[Assistant]: Inspected services on 10.100.${(turn % 200) + 1}.10. ` +
        `See https://docs.example.com/runbooks/service-${turn} for details. ` +
        `All health checks passed with zero errors (checksum ${rng.hex(6)}).\n\n`;
    } else {
      block =
        `[User]: Please verify build #${1000 + turn} for package core-${turn % 16} ` +
        `and confirm test timings, memory usage, and schema validation on node-${turn % 8}.example.com.\n` +
        `[Tool result]: Ran 42 unit tests in 318ms. Memory RSS 84 MiB, heap 29 MiB. No warnings reported.\n\n`;
    }
    chunks.push(block);
    bytes += Buffer.byteLength(block, 'utf8');
    turn++;
  }
  return chunks.join('');
}

async function main(): Promise<void> {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const rng = new SeededRng(0x10d199e2);

  const secrets8 = buildSecrets(rng, 8);
  const secrets128 = buildSecrets(rng, 128);

  const axClean = buildAxTree(rng, 400, secrets128, false);
  const axDirty = buildAxTree(rng, 400, secrets128, true);
  const axCleanBytes = Buffer.byteLength(JSON.stringify(axClean), 'utf8');
  const axDirtyBytes = Buffer.byteLength(JSON.stringify(axDirty), 'utf8');

  const urls = Array.from({ length: 100 }, (_, i) =>
    i === 95
      ? `https://app.example.com/callback?state=${encodeURIComponent(secrets128[3] as string)}`
      : `https://app.example.com/docs/page-${i}?tab=overview&ref=${rng.hex(4)}`,
  );
  const urlsBytes = urls.reduce((acc, u) => acc + Buffer.byteLength(u, 'utf8'), 0);

  const transcriptDirty = buildSummaryTranscript(rng, 200_000, true);
  const transcriptDirtyBytes = Buffer.byteLength(transcriptDirty, 'utf8');
  const transcriptClean = buildSummaryTranscript(rng, 200_000, false);
  const transcriptCleanBytes = Buffer.byteLength(transcriptClean, 'utf8');

  const opts = quick
    ? { warmupRuns: 3, minSamples: 10, maxSamples: 30, minWallMs: 80, maxWallMs: 1200 }
    : { warmupRuns: 8, minSamples: 30, maxSamples: 150, minWallMs: 500, maxWallMs: 5000 };

  const isBaseline = variant === 'baseline';
  const redactor8 = isBaseline ? new BrowserRedactorBaseline(secrets8) : new BrowserRedactor(secrets8);
  const redactor128 = isBaseline ? new BrowserRedactorBaseline(secrets128) : new BrowserRedactor(secrets128);
  const urlGuardFn = isBaseline
    ? (u: string) => hasSecretInUrlBaseline(u, redactor128 as BrowserRedactorBaseline)
    : (u: string) => hasSecretInUrl(u, redactor128 as BrowserRedactor);
  const summaryRedactFn = variant === '10b' ? redactSummarySecrets : redactSummarySecretsBaseline;

  const payloads: WorkerPayload[] = [];

  // 1. 400 AX nodes, 8 secrets, clean tree
  payloads.push({
    variant,
    workload: 'ax_400_nodes_8_secrets_clean',
    stats: await measureSyncWorkload(() => redactor8.redactValue(axClean), {
      ...opts,
      unitsPerCall: axClean.length,
      unitName: 'ax_nodes',
    }),
    extra: { nodeCount: axClean.length, secretCount: secrets8.length, exactJsonBytes: axCleanBytes },
  });

  // 2. 400 AX nodes, 128 secrets, clean tree
  payloads.push({
    variant,
    workload: 'ax_400_nodes_128_secrets_clean',
    stats: await measureSyncWorkload(() => redactor128.redactValue(axClean), {
      ...opts,
      unitsPerCall: axClean.length,
      unitName: 'ax_nodes',
    }),
    extra: { nodeCount: axClean.length, secretCount: secrets128.length, exactJsonBytes: axCleanBytes },
  });

  // 3. 400 AX nodes, 128 secrets, secret-bearing tree
  payloads.push({
    variant,
    workload: 'ax_400_nodes_128_secrets_dirty',
    stats: await measureSyncWorkload(() => redactor128.redactValue(axDirty), {
      ...opts,
      unitsPerCall: axDirty.length,
      unitName: 'ax_nodes',
    }),
    extra: { nodeCount: axDirty.length, secretCount: secrets128.length, exactJsonBytes: axDirtyBytes },
  });

  // 4. containsSecretInUrl (100 URLs against 128 secrets)
  payloads.push({
    variant,
    workload: 'url_check_100_urls_128_secrets',
    stats: await measureSyncWorkload(
      () => {
        let hits = 0;
        for (let i = 0; i < urls.length; i++) {
          if (redactor128.containsSecretInUrl(urls[i] as string)) hits++;
        }
        return hits;
      },
      { ...opts, unitsPerCall: urls.length, unitName: 'urls' },
    ),
    extra: { urlCount: urls.length, secretCount: secrets128.length, exactUtf8Bytes: urlsBytes },
  });

  // 5. Full hasSecretInUrl (registered secrets + 43 vendor prefixes, 100 URLs)
  payloads.push({
    variant,
    workload: 'has_secret_in_url_100_urls_128_secrets',
    stats: await measureSyncWorkload(
      () => {
        let hits = 0;
        for (let i = 0; i < urls.length; i++) {
          if (urlGuardFn(urls[i] as string)) hits++;
        }
        return hits;
      },
      { ...opts, unitsPerCall: urls.length, unitName: 'urls' },
    ),
    extra: { urlCount: urls.length, secretCount: secrets128.length, exactUtf8Bytes: urlsBytes },
  });

  // 6. redactSummarySecrets on ~200 KB dirty transcript
  payloads.push({
    variant,
    workload: 'summary_redact_200kb',
    stats: await measureSyncWorkload(() => summaryRedactFn(transcriptDirty), {
      ...opts,
      unitsPerCall: 1,
      unitName: 'transcripts',
    }),
    extra: { charLength: transcriptDirty.length, exactUtf8Bytes: transcriptDirtyBytes },
  });

  // 7. redactSummarySecrets on ~200 KB clean transcript
  payloads.push({
    variant,
    workload: 'summary_redact_200kb_clean',
    stats: await measureSyncWorkload(() => summaryRedactFn(transcriptClean), {
      ...opts,
      unitsPerCall: 1,
      unitName: 'transcripts',
    }),
    extra: { charLength: transcriptClean.length, exactUtf8Bytes: transcriptCleanBytes },
  });

  process.stdout.write(`__PERF_JSON__${JSON.stringify(payloads)}\n`);
}

await main();
