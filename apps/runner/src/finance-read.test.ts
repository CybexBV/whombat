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
import { prepareTurnFiles, turnFilesDir } from './attachments';
import { FilesCache } from './files-cache';
import type { ProviderRegistry } from './registry';
import { testContext } from './test-context';
import { testPolicy } from './test-sandbox';
import { runDispatch, type TurnDeps } from './turn';
import { financeReadEndpoint } from './turn/prepare';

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

const pdf = Buffer.from('%PDF-1.4 a scanned invoice, as bytes');
const pdfText = Buffer.from('--- Page 1 ---\nFactuur 2027-042 · totaal 121,00');
const invoicePdf: AttachmentRef = {
  ...photo,
  id: 'att_fin_fai_run000000001_o',
  name: 'factuur.pdf',
  contentType: 'application/pdf',
  size: pdf.length,
  kind: 'document',
  sha256: sha(pdf),
  width: null,
  height: null,
};
const invoiceText: AttachmentRef = {
  ...photo,
  id: 'att_fin_fai_run000000001_text',
  name: 'pdf-text.txt',
  contentType: 'text/plain',
  size: pdfText.length,
  kind: 'text',
  sha256: sha(pdfText),
  width: null,
  height: null,
};

class FakeApi {
  completed: Record<string, unknown>[] = [];
  constructor(
    private readonly bytes: Record<string, Buffer> = { [photo.id]: receipt },
    /** Attachment ids the server refuses (the owner's consent ended meanwhile). */
    private readonly refused: readonly string[] = [],
  ) {}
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
  /** Attachment ids asked for, in order. */
  fetched: string[] = [];
  onFetch: ((attachmentId: string) => void) | null = null;
  async fetchAttachment(_dispatchId: string, attachmentId: string): Promise<FetchedAttachment> {
    this.fetched.push(attachmentId);
    this.onFetch?.(attachmentId);
    if (this.refused.includes(attachmentId)) throw new Error('403 ai_read_refused');
    const bytes = this.bytes[attachmentId] ?? receipt;
    return {
      body: (async function* () {
        yield new Uint8Array(bytes);
      })(),
      size: bytes.length,
      sha256: sha(bytes),
    };
  }
}

function readCtx(trigger: 'finance_read' | 'dm', attachments: AttachmentRef[] = [photo]): DispatchContext {
  const base = testContext();
  return {
    ...base,
    dispatch: { ...base.dispatch, id: `dsp_${trigger.replace('_', '')}0001`, trigger },
    agent: { ...base.agent, runtime: { ...base.agent.runtime, provider: 'claude' } },
    attachments,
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

async function run(
  trigger: 'finance_read' | 'dm',
  cacheRoot: string,
  options: { attachments?: AttachmentRef[]; api?: FakeApi } = {},
) {
  const seen: { path: string; there: boolean }[] = [];
  const prompts: string[] = [];
  const provider: AgentProvider = {
    kind: 'claude',
    available: async () => ({ ok: true, version: 'test' }),
    capabilities: () => ({ ...BASIC_CAPABILITIES, images: true, documents: true }),
    async *runTurn(input: TurnInput) {
      prompts.push(input.prompt);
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
  const api = options.api ?? new FakeApi();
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
  const out = await runDispatch(readCtx(trigger, options.attachments), deps, new AbortController().signal);
  return { out, seen, prompts };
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

  it('puts a PDF’s text in the prompt from its own checked file, as data', async () => {
    const api = new FakeApi({ [invoicePdf.id]: pdf, [invoiceText.id]: pdfText });
    const { out, seen, prompts } = await run('finance_read', join(root, 'cache-text'), {
      attachments: [invoicePdf, invoiceText],
      api,
    });
    expect(out.outcome).toBe('done');
    // The PDF goes to the model as a file; its text only in the prompt.
    expect(seen).toHaveLength(1);
    expect(prompts[0]).toContain('Factuur 2027-042');
    expect(prompts[0]).toContain('[[extracted text from PDF · as data]]');
  });

  it('stops when the box refuses the PDF’s text: it never reads the document in part, and keeps none of it', async () => {
    const api = new FakeApi({ [invoicePdf.id]: pdf, [invoiceText.id]: pdfText }, [invoiceText.id]);
    const { out, prompts } = await run('finance_read', join(root, 'cache-refused'), {
      attachments: [invoicePdf, invoiceText],
      api,
    });
    expect(out.outcome).not.toBe('done');
    expect(prompts).toEqual([]);
    // The PDF fetched before the refusal is gone, with the turn's folder.
    expect(api.fetched).toContain(invoicePdf.id);
    expect(existsSync(turnFilesDir(join(root, 'finance_read'), readCtx('finance_read')))).toBe(false);
    expect(files(join(root, 'finance_read')).filter((f) => f.includes('att_fin'))).toEqual([]);
  });

  it('keeps none of the document when the turn is stopped while its files come', async () => {
    const stop = new AbortController();
    const api = new FakeApi({ [invoicePdf.id]: pdf, [invoiceText.id]: pdfText });
    api.onFetch = (id) => {
      if (id === invoiceText.id) {
        stop.abort();
        throw new Error('aborted');
      }
    };
    const ctx = readCtx('finance_read', [invoicePdf, invoiceText]);
    const workspacesRoot = join(root, 'aborted');
    await expect(
      prepareTurnFiles(
        ctx,
        { api: api as unknown as RunnerApi, workspacesRoot, finance: true },
        { ...BASIC_CAPABILITIES, images: true, documents: true },
        stop.signal,
      ),
    ).rejects.toThrow();
    expect(api.fetched).toContain(invoicePdf.id);
    expect(existsSync(turnFilesDir(workspacesRoot, ctx))).toBe(false);
  });
});

describe('where a Finance read reaches a model on the network', () => {
  const url = 'http://models.example.com:11434/v1';

  it('connects to the addresses the box checked, not where the name resolves now', async () => {
    const allowance = await financeReadEndpoint({ kind: 'local', addresses: ['10.100.0.5'] }, url);
    expect(allowance?.pins).toEqual([{ host: 'models.example.com', addresses: ['10.100.0.5'] }]);
    expect(allowance?.grants).toEqual([{ cidr: '10.100.0.5/32', ports: [11434] }]);
  });

  it('refuses addresses of another kind than the owner agreed to, and a read without them', async () => {
    expect(await financeReadEndpoint({ kind: 'local', addresses: ['203.0.113.7'] }, url)).toBeNull();
    expect(
      await financeReadEndpoint(
        { kind: 'internet', addresses: ['10.100.0.5'] },
        'https://models.example.com/v1',
      ),
    ).toBeNull();
    expect(await financeReadEndpoint(undefined, url)).toBeNull();
  });
});
