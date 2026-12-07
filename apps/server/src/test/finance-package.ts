/**
 * What Finance's period-package integration tests share (`finance/reports/package*.int.test.ts`): a business made
 * through the owner's session, uploads, postings, CSV exports and the package's download, and dossiers written
 * straight to the database for documents the tests place themselves.
 */
import { createHash } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { financeDocuments, financeDossierDocuments, financeDossiers, principals } from '../db/schema/index';
import { financeArchive } from '../finance/archive';
import { type TestSessionClient, testIdentity } from '../managed/testing';
import { TEST_BURROW_ID } from '../seed/test-world';
import type { ManagedTest } from './managed';

export const B = { burrow: 'burrow-hq' };
export type Ok = { t: 'result'; output: Record<string, unknown> };
export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export function must<T>(v: T | null | undefined, label = 'value'): T {
  if (v === null || v === undefined) throw new Error(`missing ${label}`);
  return v;
}

export function line(
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine {
  return {
    accountCode,
    debit,
    credit,
    description: 'Package test',
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    bankLineId: null,
    ...extra,
  };
}

export interface BusinessOptions {
  baseCurrency?: string;
  fiscalYearStartMonth?: number;
  startDate?: string;
  vatPeriod?: 'month' | 'quarter' | 'year';
}

/** The helpers, for the owner's session `owner()` (made in the test file's `beforeAll`). */
export function packageKit(m: ManagedTest, owner: () => TestSessionClient) {
  async function switchTo(enabled: boolean): Promise<void> {
    expect(await owner().request('finance.setEnabled', { params: B, body: { enabled } })).toMatchObject({
      t: 'result',
      output: { enabled },
    });
  }

  async function createAdmin(name: string, options: BusinessOptions = {}): Promise<string> {
    const baseCurrency = options.baseCurrency ?? 'EUR';
    const made = (await owner().request('finance.administrationsCreate', {
      params: B,
      body: {
        name,
        legalName: `${name} B.V.`,
        legalForm: 'B.V.',
        country: 'NL',
        registrationId: '12345678',
        vatId: baseCurrency === 'EUR' ? 'NL000099998B57' : null,
        vatTaxNumber: null,
        tradeNames: [],
        addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
        formerNames: [],
        baseCurrency,
        fiscalYearStartMonth: options.fiscalYearStartMonth ?? 1,
        startDate: options.startDate ?? '2027-01-01',
        vatPeriod: options.vatPeriod ?? 'quarter',
        officialFiler: 'accountant',
        officialFilerNote: null,
      },
    })) as unknown as Ok;
    expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
    return (made.output.administration as { id: string }).id;
  }

  async function joined(name: string, role: 'member' | 'admin'): Promise<TestSessionClient> {
    const made = (await owner().request('members.invite', { name, access: 'talk', role })) as unknown as Ok;
    expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
    const c = await m.client(testIdentity());
    const answer = (await c.request('enroll.invite.accept', {
      secret: (made.output as { secret: string }).secret,
      name,
      endpoint: { label: `${name}’s device`, platform: 'web' },
    })) as unknown as Ok;
    const [p] = await m.t.services.db
      .select()
      .from(principals)
      .where(eq(principals.accountId, answer.output.accountId as string));
    expect(p?.memberAccess).not.toBeNull();
    return c;
  }

  /** Uploads a file as the owner (for `administrationId` when given); returns the document's id. */
  async function upload(name: string, bytes: Uint8Array, administrationId?: string): Promise<string> {
    const client = owner();
    const reserved = (await client.request('finance.documentsUpload', {
      params: B,
      body: { name, size: bytes.length, ...(administrationId ? { administrationId } : {}) },
    })) as unknown as Ok;
    expect(reserved, JSON.stringify(reserved)).toMatchObject({ t: 'result' });
    const uploadId = (reserved.output.upload as { id: string }).id;
    const opened = await client.open({
      kind: 'upload',
      target: { type: 'finance-document', ...B, uploadId },
      size: bytes.length,
      chunkSize: 1_048_576,
    });
    expect(opened.answer).toMatchObject({ t: 'opened' });
    client.send({
      t: 'chunk',
      stream: opened.stream,
      index: 0,
      offset: 0,
      size: bytes.length,
      sha256: sha(bytes),
    });
    await client.writeWithCredit(opened.stream, bytes);
    await client.waitFor((x) => x.t === 'chunk_ack' && x.stream === opened.stream);
    client.frame({ type: 'end', streamId: opened.stream });
    const done = await client.waitFor(
      (x) => (x.t === 'stream_done' || x.t === 'error') && x.stream === opened.stream,
    );
    expect(done, JSON.stringify(done)).toMatchObject({ t: 'stream_done' });
    return (done as unknown as { output: { document: { id: string } } }).output.document.id;
  }

  /** Makes and approves a booking; returns its entry's id. */
  async function post(
    administrationId: string,
    entryDate: string,
    lines: ProposalLine[],
    kind: 'purchase' | 'sales' | 'memorial' = 'memorial',
    description = 'Test entry',
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const made = (await owner().request('finance.proposalsCreate', {
      params: B,
      body: { administrationId, kind, entryDate, description, lines, ...extra },
    })) as unknown as Ok;
    expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
    const proposalId = (made.output.proposal as { id: string }).id;
    const approved = (await owner().request('finance.proposalsApprove', {
      params: { ...B, proposalId },
      body: { expectedVersion: 1, idempotencyKey: `approve-${proposalId}` },
    })) as unknown as Ok;
    expect(approved, JSON.stringify(approved)).toMatchObject({ t: 'result' });
    return (approved.output.entry as { id: string }).id;
  }

  async function exportCsv(
    administrationId: string,
    report: string,
    query: Record<string, string>,
    client = owner(),
  ): Promise<string> {
    const opened = await client.open({
      kind: 'export',
      op: 'finance.exportsCsv',
      input: { params: B, query: { administrationId, report, ...query } },
    });
    expect(opened.answer, `${report}: ${JSON.stringify(opened.answer)}`).toMatchObject({ t: 'opened' });
    const got = await client.readStream(opened.stream);
    expect(got.reset).toBeNull();
    return Buffer.from(got.bytes).toString('utf8');
  }

  async function downloadPackage(
    administrationId: string,
    period: string,
    query: { vatYear?: boolean } = {},
  ) {
    const client = owner();
    const opened = await client.open({
      kind: 'export',
      op: 'finance.exportsPackage',
      input: { params: B, query: { administrationId, period, ...query } },
    });
    expect(opened.answer, JSON.stringify(opened.answer)).toMatchObject({
      t: 'opened',
      meta: { kind: 'export', contentType: 'application/zip' },
    });
    const got = await client.readStream(opened.stream, 30_000);
    expect(got.reset).toBeNull();
    return {
      meta: (opened.answer as { meta: { name?: string; size?: number; contentType?: string } }).meta,
      bytes: Buffer.from(got.bytes),
    };
  }

  async function readArchiveBytes(path: string): Promise<Buffer> {
    const s = await financeArchive(m.t.services).open(path);
    if (!s) throw new Error(`archive file missing: ${path}`);
    const chunks: Uint8Array[] = [];
    for await (const c of s) chunks.push(c as Uint8Array);
    return Buffer.concat(chunks);
  }

  async function archivePathOf(documentId: string): Promise<string> {
    const [row] = await m.t.services.db
      .select({ path: financeDocuments.path })
      .from(financeDocuments)
      .where(eq(financeDocuments.id, documentId));
    return must(row, documentId).path;
  }

  async function linkDossier(opts: {
    adminId: string;
    documentId: string;
    kind: string;
    status: string;
    issueDate: string | null;
    invoiceNumber?: string | null;
    counterpartyId?: string | null;
    setAsideAt?: Date | null;
    duplicateOf?: string | null;
    createdAt?: Date;
  }): Promise<string> {
    const id = newId('financeDossier');
    const now = opts.createdAt ?? new Date('2027-02-01T10:00:00Z');
    await m.t.services.db.insert(financeDossiers).values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      kind: opts.kind,
      status: opts.status,
      fields: {
        ...emptyInvoiceFields(),
        issueDate: opts.issueDate,
        invoiceNumber: opts.invoiceNumber ?? null,
      },
      counterpartyId: opts.counterpartyId ?? null,
      invoiceNumberNorm: opts.invoiceNumber ? opts.invoiceNumber.toLowerCase() : null,
      setAsideAt: opts.setAsideAt ?? null,
      duplicateOf: opts.duplicateOf ?? null,
      createdAt: now,
      updatedAt: now,
    });
    await m.t.services.db.insert(financeDossierDocuments).values({
      burrowId: TEST_BURROW_ID,
      dossierId: id,
      documentId: opts.documentId,
      role: 'original',
      createdAt: now,
    });
    return id;
  }

  return {
    switchTo,
    createAdmin,
    joined,
    upload,
    post,
    exportCsv,
    downloadPackage,
    readArchiveBytes,
    archivePathOf,
    linkDossier,
  };
}
