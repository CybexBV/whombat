import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PodMemorySampler, readCgroupMemory } from './memory';

const fakeCgroup = () => mkdtempSync(join(tmpdir(), 'wb-fake-cgroup-'));

describe('readCgroupMemory', () => {
  it('reads current and peak bytes from a cgroup folder', async () => {
    const dir = fakeCgroup();
    writeFileSync(join(dir, 'memory.current'), '268435456\n');
    writeFileSync(join(dir, 'memory.peak'), '402653184\n');
    expect(await readCgroupMemory(dir)).toEqual({
      currentBytes: 268_435_456,
      peakBytes: 402_653_184,
    });
  });

  it('returns null for missing or non-numeric cgroup files', async () => {
    const dir = fakeCgroup();
    writeFileSync(join(dir, 'memory.current'), 'max\n');
    expect(await readCgroupMemory(dir)).toEqual({ currentBytes: null, peakBytes: null });
    expect(await readCgroupMemory(join(dir, 'does-not-exist'))).toEqual({
      currentBytes: null,
      peakBytes: null,
    });
  });
});

describe('PodMemorySampler', () => {
  it('tracks peak memory during a warm turn without attributing a higher stale lifetime peak', async () => {
    const dir = fakeCgroup();
    const MiB = 1024 * 1024;
    writeFileSync(join(dir, 'memory.current'), `${300 * MiB}\n`);
    writeFileSync(join(dir, 'memory.peak'), `${950 * MiB}\n`);

    const sampler = new PodMemorySampler(dir, { intervalMs: 0, opened: false });
    await sampler.sample();

    writeFileSync(join(dir, 'memory.current'), `${520 * MiB}\n`);
    await sampler.sample();

    writeFileSync(join(dir, 'memory.current'), `${340 * MiB}\n`);
    const summary = await sampler.stop();

    expect(summary).toEqual({
      peakBytes: 520 * MiB,
      startBytes: 300 * MiB,
      endBytes: 340 * MiB,
      cgroupPeakBytes: 950 * MiB,
      samples: 3,
    });
    // Stopping a second time returns the same summary without resampling.
    expect(await sampler.stop()).toEqual(summary);
  });

  it('captures a between-samples spike when memory.peak rises during a warm turn', async () => {
    const dir = fakeCgroup();
    const MiB = 1024 * 1024;
    writeFileSync(join(dir, 'memory.current'), `${250 * MiB}\n`);
    writeFileSync(join(dir, 'memory.peak'), `${400 * MiB}\n`);

    const sampler = new PodMemorySampler(dir, { intervalMs: 0, opened: false });
    await sampler.sample();

    // A short-lived child spiked to 640 MiB and exited before the final sample.
    writeFileSync(join(dir, 'memory.current'), `${270 * MiB}\n`);
    writeFileSync(join(dir, 'memory.peak'), `${640 * MiB}\n`);
    const summary = await sampler.stop();

    expect(summary).toMatchObject({
      peakBytes: 640 * MiB,
      startBytes: 250 * MiB,
      endBytes: 270 * MiB,
      cgroupPeakBytes: 640 * MiB,
      samples: 2,
    });
  });

  it('uses memory.peak as a floor when this turn opened the pod', async () => {
    const dir = fakeCgroup();
    const MiB = 1024 * 1024;
    writeFileSync(join(dir, 'memory.current'), `${180 * MiB}\n`);
    writeFileSync(join(dir, 'memory.peak'), `${420 * MiB}\n`);

    const sampler = new PodMemorySampler(dir, { intervalMs: 0, opened: true });
    await sampler.sample();
    const summary = await sampler.stop();

    expect(summary).toMatchObject({
      peakBytes: 420 * MiB,
      cgroupPeakBytes: 420 * MiB,
    });
  });

  it('works when memory.peak is absent (older kernels) and returns null when unreadable', async () => {
    const dir = fakeCgroup();
    writeFileSync(join(dir, 'memory.current'), '123456\n');
    const sampler = new PodMemorySampler(dir, { intervalMs: 0 });
    await sampler.sample();
    writeFileSync(join(dir, 'memory.current'), '234567\n');
    expect(await sampler.stop()).toEqual({
      peakBytes: 234_567,
      startBytes: 123_456,
      endBytes: 234_567,
      cgroupPeakBytes: null,
      samples: 2,
    });

    const missing = new PodMemorySampler(join(dir, 'missing'), { intervalMs: 0 });
    expect(await missing.stop()).toBeNull();
  });
});
