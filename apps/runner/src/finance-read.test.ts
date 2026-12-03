/**
 * A Finance document read in the runner: its one document reaches the model in the turn's own folder, removed when the
 * turn ends, and never through the shared files cache, which would keep a copy of it after the turn.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentProvider,
  BASIC_CAPABILITIES,
  type TurnInput,
  type WhombatMcp,
} from '@whombat/agent-runtime';
import type { AttachmentRef, DispatchContext } from '@whombat/core';
import { afterAll, describe, expect, it } from 'vitest';
import type { FetchedAttachment, RunnerApi } from './api';
import { FilesCache } from './files-cache';
import type { ProviderRegistry } from './registry';
import { testContext } from './test-context';
import { testPolicy } from './test-sandbox';
import { runDispatch, type TurnDeps } from './turn';

const root = mkdtempSync(join(tmpdir(), 'whombat-finance-read-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const receipt = Buffer.from('a receipt photo, as bytes');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const photo: AttachmentRef = {
  id: 'att_fin_fai_run000000001_o',
  name: 'bon-shell.jpg',
  contentType: 'image/jpeg',
  size: receipt.length,
  kind: 'image',
  sha256: sha(receipt),
  messageId: 'msg_synth0000001',
  conversationId: 'cnv_dm-dusty',
  width: 10,
  height: 10,
};

class FakeApi {
  completed: Record<string, unknown>[] = [];
  async claim() {
    return null;
  }
  async progress() {
    return { cancel: false, reason: null };
  }
  async complete(_id: string, body: Record<string, unknown>) {
    this.completed.push(body);
  }
  async heartbeat() {
    return { cancel: [] };
  }
  async gitCredentials(): Promise<never> {
    throw new Error('no git');
  }
  async fetchAttachment(): Promise<FetchedAttachment> {
    return {
      body: (async function* () {
        yield new Uint8Array(receipt);
      })(),
      size: receipt.length,
      sha256: sha(receipt),
    };
  }
}

function readCtx(trigger: 'finance_read' | 'dm'): DispatchContext {
  const base = testContext();
  return {
    ...base,
    dispatch: { ...base.dispatch, id: `dsp_${trigger.replace('_', '')}0001`, trigger },
    agent: { ...base.agent, runtime: { ...base.agent.runtime, provider: 'claude' } },
    attachments: [photo],
    ...(trigger === 'finance_read'
      ? {
          financeTurn: true,
          financeRead: {
            runId: 'fai_run000000001',
            dossierId: 'fds_dos000000001',
            documentId: 'fdc_doc000000001',
            isReceipt: true,
            fileName: 'bon-shell.jpg',
            mediaType: 'image/jpeg',
            pageCount: null,
            baseCurrency: 'EUR',
          },
        }
      : {}),
  } as DispatchContext;
}

async function run(trigger: 'finance_read' | 'dm', cacheRoot: string) {
  const seen: { path: string; there: boolean }[] = [];
  const provider: AgentProvider = {
    kind: 'claude',
    available: async () => ({ ok: true, version: 'test' }),
    capabilities: () => ({ ...BASIC_CAPABILITIES, images: true }),
    async *runTurn(input: TurnInput) {
      for (const a of input.attachments ?? []) seen.push({ path: a.path, there: existsSync(a.path) });
      yield { type: 'final', text: 'Read.' };
    },
  };
  const registry: ProviderRegistry = {
    claims: () => ['claude'],
    for: () => provider,
    report: () => [],
    hermesScripted: () => true,
    models: () => null,
  } as unknown as ProviderRegistry;
  const mcp: WhombatMcp = {
    call: async () => ({ ok: true, isError: false, body: {} }),
    close: async () => {},
  };
  const api = new FakeApi();
  const deps: TurnDeps = {
    api: api as unknown as RunnerApi,
    registry,
    serverUrl: 'http://whombat.test',
    workspacesRoot: join(root, trigger),
    managed: testPolicy(),
    log: () => {},
    progressMs: 5,
    connectMcp: async () => mcp,
    // The runner's shared cache, as it runs every other turn with.
    filesCache: new FilesCache({ root: cacheRoot }),
  };
  const out = await runDispatch(readCtx(trigger), deps, new AbortController().signal);
  return { out, seen };
}

const files = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
};

describe('a Finance document read in the runner', () => {
  it('gets its document for the turn only: no copy in the shared cache, and none left after the turn', async () => {
    const cacheRoot = join(root, 'cache-read');
    const { out, seen } = await run('finance_read', cacheRoot);
    expect(out.outcome).toBe('done');
    expect(seen).toEqual([{ path: expect.any(String), there: true }]);
    expect(existsSync(seen[0]?.path ?? '')).toBe(false);
    expect(files(cacheRoot)).toEqual([]);
    expect(files(join(root, 'finance_read')).filter((f) => f.includes('att_fin'))).toEqual([]);
  });

  it('while another turn’s files go through the cache as before', async () => {
    const cacheRoot = join(root, 'cache-dm');
    const { out, seen } = await run('dm', cacheRoot);
    expect(out.outcome).toBe('done');
    expect(seen).toHaveLength(1);
    expect(files(cacheRoot).length).toBeGreaterThan(0);
  });
});
