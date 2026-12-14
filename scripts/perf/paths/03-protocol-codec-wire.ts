import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { RequestMessage, ResultMessage } from '@whombat/protocol/session';
import { z } from 'zod';
import { measureSyncWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import { runWorkerProcess, type WorkerPayload } from '../lib/runner-process.ts';

// Zod captures its JIT flag at schema construction. Use a fresh process
// for client measurements and configure it before any protocol imports.
const client = process.argv.includes('--client');
if (client) z.config({ jitless: true });
const { decodeApplianceMessage, decodeClientMessage, encodeSessionMessage } = await import(
  '../../../packages/protocol/src/session/codec.ts'
);
const { adaptiveInflate, fastAppliance, fastClient, fastEncode, nodeInflater } = await import(
  '../prototypes/03-protocol-codec.ts'
);
const { inflateRawLimited } = await import('../../../packages/protocol/src/deflate.ts');
const variant = process.argv[process.argv.indexOf('--variant') + 1] ?? '';
if (!variant || !['baseline', '3a', '3b'].includes(variant)) throw Error('invalid variant');
const stock = variant === 'baseline',
  quick = process.argv.includes('--quick');
const rng = new SeededRng(3);
const payloads: WorkerPayload[] = [];
const inflate = stock ? inflateRawLimited : variant === '3a' ? adaptiveInflate : nodeInflater(inflateRawSync);
async function run(workload: string, fn: () => unknown, size: number) {
  const stats = await measureSyncWorkload(fn, {
    unitsPerCall: size,
    unitName: 'bytes',
    ...(quick ? { warmupRuns: 2, minSamples: 4, minWallMs: 10, maxSamples: 16 } : {}),
  });
  payloads.push({
    variant,
    workload,
    stats,
    extra: {
      inflate: variant === '3b' ? 'Node-only zlib' : stock ? 'stock fflate' : 'portable adaptive fflate',
      jitless: z.config().jitless ?? false,
    },
  });
}
const rows = Array.from({ length: 400 }, (_, i) => ({
  id: i,
  title: rng.hex(20),
  active: i % 3 === 0,
  labels: [i, null, 'example'],
}));
const id = rng.hex(16);
const request: RequestMessage = { t: 'request', id, op: 'channels.list', deadlineMs: 5000, input: rows };
const result: ResultMessage = { t: 'result', id, kind: 'ok', output: rows };
const req = Buffer.from(JSON.stringify(request)),
  res = Buffer.from(JSON.stringify(result));
if (client) {
  const { decodeControl } = await import('../../../packages/client/src/session/control-decode.ts');

  await run(
    'decodeApplianceMessage (jitless)',
    () => (stock ? decodeApplianceMessage : fastAppliance)(res),
    res.length,
  );
  await run('decodeControl (jitless)', () => decodeControl(res), res.length);
  for (const size of [111000, 524288, 65536]) {
    const plain = Buffer.from(
      res
        .toString()
        .repeat(Math.ceil(size / res.length))
        .slice(0, size),
    );
    const compressed = deflateRawSync(plain, { level: 1 });
    await run(`inflate ${size}`, () => inflate(compressed, size === 65536 ? size : 524288), size);
  }
} else {
  const { compressControlPayload } = await import('../../../apps/server/src/managed/wire-compression.ts');
  await run('encodeSessionMessage', () => (stock ? encodeSessionMessage : fastEncode)(result), res.length);
  await run('decodeClientMessage', () => (stock ? decodeClientMessage : fastClient)(req), req.length);
  payloads.push(
    ...(await runWorkerProcess(process.argv[1] as string, [
      '--client',
      '--variant',
      variant,
      ...(quick ? ['--quick'] : []),
    ])),
  );
  for (const size of [262143, 262144, 262145, 0]) {
    const plain = size ? Buffer.alloc(size, res) : rng.bytes(262144);
    await run(
      `compressControlPayload ${size || 'incompressible'}`,
      () => compressControlPayload(plain),
      plain.length,
    );
  }
}
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
