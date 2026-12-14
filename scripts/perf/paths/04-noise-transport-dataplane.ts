import { MAX_MESSAGE_BYTES, secureByteStream } from '@whombat/secure-channel';
import { measureWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import { asStream, ceilings, connect, MiB, transfer } from '../prototypes/04-noise-transport.ts';

const variant = process.argv[process.argv.indexOf('--variant') + 1];
if (variant !== 'baseline' && variant !== '4a' && variant !== '4b') throw Error('invalid variant');
const quick = process.argv.includes('--quick');
const payloads: WorkerPayload[] = [];
const data = new SeededRng(4).bytes(8 * MiB);
for (const [web, size, width] of [
  [false, 8, MAX_MESSAGE_BYTES],
  [false, 8, 65536],
  [false, 1, 512],
  [true, 1, 512],
  [true, 4, MAX_MESSAGE_BYTES],
] as const) {
  const { initiator, responder } = await connect(web);
  const out = asStream(responder, variant),
    input = secureByteStream(initiator);
  const bytes = data.subarray(0, size * MiB);
  const workload = `OpenSSL to ${web ? 'PureJS' : 'OpenSSL'} ${size} MiB writes ${width}`;
  let frames = 0,
    stalls = 0;
  try {
    const stats = await measureWorkload(
      async () => {
        const before = responder.stats();
        const result = await transfer(out, input, bytes, width);
        const after = responder.stats();
        frames = after.framesSent - before.framesSent;
        stalls = result.stalls;
        if (after.bytesSent - before.bytesSent !== bytes.length) throw Error('incorrect byte count');
        return result;
      },
      {
        unitsPerCall: size,
        unitName: 'MiB',
        warmupRuns: quick ? 1 : 3,
        minSamples: quick ? 2 : 15,
        minWallMs: quick ? 10 : 500,
      },
    );
    payloads.push({ variant, workload, stats, extra: { bytes: bytes.length, frames, stalls, ceilings } });
  } finally {
    await out.close();
  }
}
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
