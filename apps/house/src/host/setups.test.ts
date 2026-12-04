// Setups end on time, end with a pause, end by themselves, take files in pieces and never act after a cancel.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOUSE_SETUP_STEP_MAX_SECONDS, type HouseSetupAnswer, type HouseSetupStep } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type AnyIntegration, defineIntegration, type SetupResult } from '../integrations/integration.js';
import { HouseStore } from '../store/store.js';
import { HouseHost } from './host.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const PAIRING: HouseSetupStep = { kind: 'pairing_window', stepKey: 'hue.press_link', seconds: 5 };
const FILE_STEP: HouseSetupStep = {
  kind: 'file',
  stepKey: 'knx.project_file',
  accept: ['.knxproj'],
  maxBytes: 3 * 1024 * 1024,
};

interface Script {
  begin?: () => Promise<SetupResult<{ host: string }>>;
  continue?: (answer: HouseSetupAnswer) => Promise<SetupResult<{ host: string }>>;
}

function setupHost(script: Script, options: Partial<ConstructorParameters<typeof HouseHost>[0]> = {}) {
  const signals: AbortSignal[] = [];
  const answers: HouseSetupAnswer[] = [];
  const def: AnyIntegration = defineIntegration<{ host: string }>({
    id: 'knx',
    configVersion: 1,
    sharing: 'shared',
    network: { homePorts: [3671] },
    configSchema: z.object({ host: z.string() }),
    textKeys: [],
    async beginSetup(ctx) {
      signals.push(ctx.signal);
      return script.begin ? script.begin() : { kind: 'step', step: PAIRING, state: { turn: 1 } };
    },
    async continueSetup(ctx, _state, answer) {
      signals.push(ctx.signal);
      answers.push(answer);
      return script.continue
        ? script.continue(answer)
        : { kind: 'done', config: { host: '192.0.2.50' }, title: 'Office KNX', uniqueKey: 'knx:office' };
    },
    async start() {
      return {
        devices: () => [],
        stateOf: () => null,
        act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
        stop: async () => undefined,
      };
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'house-setups-'));
  const store = new HouseStore({ stateDir: dir, sealingKey: randomBytes(32) });
  const host = new HouseHost({
    store,
    integrations: [def],
    backupDir: null,
    localAddress: null,
    log: { info() {}, warn() {}, error() {} },
    ...options,
  });
  cleanups.push(async () => {
    await host.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { host, store, signals, answers };
}

async function begin(host: HouseHost) {
  return host.beginSetup({ integration: 'knx', found: null, host: '192.0.2.50' });
}

describe('setup turns', () => {
  it('ends a turn past its limit and closes what the setup opened', async () => {
    const { host, signals } = setupHost(
      { continue: () => new Promise(() => {}) },
      { setupTurnLimitMs: (step) => (step?.kind === 'pairing_window' ? 40 : 10_000) },
    );
    await host.start();
    const first = await begin(host);
    expect(first).toMatchObject({ kind: 'step', step: { kind: 'pairing_window' } });

    const timedOut = await host.continueSetup({ setupId: first.setupId, answer: { kind: 'pairing_open' } });
    expect(timedOut).toMatchObject({ kind: 'error', errorCode: 'timed_out', step: null });
    expect(signals.every((s) => s.aborted)).toBe(true);
    await expect(
      host.continueSetup({ setupId: first.setupId, answer: { kind: 'pairing_open' } }),
    ).rejects.toMatchObject({ code: 'setup_not_found' });

    // The first turn has its own limit too.
    const slowBegin = setupHost({ begin: () => new Promise(() => {}) }, { setupBeginLimitMs: 40 });
    await slowBegin.host.start();
    expect(await begin(slowBegin.host)).toMatchObject({ kind: 'error', errorCode: 'timed_out' });
    expect(slowBegin.signals[0]?.aborted).toBe(true);
  });

  it('gives a form turn the time its step says the answer takes', async () => {
    const slowForm: HouseSetupStep = {
      kind: 'form',
      stepKey: 'knx.gateway',
      seconds: 90,
      fields: [{ key: 'code', kind: 'text', labelKey: 'knx.gateway.code', optional: false }],
    };
    const { host } = setupHost({
      begin: async () => ({ kind: 'step', step: slowForm, state: { turn: 1 } }),
      // The answer takes 80 s (a pairing): more than a minute, within the step's own 90 s.
      continue: () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                kind: 'done',
                config: { host: '192.0.2.50' },
                title: 'Office KNX',
                uniqueKey: 'knx:office',
              }),
            80_000,
          ),
        ),
    });
    await host.start();
    const first = await begin(host);
    expect(first).toMatchObject({ kind: 'step', step: { kind: 'form', seconds: 90 } });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const turn = host.continueSetup({
        setupId: first.setupId,
        answer: { kind: 'form', values: { code: '1234-567-8901' } },
      });
      await vi.advanceTimersByTimeAsync(80_000);
      expect(await turn).toMatchObject({ kind: 'done', title: 'Office KNX' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a new setup while paused and ends the open ones when the pause starts', async () => {
    const { host, signals } = setupHost({});
    await host.start();
    const open = await begin(host);
    expect(open.kind).toBe('step');

    await host.setPaused(true);
    expect(signals[0]?.aborted).toBe(true);
    await expect(begin(host)).rejects.toMatchObject({ code: 'paused' });
    await expect(
      host.continueSetup({ setupId: open.setupId, answer: { kind: 'pairing_open' } }),
    ).rejects.toMatchObject({ code: 'setup_not_found' });
  });

  it('ends a setup nobody answers by itself', async () => {
    const { host, signals } = setupHost({}, { setupTtlMs: 40 });
    await host.start();
    const open = await begin(host);
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    await expect(
      host.continueSetup({ setupId: open.setupId, answer: { kind: 'pairing_open' } }),
    ).rejects.toMatchObject({ code: 'setup_not_found' });
  });

  it('lets nothing a cancelled setup answers take effect', async () => {
    let finish!: () => void;
    const { host, store } = setupHost({
      continue: () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              kind: 'done',
              config: { host: '192.0.2.50' },
              title: 'Office KNX',
              uniqueKey: 'knx:office',
            });
        }),
    });
    await host.start();
    const open = await begin(host);
    const turn = host.continueSetup({ setupId: open.setupId, answer: { kind: 'pairing_open' } });
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(host.cancelSetup(open.setupId)).toEqual({ cancelled: true });
    finish();
    await expect(turn).rejects.toMatchObject({ code: 'setup_not_found' });
    expect(store.listInstances()).toHaveLength(0);
  });

  it('passes an integration’s advice key and its own English on to the apps', async () => {
    const words = { 'knx.project_file': 'Pick your ETS export.' };
    const { host } = setupHost({
      begin: async () => ({ kind: 'step', step: FILE_STEP, state: {}, words }),
      continue: async () => ({
        kind: 'error',
        errorCode: 'bad_file',
        hintKey: 'knx.project_file.hint',
        detail: null,
        step: FILE_STEP,
        state: {},
        words,
      }),
    });
    await host.start();
    const first = await begin(host);
    expect(first).toMatchObject({ kind: 'step', words });
    const refused = await host.continueSetup({
      setupId: first.setupId,
      answer: { kind: 'file', name: 'x.csv', contentBase64: 'eA==' },
    });
    expect(refused).toMatchObject({ kind: 'error', hintKey: 'knx.project_file.hint', words });

    // A plain turn carries neither.
    const plain = setupHost({});
    await plain.host.start();
    const turn = await begin(plain.host);
    expect(turn).not.toHaveProperty('words');
  });
});

describe('setup staging', () => {
  it('clears what setups of an earlier run left behind when the host starts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'house-staging-'));
    const left = join(dir, '.setup-staging', 'hst_left');
    mkdirSync(left, { recursive: true });
    writeFileSync(join(left, 'stick.bin'), 'half a pairing');
    const store = new HouseStore({ stateDir: dir, sealingKey: randomBytes(32) });
    const host = new HouseHost({
      store,
      integrations: [],
      backupDir: null,
      localAddress: null,
      log: { info() {}, warn() {}, error() {} },
    });
    cleanups.push(async () => {
      await host.stop();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
    expect(existsSync(join(dir, '.setup-staging'))).toBe(false);
  });

  it('cuts a step’s wait to the longest one turn may take, and waits that long', async () => {
    const long: HouseSetupStep = { kind: 'pairing_window', stepKey: 'zigbee.pairing_window', seconds: 600 };
    const limits: (HouseSetupStep | null)[] = [];
    const { host } = setupHost(
      {
        begin: async () => ({ kind: 'step', step: long, state: {} }),
        continue: async () => ({
          kind: 'error',
          errorCode: 'timed_out',
          detail: null,
          step: long,
          state: {},
        }),
      },
      {
        setupTurnLimitMs: (step) => {
          limits.push(step);
          return 10_000;
        },
      },
    );
    await host.start();
    const first = await begin(host);
    expect(first).toMatchObject({ kind: 'step', step: { seconds: HOUSE_SETUP_STEP_MAX_SECONDS } });
    const again = await host.continueSetup({ setupId: first.setupId, answer: { kind: 'pairing_open' } });
    expect(again).toMatchObject({ kind: 'error', step: { seconds: HOUSE_SETUP_STEP_MAX_SECONDS } });
    // The next turn's wait is counted from the step the person was given.
    expect(limits.at(-1)).toMatchObject({ seconds: HOUSE_SETUP_STEP_MAX_SECONDS });
  });
});

describe('setup files in pieces', () => {
  const piece = (bytes: Buffer, from: number, to: number) => bytes.subarray(from, to).toString('base64');

  it('assembles the pieces in order, checks the sha256 and answers the file step with them', async () => {
    const fileStep = setupHost({
      begin: async () => ({ kind: 'step', step: FILE_STEP, state: null }),
      continue: async (answer) =>
        answer.kind === 'file'
          ? { kind: 'done', config: { host: '192.0.2.50' }, title: 'Office KNX', uniqueKey: 'knx:office' }
          : { kind: 'error', errorCode: 'bad_file', detail: null, step: FILE_STEP, state: null },
    });
    const { host, answers } = fileStep;
    await host.start();
    const open = await begin(host);
    const bytes = randomBytes(1536 * 1024);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const MiB = 1024 * 1024;
    const size = bytes.length;

    expect(
      host.setupFile({ setupId: open.setupId, size, offset: 0, bytesBase64: piece(bytes, 0, MiB) }),
    ).toEqual({
      received: MiB,
    });
    // Out of order is refused.
    expect(() =>
      host.setupFile({ setupId: open.setupId, size, offset: MiB + 1, bytesBase64: piece(bytes, MiB, size) }),
    ).toThrow(expect.objectContaining({ code: 'bad_request' }));
    // Another setup can't hold a second file meanwhile.
    const other = await begin(host);
    expect(() =>
      host.setupFile({ setupId: other.setupId, size, offset: 0, bytesBase64: piece(bytes, 0, MiB) }),
    ).toThrow(expect.objectContaining({ code: 'busy' }));

    expect(
      host.setupFile({ setupId: open.setupId, size, offset: MiB, bytesBase64: piece(bytes, MiB, size) }),
    ).toEqual({
      received: size,
    });
    // A file that didn't arrive intact is refused and dropped; the step stays for another try.
    await expect(
      host.setupFileDone({ setupId: open.setupId, name: 'office.knxproj', sha256: '0'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      host.setupFileDone({ setupId: open.setupId, name: 'office.knxproj', sha256 }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // Once dropped, the other setup may take a file.
    expect(host.cancelSetup(other.setupId)).toEqual({ cancelled: true });
    host.setupFile({ setupId: open.setupId, size, offset: 0, bytesBase64: piece(bytes, 0, MiB) });
    host.setupFile({ setupId: open.setupId, size, offset: MiB, bytesBase64: piece(bytes, MiB, size) });
    const done = await host.setupFileDone({ setupId: open.setupId, name: 'office.knxproj', sha256 });
    expect(done).toMatchObject({ kind: 'done', title: 'Office KNX' });
    const answer = answers[0];
    expect(answer?.kind).toBe('file');
    if (answer?.kind !== 'file') throw new Error('expected a file answer');
    expect(answer.name).toBe('office.knxproj');
    expect(createHash('sha256').update(Buffer.from(answer.contentBase64, 'base64')).digest('hex')).toBe(
      sha256,
    );
  });

  it('refuses a file larger than the step takes, and a file for a step that takes none', async () => {
    const fileStep = setupHost({ begin: async () => ({ kind: 'step', step: FILE_STEP, state: null }) });
    await fileStep.host.start();
    const open = await begin(fileStep.host);
    expect(() =>
      fileStep.host.setupFile({
        setupId: open.setupId,
        size: 4 * 1024 * 1024,
        offset: 0,
        bytesBase64: 'AAAA',
      }),
    ).toThrow(expect.objectContaining({ code: 'bad_request' }));

    const pairing = setupHost({});
    await pairing.host.start();
    const notFile = await begin(pairing.host);
    expect(() =>
      pairing.host.setupFile({ setupId: notFile.setupId, size: 3, offset: 0, bytesBase64: 'AAAA' }),
    ).toThrow(expect.objectContaining({ code: 'bad_request' }));
  });
});
