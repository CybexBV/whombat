/**
 * Path 7 benchmark worker: Integrated Chat Markdown, foldLead, and emoji pipeline.
 *
 * Variants:
 * - `baseline`: Frozen pre-optimization `@whombat/core` baseline (`scripts/perf/baselines/07-chat-markdown-baseline.ts`).
 * - `7a`: Actual integrated production `@whombat/core` (`parseMessage`, `foldLead`, `splitEmoji`, `emojiOnlyCount`).
 * - `7b`: Actual integrated production `@whombat/core` + `IncrementalMarkdownParser` for streaming replies.
 */

import { emojiOnlyCount, splitEmoji } from '@whombat/core/text/emoji';
import { foldLead } from '@whombat/core/text/fold';
import { IncrementalMarkdownParser, parseMessage } from '@whombat/core/text/markdown';
import {
  emojiOnlyCountBaseline,
  foldLeadBaseline,
  parseMessageBaseline,
  splitEmojiBaseline,
} from '../baselines/07-chat-markdown-baseline.ts';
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

function buildTypicalMessages(rng: SeededRng, count: number): string[] {
  const templates = [
    (i: number) =>
      `Checked **service-${i}** on \`10.100.0.${(i % 200) + 10}\`. Latency is _normal_ and logs are clean.`,
    (i: number) =>
      `Hey @Alice, can you review https://status.example.com/runs/${1000 + i}? The deploy finished in 14s.`,
    (i: number) =>
      `### Summary ${i}\n\n| Host | CPU | Mem |\n| :--- | ---: | ---: |\n| node-${i} | 12% | 48% |\n| node-${i + 1} | 19% | 51% |\n\nAll checks passed.`,
    (i: number) =>
      `- [x] Rotate key for \`app-${i}\`\n- [ ] Verify backup on \`storage-${i}.example.com\`\n  - Nested check for shard ${i % 4}`,
    () => '👍 🎉',
    () => 'Step 1\uFE0F\u20E3 done, moving to 2\uFE0F\u20E3 #️⃣ *️⃣ with 🚀 and 👩‍💻!',
    (i: number) =>
      `> Note from run #${i}: "don't retry" until the queue drains.\n\n\`\`\`ts\nexport const id = ${i};\nconsole.log("ok");\n\`\`\``,
    (i: number) =>
      `The nightly job processed ${100 + i} invoices without errors. "Everything looks good" — next run is scheduled for 02:00 UTC.`,
  ];
  const msgs: string[] = [];
  for (let i = 0; i < count; i++) {
    const fn = templates[rng.int(0, templates.length - 1)] as (idx: number) => string;
    msgs.push(fn(i));
  }
  return msgs;
}

function buildLargeReply(): string {
  const sections: string[] = [];
  for (let s = 1; s <= 56; s++) {
    sections.push(
      `## Section ${s}: Cluster Diagnostics\n\n` +
        `This section summarizes **node group ${s}** across \`10.100.${s}.0/24\`. ` +
        `Review [dashboard ${s}](https://metrics.example.com/g/${s}) or ping @Ops if alerts spike. ` +
        `Here's a quick check: "quoted text" with _italic_ and ~~stale~~ metrics.\n\n` +
        `| Metric | Baseline | Current | Status |\n` +
        `| :--- | ---: | ---: | :---: |\n` +
        `| p50 latency | 12 ms | 11 ms | ok |\n` +
        `| p95 latency | 48 ms | 42 ms | ok |\n` +
        `| Queue depth | 4 | 3 | ok |\n` +
        `| Error rate | 0.01% | 0.00% | ok |\n\n` +
        `- [x] Verified replica lag on \`db-${s}.example.com\`\n` +
        `- [x] Confirmed disk headroom above 40%\n` +
        `  - Partition \`/var/lib/data\` at 51%\n` +
        `- [ ] Archive diagnostic bundle ${s}\n\n` +
        `\`\`\`json\n{"group": ${s}, "healthy": true, "endpoint": "https://api.example.com/v1/g/${s}"}\n\`\`\`\n`,
    );
  }
  const text = sections.join('\n');
  // Keep strictly within the 48,000-character message contract limit (~40 KB).
  return text.length > 44_000 ? text.slice(0, 44_000) : text;
}

function splitIntoChunks(text: string, chunkCount: number): string[] {
  const chunks: string[] = [];
  const step = Math.ceil(text.length / chunkCount);
  for (let i = 0; i < text.length; i += step) {
    chunks.push(text.slice(i, i + step));
  }
  return chunks;
}

async function main(): Promise<void> {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const rng = new SeededRng(0x07c4a701);

  const typicalMsgs = buildTypicalMessages(rng, 200);
  const typicalBytes = typicalMsgs.reduce((acc, m) => acc + Buffer.byteLength(m, 'utf8'), 0);

  const largeReply = buildLargeReply();
  const largeReplyBytes = Buffer.byteLength(largeReply, 'utf8');

  const streamText = largeReply.slice(0, 20_000);
  const streamChunks = splitIntoChunks(streamText, 25);
  const streamBytes = Buffer.byteLength(streamText, 'utf8');

  const opts = quick
    ? { warmupRuns: 3, minSamples: 10, maxSamples: 30, minWallMs: 80, maxWallMs: 1200 }
    : { warmupRuns: 10, minSamples: 35, maxSamples: 200, minWallMs: 500, maxWallMs: 5000 };

  const parseFn = variant === 'baseline' ? parseMessageBaseline : parseMessage;
  const foldFn = variant === 'baseline' ? foldLeadBaseline : foldLead;
  const splitFn = variant === 'baseline' ? splitEmojiBaseline : splitEmoji;
  const countFn = variant === 'baseline' ? emojiOnlyCountBaseline : emojiOnlyCount;

  const payloads: WorkerPayload[] = [];

  // 1. Typical 200 chat messages (parse + fold + emoji)
  const typicalStats = await measureSyncWorkload(
    () => {
      let acc = 0;
      for (let i = 0; i < typicalMsgs.length; i++) {
        const msg = typicalMsgs[i] as string;
        const blocks = parseFn(msg);
        const lead = foldFn(msg);
        const parts = splitFn(msg);
        const only = countFn(msg);
        acc += blocks.length + (lead ? lead.length : 0) + parts.length + only;
      }
      return acc;
    },
    { ...opts, unitsPerCall: typicalMsgs.length, unitName: 'messages' },
  );
  payloads.push({
    variant,
    workload: 'typical_200_msgs',
    stats: typicalStats,
    extra: { messageCount: typicalMsgs.length, exactUtf8Bytes: typicalBytes },
  });

  // 2. Large contract-valid reply (<= 48,000 chars)
  const largeStats = await measureSyncWorkload(
    () => {
      const blocks = parseFn(largeReply);
      const lead = foldFn(largeReply);
      return blocks.length + (lead ? lead.length : 0);
    },
    { ...opts, unitsPerCall: 1, unitName: 'replies' },
  );
  payloads.push({
    variant,
    workload: 'large_reply',
    stats: largeStats,
    extra: { charLength: largeReply.length, exactUtf8Bytes: largeReplyBytes },
  });

  // 3. 25-chunk incremental streaming reply
  const streamStats = await measureSyncWorkload(
    () => {
      if (variant === '7b') {
        const parser = new IncrementalMarkdownParser();
        let total = 0;
        for (let i = 0; i < streamChunks.length; i++) {
          total += parser.append(streamChunks[i] as string).length;
        }
        return total;
      }
      let buf = '';
      let total = 0;
      for (let i = 0; i < streamChunks.length; i++) {
        buf += streamChunks[i] as string;
        total += parseFn(buf).length;
      }
      return total;
    },
    { ...opts, unitsPerCall: streamChunks.length, unitName: 'chunks' },
  );
  payloads.push({
    variant,
    workload: 'streaming_25_chunks',
    stats: streamStats,
    extra: {
      chunkCount: streamChunks.length,
      charLength: streamText.length,
      exactUtf8Bytes: streamBytes,
    },
  });

  process.stdout.write(`__PERF_JSON__${JSON.stringify(payloads)}\n`);
}

await main();
