/**
 * Integration tests for Finance's period package for the accountant (`finance.exportsPackage`, session minor 46):
 * - Full quarterly (`2027-Q1`) and yearly (`2027`) streamed ZIP packages over a real encrypted owner session;
 * - Exact parity with `finance.exportsCsv`, inclusion of item 8's *For your accountant* list and all open/explained
 *   differences (rolling up sub-period explanations on a yearly package);
 * - Folder placement (`purchases`, `sales`, `receipts`, `other`, `imports`), exclusion of duplicates / put-aside /
 *   other-quarter / other-business documents, and `originals/evidence.csv` + `manifest.json` integrity;
 * - Lossless photo EXIF/metadata stripping (JPEG, PNG, WebP) in the packaged copy while archive originals on disk
 *   stay byte-for-byte intact;
 * - Owner-only access (members & admins refused `unknown_op`), request-vs-stream refusal (`use_export_stream`),
 *   Finance off refusal, and mid-stream switch-off cutoff (`STREAM_RESET.forbidden`);
 * - Non-EUR (`USD`) omission of VAT/comparison reports, missing-original graceful omission, extensible `extraSections`
 *   hook for item 14 (`vat_filing`), and realistic scale streaming (160 documents / ~40 MiB + 600 journal lines)
 *   proving bounded heap memory without buffering the archive.
 *
 * Needs Postgres: reads real journal entries, dossiers, bank statements, differences and imports inside a snapshot,
 * runs commands through the commit pipeline, streams from the on-disk archive, and verifies real session controls.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { FinancePackageManifest, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { eq } from 'drizzle-orm';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeLines,
  principals,
} from '../../db/schema/index';
import { STREAM_RESET } from '../../managed/ports';
import { TEST_WAYS, type TestSessionClient, testIdentity } from '../../managed/testing';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { makeJpeg } from '../../test/feedback';
import { useManagedRuntime } from '../../test/managed';
import { financeArchive } from '../archive';
import { type PeriodPackageSection, streamPeriodPackage } from './package';
import { utf8Source } from './zip-stream';

const m = useManagedRuntime({ seed: true });
const B = { burrow: 'burrow-hq' };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
function must<T>(v: T | null | undefined, label = 'value'): T {
  if (v === null || v === undefined) throw new Error(`missing ${label}`);
  return v;
}
type Ok = { t: 'result'; output: Record<string, unknown> };

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

let owner: TestSessionClient;
let adminId = '';
let otherAdminId = '';

async function switchTo(enabled: boolean): Promise<void> {
  expect(await owner.request('finance.setEnabled', { params: B, body: { enabled } })).toMatchObject({
    t: 'result',
    output: { enabled },
  });
}

async function createAdmin(name: string, baseCurrency = 'EUR'): Promise<string> {
  const made = (await owner.request('finance.administrationsCreate', {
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
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    },
  })) as unknown as Ok;
  expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
  return (made.output.administration as { id: string }).id;
}

async function joined(name: string, role: 'member' | 'admin'): Promise<TestSessionClient> {
  const made = (await owner.request('members.invite', { name, access: 'talk', role })) as unknown as Ok;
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

async function upload(name: string, bytes: Uint8Array): Promise<string> {
  const reserved = (await owner.request('finance.documentsUpload', {
    params: B,
    body: { name, size: bytes.length },
  })) as unknown as Ok;
  expect(reserved, JSON.stringify(reserved)).toMatchObject({ t: 'result' });
  const uploadId = (reserved.output.upload as { id: string }).id;
  const opened = await owner.open({
    kind: 'upload',
    target: { type: 'finance-document', ...B, uploadId },
    size: bytes.length,
    chunkSize: 1_048_576,
  });
  expect(opened.answer).toMatchObject({ t: 'opened' });
  owner.send({
    t: 'chunk',
    stream: opened.stream,
    index: 0,
    offset: 0,
    size: bytes.length,
    sha256: sha(bytes),
  });
  await owner.writeWithCredit(opened.stream, bytes);
  await owner.waitFor((x) => x.t === 'chunk_ack' && x.stream === opened.stream);
  owner.frame({ type: 'end', streamId: opened.stream });
  const done = await owner.waitFor(
    (x) => (x.t === 'stream_done' || x.t === 'error') && x.stream === opened.stream,
  );
  expect(done, JSON.stringify(done)).toMatchObject({ t: 'stream_done' });
  return (done as unknown as { output: { document: { id: string } } }).output.document.id;
}

function line(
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

async function post(
  targetAdminId: string,
  entryDate: string,
  lines: ProposalLine[],
  kind: 'purchase' | 'sales' | 'memorial' = 'memorial',
  description = 'Test entry',
  extra: Record<string, unknown> = {},
): Promise<string> {
  const made = (await owner.request('finance.proposalsCreate', {
    params: B,
    body: { administrationId: targetAdminId, kind, entryDate, description, lines, ...extra },
  })) as unknown as Ok;
  expect(made, JSON.stringify(made)).toMatchObject({ t: 'result' });
  const proposalId = (made.output.proposal as { id: string }).id;
  const approved = (await owner.request('finance.proposalsApprove', {
    params: { ...B, proposalId },
    body: { expectedVersion: 1, idempotencyKey: `approve-${proposalId}` },
  })) as unknown as Ok;
  expect(approved, JSON.stringify(approved)).toMatchObject({ t: 'result' });
  return (approved.output.entry as { id: string }).id;
}

async function exportCsv(
  targetAdminId: string,
  report: string,
  query: Record<string, string>,
): Promise<string> {
  const opened = await owner.open({
    kind: 'export',
    op: 'finance.exportsCsv',
    input: { params: B, query: { administrationId: targetAdminId, report, ...query } },
  });
  expect(opened.answer, `${report}: ${JSON.stringify(opened.answer)}`).toMatchObject({ t: 'opened' });
  const got = await owner.readStream(opened.stream);
  expect(got.reset).toBeNull();
  return Buffer.from(got.bytes).toString('utf8');
}

async function downloadPackage(targetAdminId: string, period: string) {
  const opened = await owner.open({
    kind: 'export',
    op: 'finance.exportsPackage',
    input: { params: B, query: { administrationId: targetAdminId, period } },
  });
  expect(opened.answer, JSON.stringify(opened.answer)).toMatchObject({
    t: 'opened',
    meta: { kind: 'export', contentType: 'application/zip' },
  });
  const got = await owner.readStream(opened.stream);
  expect(got.reset).toBeNull();
  return {
    meta: (opened.answer as { meta: { name?: string; size?: number; contentType?: string } }).meta,
    bytes: Buffer.from(got.bytes),
  };
}

function readZip(zip: Buffer): Map<string, { bytes: Buffer; method: number; crc32: number }> {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const totalEntries = zip.readUInt16LE(eocd + 10);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  const out = new Map<string, { bytes: Buffer; method: number; crc32: number }>();
  let at = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    expect(zip.readUInt32LE(at)).toBe(CENTRAL_SIG);
    const method = zip.readUInt16LE(at + 10);
    const entryCrc = zip.readUInt32LE(at + 16);
    const compSize = zip.readUInt32LE(at + 20);
    const uncompSize = zip.readUInt32LE(at + 24);
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    const localOff = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + commentLen;

    expect(zip.readUInt32LE(localOff)).toBe(LOCAL_SIG);
    const localNameLen = zip.readUInt16LE(localOff + 26);
    const localExtraLen = zip.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    const compressed = zip.subarray(dataStart, dataStart + compSize);
    const bytes = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed);
    expect(bytes.length).toBe(uncompSize);
    expect(crc32(bytes) >>> 0).toBe(entryCrc);
    out.set(name, { bytes, method, crc32: entryCrc });
  }
  return out;
}

/** Reads the Central Directory and extracts one named entry from a large ZIP file without loading the whole file. */
async function inspectZipOnDisk(
  filePath: string,
  extractNames: readonly string[],
): Promise<{ entryNames: string[]; extracted: Map<string, Buffer> }> {
  const fh = await open(filePath, 'r');
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65_557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocdInTail = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        eocdInTail = i;
        break;
      }
    }
    if (eocdInTail < 0) throw new Error('EOCD not found on disk');
    const totalEntries = tail.readUInt16LE(eocdInTail + 10);
    const cdSize = tail.readUInt32LE(eocdInTail + 12);
    const cdOffset = tail.readUInt32LE(eocdInTail + 16);

    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const wanted = new Set(extractNames);
    const entryNames: string[] = [];
    const extracted = new Map<string, Buffer>();

    let at = 0;
    for (let i = 0; i < totalEntries; i++) {
      expect(cd.readUInt32LE(at)).toBe(CENTRAL_SIG);
      const method = cd.readUInt16LE(at + 10);
      const compSize = cd.readUInt32LE(at + 20);
      const uncompSize = cd.readUInt32LE(at + 24);
      const nameLen = cd.readUInt16LE(at + 28);
      const extraLen = cd.readUInt16LE(at + 30);
      const commentLen = cd.readUInt16LE(at + 32);
      const localOff = cd.readUInt32LE(at + 42);
      const name = cd.toString('utf8', at + 46, at + 46 + nameLen);
      at += 46 + nameLen + extraLen + commentLen;
      entryNames.push(name);

      if (wanted.has(name)) {
        const lh = Buffer.alloc(30);
        await fh.read(lh, 0, 30, localOff);
        expect(lh.readUInt32LE(0)).toBe(LOCAL_SIG);
        const lName = lh.readUInt16LE(26);
        const lExtra = lh.readUInt16LE(28);
        const dataBuf = Buffer.alloc(compSize);
        await fh.read(dataBuf, 0, compSize, localOff + 30 + lName + lExtra);
        const plain = method === 0 ? dataBuf : inflateRawSync(dataBuf);
        expect(plain.length).toBe(uncompSize);
        extracted.set(name, plain);
      }
    }
    return { entryNames, extracted };
  } finally {
    await fh.close();
  }
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makePngWithExif(exifMarker: string, comment: string): Buffer {
  const png = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 100;
    png.data[i + 1] = 150;
    png.data[i + 2] = 200;
    png.data[i + 3] = 255;
  }
  const base = PNG.sync.write(png);
  const iendStart = base.length - 12;
  const exif = pngChunk('eXIf', Buffer.from(`MM\0*\0\0\0\x08${exifMarker}`, 'latin1'));
  const text = pngChunk('tEXt', Buffer.from(`Comment\0${comment}`, 'latin1'));
  return Buffer.concat([base.subarray(0, iendStart), exif, text, base.subarray(iendStart)]);
}

function riffChunk(fourcc: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 4, 'ascii');
  head.writeUInt32LE(payload.length, 4);
  const pad = payload.length & 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([head, payload, pad]);
}

function makeWebpWithExif(exifMarker: string, xmpMarker: string): Buffer {
  const vp8xPayload = Buffer.alloc(10);
  vp8xPayload[0] = 0x08 | 0x04;
  vp8xPayload[4] = 3;
  vp8xPayload[7] = 3;
  const vp8Payload = Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x04, 0x00, 0x04, 0x00]);
  const body = Buffer.concat([
    riffChunk('VP8X', vp8xPayload),
    riffChunk('VP8 ', vp8Payload),
    riffChunk('EXIF', Buffer.from(`Exif\0\0${exifMarker}`, 'latin1')),
    riffChunk('XMP ', Buffer.from(`<xmp>${xmpMarker}</xmp>`, 'utf8')),
  ]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 4, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WEBP', 8, 4, 'ascii');
  return Buffer.concat([riff, body]);
}

async function readArchiveBytes(path: string): Promise<Buffer> {
  const s = await financeArchive(m.t.services).open(path);
  if (!s) throw new Error(`archive file missing: ${path}`);
  const chunks: Uint8Array[] = [];
  for await (const c of s) chunks.push(c as Uint8Array);
  return Buffer.concat(chunks);
}

async function linkDossier(opts: {
  adminId: string;
  documentId: string;
  kind: string;
  status: string;
  issueDate: string;
  invoiceNumber?: string | null;
  counterpartyId?: string | null;
  setAsideAt?: Date | null;
  duplicateOf?: string | null;
}): Promise<string> {
  const id = newId('financeDossier');
  const now = new Date('2027-02-01T10:00:00Z');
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

// Seeded fixture handles shared across Q1/year tests.
const fx: Record<string, { docId: string; bytes: Buffer; archivePath: string }> = {};
let purchaseEntryId = '';
let salesEntryId = '';
let receiptEntryId = '';

beforeAll(async () => {
  m.runtime.trust.ways = () => TEST_WAYS;
  owner = await m.client(await m.enroll(IDS.mara));
  await switchTo(true);
  adminId = await createAdmin('Holding');
  otherAdminId = await createAdmin('Other Co');

  const storeFixture = async (key: string, name: string, bytes: Buffer) => {
    const docId = await upload(name, bytes);
    const [row] = await m.t.services.db.select().from(financeDocuments).where(eq(financeDocuments.id, docId));
    if (!row) throw new Error(`missing document ${docId}`);
    fx[key] = { docId, bytes, archivePath: row.path };
    return docId;
  };

  // Q1 originals across every folder:
  const purchaseDoc = await storeFixture(
    'purchase',
    'inkoop-2027-01.pdf',
    Buffer.from('%PDF-1.4\n% Purchase invoice 2027-01\n%%EOF\n'),
  );
  const salesDoc = await storeFixture(
    'sales',
    'verkoop-2027-01.pdf',
    Buffer.from('%PDF-1.4\n% Sales invoice 2027-01\n%%EOF\n'),
  );
  const receiptJpg = await storeFixture(
    'receiptJpg',
    'koffie-bon.jpg',
    makeJpeg(8, 6, 'GPS-52.0907-5.1214-PHONE-CAM'),
  );
  const receiptWebp = await storeFixture(
    'receiptWebp',
    'lunch-bon.webp',
    makeWebpWithExif('GPS-WEBP-EXIF-SECRET', 'SECRET-XMP-OWNER'),
  );
  const otherPng = await storeFixture(
    'otherPng',
    'contract-scan.png',
    makePngWithExif('PNG-EXIF-SECRET-LOC', 'PNG-TEXT-CAMERA-ID'),
  );
  const statementDoc = await storeFixture(
    'statement',
    'bank-2027-q1.xml',
    Buffer.from('<Document><BkToCstmrStmt>Q1</BkToCstmrStmt></Document>\n'),
  );

  // Documents that MUST NOT appear in Q1: duplicate, set-aside, Q2, and another business.
  const dupDoc = await storeFixture('dup', 'duplicate.pdf', Buffer.from('%PDF-1.4\n% Dup\n%%EOF\n'));
  const setAsideDoc = await storeFixture(
    'setAside',
    'newsletter.pdf',
    Buffer.from('%PDF-1.4\n% Newsletter\n%%EOF\n'),
  );
  const q2Doc = await storeFixture('q2', 'q2-invoice.pdf', Buffer.from('%PDF-1.4\n% Q2 purchase\n%%EOF\n'));
  const otherAdminDoc = await storeFixture(
    'otherAdmin',
    'other-business.pdf',
    Buffer.from('%PDF-1.4\n% Other business\n%%EOF\n'),
  );

  const supplierId = newId('financeCounterparty');
  const customerId = newId('financeCounterparty');
  const cpTs = new Date('2027-01-05T09:00:00Z');
  await m.t.services.db.insert(financeCounterparties).values([
    {
      id: supplierId,
      burrowId: TEST_BURROW_ID,
      name: 'Voorbeeld Leverancier B.V.',
      nameNorm: 'voorbeeld leverancier',
      country: 'NL',
      createdAt: cpTs,
      updatedAt: cpTs,
    },
    {
      id: customerId,
      burrowId: TEST_BURROW_ID,
      name: 'Voorbeeld Klant B.V.',
      nameNorm: 'voorbeeld klant',
      country: 'NL',
      createdAt: cpTs,
      updatedAt: cpTs,
    },
  ]);

  const purchaseDossier = await linkDossier({
    adminId,
    documentId: purchaseDoc,
    kind: 'purchase_invoice',
    status: 'ready',
    issueDate: '2027-01-10',
    invoiceNumber: 'INK-2027-001',
    counterpartyId: supplierId,
  });
  const salesDossier = await linkDossier({
    adminId,
    documentId: salesDoc,
    kind: 'sales_invoice',
    status: 'ready',
    issueDate: '2027-01-20',
    invoiceNumber: 'VK-2027-001',
    counterpartyId: customerId,
  });
  await linkDossier({
    adminId,
    documentId: receiptJpg,
    kind: 'receipt',
    status: 'booked',
    issueDate: '2027-02-05',
  });
  await linkDossier({
    adminId,
    documentId: receiptWebp,
    kind: 'receipt',
    status: 'ready',
    issueDate: '2027-02-12',
  });
  await linkDossier({
    adminId,
    documentId: otherPng,
    kind: 'other',
    status: 'not_invoice',
    issueDate: '2027-02-18',
  });
  await linkDossier({
    adminId,
    documentId: dupDoc,
    kind: 'purchase_invoice',
    status: 'duplicate',
    issueDate: '2027-01-11',
    duplicateOf: purchaseDossier,
  });
  await linkDossier({
    adminId,
    documentId: setAsideDoc,
    kind: 'other',
    status: 'not_invoice',
    issueDate: '2027-01-12',
    setAsideAt: new Date('2027-01-12T10:00:00Z'),
  });
  await linkDossier({
    adminId,
    documentId: q2Doc,
    kind: 'purchase_invoice',
    status: 'booked',
    issueDate: '2027-04-15',
    invoiceNumber: 'INK-2027-Q2',
  });
  await linkDossier({
    adminId: otherAdminId,
    documentId: otherAdminDoc,
    kind: 'purchase_invoice',
    status: 'booked',
    issueDate: '2027-01-15',
    invoiceNumber: 'OTH-2027-001',
  });

  // Post Q1 purchase, sales, and receipt entries linked to documents and dossiers.
  purchaseEntryId = await post(
    adminId,
    '2027-01-10',
    [
      line('4220', 20_000, 0, { vatCode: 'nl_high', vatBase: 20_000, documentId: purchaseDoc }),
      line('1520', 4_200, 0, { vatCode: 'nl_high', vatBase: 20_000, documentId: purchaseDoc }),
      line('1600', 0, 24_200, {
        itemRef: itemRefFor(supplierId, 'INK-2027-001', { dossierId: purchaseDossier }),
        counterpartyId: supplierId,
        documentId: purchaseDoc,
      }),
    ],
    'purchase',
    'Purchase supplies',
    { dossierId: purchaseDossier, counterpartyId: supplierId, invoiceNumber: 'INK-2027-001' },
  );
  salesEntryId = await post(
    adminId,
    '2027-01-20',
    [
      line('1300', 121_000, 0, {
        itemRef: itemRefFor(customerId, 'VK-2027-001', { dossierId: salesDossier }),
        counterpartyId: customerId,
        documentId: salesDoc,
      }),
      line('8000', 0, 100_000, { vatCode: 'nl_high', vatBase: 100_000, documentId: salesDoc }),
      line('1500', 0, 21_000, { vatCode: 'nl_high', vatBase: 100_000, documentId: salesDoc }),
    ],
    'sales',
    'Client invoice',
    { dossierId: salesDossier, counterpartyId: customerId, invoiceNumber: 'VK-2027-001' },
  );
  receiptEntryId = await post(
    adminId,
    '2027-02-05',
    [
      line('4600', 1_000, 0, { vatCode: 'nl_low', vatBase: 1_000, documentId: receiptJpg }),
      line('1520', 90, 0, { vatCode: 'nl_low', vatBase: 1_000, documentId: receiptJpg }),
      line('1600', 0, 1_090, { documentId: receiptJpg }),
    ],
    'purchase',
    'Coffee receipt',
  );

  // Seed bank account + Q1 statement + bank line answered as `for_accountant` (item 8's list).
  const bankLedger = await m.t.services.db.query.financeAccounts.findFirst({
    where: (a, { and: andOp, eq: eqOp }) => andOp(eqOp(a.adminId, adminId), eqOp(a.code, '1100')),
  });
  if (!bankLedger) throw new Error('missing 1100 bank ledger account');
  const bankId = newId('financeBankAccount');
  const stmtId = newId('financeStatement');
  const bankLineId = newId('financeBankLine');
  const ts = new Date('2027-02-20T09:00:00Z');
  await m.t.services.db.insert(financeBankAccounts).values({
    id: bankId,
    burrowId: TEST_BURROW_ID,
    adminId,
    iban: 'NL02ABNA0123456789',
    name: 'Operating account',
    currency: 'EUR',
    accountId: bankLedger.id,
    createdAt: ts,
    updatedAt: ts,
  });
  await m.t.services.db.insert(financeBankStatements).values({
    id: stmtId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId: bankId,
    documentId: statementDoc,
    statementRef: 'STMT-2027-Q1',
    fromDate: '2027-01-01',
    toDate: '2027-03-31',
    openingBalance: 100_000,
    closingBalance: 92_000,
    currency: 'EUR',
    createdAt: ts,
  });
  await m.t.services.db.insert(financeBankLines).values({
    id: bankLineId,
    burrowId: TEST_BURROW_ID,
    statementId: stmtId,
    bankAccountId: bankId,
    adminId,
    bookingDate: '2027-02-20',
    amount: -8_000,
    currency: 'EUR',
    counterpartyName: 'Voorbeeld Notaris',
    description: 'Mystery notary fee',
    lineHash: 'hash-pkg-q1-suspense',
    status: 'new',
    createdAt: ts,
    updatedAt: ts,
  });
  const ans = (await owner.request('finance.bankAnswer', {
    params: { ...B, bankLineId },
    body: { answer: 'for_accountant', expectedDraft: null },
  })) as unknown as Ok;
  expect(ans, JSON.stringify(ans)).toMatchObject({ t: 'result' });
  const ansProp = ans.output.proposal as { id: string; version: number };
  expect(
    await owner.request('finance.proposalsApprove', {
      params: { ...B, proposalId: ansProp.id },
      body: { expectedVersion: ansProp.version, idempotencyKey: `approve-${ansProp.id}` },
    }),
  ).toMatchObject({ t: 'result' });

  // Enter accountant VAT return creating two differences (1a and 5b), then explain 1a.
  expect(
    await owner.request('finance.referenceSetVat', {
      params: B,
      body: {
        administrationId: adminId,
        period: '2027-Q1',
        rubrics: [
          { rubric: '1a', base: 99_000, vat: 20_800 },
          { rubric: '5b', base: null, vat: 4_000 },
        ],
      },
    }),
  ).toMatchObject({ t: 'result' });

  const cmp = (await owner.request('finance.reportsComparison', {
    params: B,
    query: { administrationId: adminId, period: '2027-Q1' },
  })) as unknown as Ok;
  expect(cmp, JSON.stringify(cmp)).toMatchObject({ t: 'result' });
  const rows = cmp.output.rows as {
    scope: string;
    key: string;
    ours: number;
    theirs: number | null;
    differenceId: string | null;
  }[];
  const diff1a = must(
    rows.find((r) => r.scope === 'vat_rubric' && r.key === '1a'),
    'diff 1a',
  );
  const diff1aId = must(diff1a.differenceId, 'diff 1a id');
  const diff1aTheirs = must(diff1a.theirs, 'diff 1a theirs');
  expect(
    await owner.request('finance.differencesExplain', {
      params: { ...B, differenceId: diff1aId },
      body: {
        ours: diff1a.ours,
        theirs: diff1aTheirs,
        explanation: 'Credit note booked in April by accountant',
      },
    }),
  ).toMatchObject({ t: 'result' });
});

describe('Finance period package for the accountant', () => {
  it('streams a complete Q1 ZIP with CSV reports, accountant items, differences, stripped photos and intact archive originals', async () => {
    await switchTo(true);
    const { meta, bytes } = await downloadPackage(adminId, '2027-Q1');
    expect(meta.name).toBe('finance-package-holding-2027-Q1.zip');
    // Streamed on the fly: total size is intentionally unknown up front.
    expect(meta.size).toBeUndefined();

    const entries = readZip(bytes);
    const rawManifest = must(entries.get('manifest.json'), 'manifest.json');
    const manifest = FinancePackageManifest.parse(JSON.parse(rawManifest.bytes.toString('utf8')));

    expect(manifest.period).toBe('2027-Q1');
    expect(manifest.periodKind).toBe('quarter');
    expect(manifest.range).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(manifest.administration.id).toBe(adminId);
    expect(manifest.sections.reports).toEqual({ included: true, fileCount: 6 });
    expect(manifest.sections.accountant).toEqual({ included: true, fileCount: 2 });
    expect(manifest.sections.originals).toEqual({ included: true, fileCount: 7 }); // 6 originals + evidence.csv
    expect(manifest.sections.vat_filing?.included).toBe(false);
    expect(manifest.sections.vat_filing?.fileCount).toBe(0);
    expect(manifest.omitted).toEqual([]);

    // 1. Every CSV report matches `finance.exportsCsv` byte-for-byte.
    const reportChecks: [string, string, Record<string, string>][] = [
      ['reports/profit-loss.csv', 'profit_loss', { from: '2027-01-01', to: '2027-03-31' }],
      ['reports/trial-balance.csv', 'trial_balance', { from: '2027-01-01', to: '2027-03-31' }],
      ['reports/journal.csv', 'journal', { from: '2027-01-01', to: '2027-03-31' }],
      ['reports/open-items.csv', 'open_items', { to: '2027-03-31' }],
      ['reports/vat.csv', 'vat', { period: '2027-Q1' }],
      ['reports/comparison.csv', 'comparison', { period: '2027-Q1' }],
      ['accountant/for-your-accountant.csv', 'accountant', { period: '2027-Q1' }],
    ];
    for (const [zipPath, report, query] of reportChecks) {
      const expectedCsv = await exportCsv(adminId, report, query);
      expect(entries.get(zipPath)?.bytes.toString('utf8'), zipPath).toBe(expectedCsv);
    }

    // 2. Item 8's list includes the `for_accountant` suspense item.
    const accountantCsv = must(
      entries.get('accountant/for-your-accountant.csv'),
      'accountant csv',
    ).bytes.toString('utf8');
    expect(accountantCsv).toContain('Mystery notary fee');
    expect(manifest.summary.accountantItems).toBeGreaterThanOrEqual(1);

    // 3. `accountant/differences.csv` carries both the explained difference (with explanation) and open differences.
    const diffCsv = must(entries.get('accountant/differences.csv'), 'differences csv').bytes.toString('utf8');
    expect(diffCsv).toContain('2027-Q1,vat_rubric,1a,');
    expect(diffCsv).toContain('Credit note booked in April by accountant');
    expect(diffCsv).toContain('2027-Q1,vat_rubric,5b,');
    expect(manifest.summary.explainedDifferences).toBeGreaterThanOrEqual(1);
    expect(manifest.summary.openDifferences).toBeGreaterThanOrEqual(1);

    // 4. Originals sit in their folders; duplicates, put-aside, Q2, and other-business files stay out.
    const names = [...entries.keys()];
    expect(names).toContain('originals/purchases/2027-01-10_inkoop-2027-01.pdf');
    expect(names).toContain('originals/sales/2027-01-20_verkoop-2027-01.pdf');
    expect(names).toContain('originals/receipts/2027-02-05_koffie-bon.jpg');
    expect(names).toContain('originals/receipts/2027-02-12_lunch-bon.webp');
    expect(names).toContain('originals/other/2027-02-18_contract-scan.png');
    expect(names).toContain('originals/imports/2027-01-01_bank-2027-q1.xml');
    expect(names.some((n) => n.includes('duplicate.pdf'))).toBe(false);
    expect(names.some((n) => n.includes('newsletter.pdf'))).toBe(false);
    expect(names.some((n) => n.includes('q2-invoice.pdf'))).toBe(false);
    expect(names.some((n) => n.includes('other-business.pdf'))).toBe(false);

    // 5. Evidence index links originals to entries, dossiers and statements.
    const evidenceCsv = must(entries.get('originals/evidence.csv'), 'evidence csv').bytes.toString('utf8');
    expect(evidenceCsv).toContain('INK-2027-001');
    expect(evidenceCsv).toContain('VK-2027-001');
    expect(evidenceCsv).toContain('STMT-2027-Q1');

    // 6. Manifest checksums & sizes match every packaged entry exactly.
    expect(manifest.summary.files).toBe(manifest.files.length);
    for (const mf of manifest.files) {
      const e = must(entries.get(mf.path), mf.path);
      expect(e.bytes.length, mf.path).toBe(mf.size);
      expect(sha(e.bytes), mf.path).toBe(mf.sha256);
    }
    const purchaseFx = must(fx.purchase, 'purchase fixture');
    const purchaseManifest = manifest.files.find((f) => f.path.endsWith('inkoop-2027-01.pdf'));
    expect(purchaseManifest?.evidence?.entries.map((e) => e.entryId)).toContain(purchaseEntryId);
    expect(purchaseManifest?.exifStripped).toBe(false);
    expect(purchaseManifest?.sha256).toBe(sha(purchaseFx.bytes));
    const salesManifest = manifest.files.find((f) => f.path.endsWith('verkoop-2027-01.pdf'));
    expect(salesManifest?.evidence?.entries.map((e) => e.entryId)).toContain(salesEntryId);

    // 7. Photos lose EXIF/metadata in the package while archive originals on disk stay byte-for-byte intact.
    expect(manifest.summary.exifStrippedPhotos).toBe(3);

    const jpgFx = must(fx.receiptJpg, 'receiptJpg fixture');
    const jpgPkg = must(entries.get('originals/receipts/2027-02-05_koffie-bon.jpg'), 'jpg entry').bytes;
    expect(jpgPkg.includes(Buffer.from('GPS-52.0907-5.1214-PHONE-CAM'))).toBe(false);
    const decodedJpg = jpeg.decode(jpgPkg);
    expect(decodedJpg.width).toBe(8);
    expect(decodedJpg.height).toBe(6);
    const jpgDisk = await readArchiveBytes(jpgFx.archivePath);
    expect(jpgDisk).toEqual(jpgFx.bytes);
    expect(jpgDisk.includes(Buffer.from('GPS-52.0907-5.1214-PHONE-CAM'))).toBe(true);
    const jpgManifest = manifest.files.find((f) => f.path.endsWith('koffie-bon.jpg'));
    expect(jpgManifest?.exifStripped).toBe(true);
    expect(jpgManifest?.originalSha256).toBe(sha(jpgFx.bytes));
    expect(jpgManifest?.sha256).not.toBe(jpgManifest?.originalSha256);
    expect(jpgManifest?.evidence?.entries.map((e) => e.entryId)).toContain(receiptEntryId);

    const pngFx = must(fx.otherPng, 'otherPng fixture');
    const pngPkg = must(entries.get('originals/other/2027-02-18_contract-scan.png'), 'png entry').bytes;
    expect(pngPkg.includes(Buffer.from('PNG-EXIF-SECRET-LOC'))).toBe(false);
    expect(pngPkg.includes(Buffer.from('PNG-TEXT-CAMERA-ID'))).toBe(false);
    const decodedPng = PNG.sync.read(pngPkg);
    expect(decodedPng.width).toBe(4);
    const pngDisk = await readArchiveBytes(pngFx.archivePath);
    expect(pngDisk).toEqual(pngFx.bytes);
    expect(pngDisk.includes(Buffer.from('PNG-EXIF-SECRET-LOC'))).toBe(true);

    const webpFx = must(fx.receiptWebp, 'receiptWebp fixture');
    const webpPkg = must(entries.get('originals/receipts/2027-02-12_lunch-bon.webp'), 'webp entry').bytes;
    expect(webpPkg.includes(Buffer.from('GPS-WEBP-EXIF-SECRET'))).toBe(false);
    expect(webpPkg.includes(Buffer.from('SECRET-XMP-OWNER'))).toBe(false);
    expect(webpPkg.toString('ascii', 0, 4)).toBe('RIFF');
    expect(webpPkg.toString('ascii', 8, 12)).toBe('WEBP');
    const webpDisk = await readArchiveBytes(webpFx.archivePath);
    expect(webpDisk).toEqual(webpFx.bytes);
    expect(webpDisk.includes(Buffer.from('GPS-WEBP-EXIF-SECRET'))).toBe(true);
  });

  it('builds a yearly package with Q2 originals, sub-period explanations, and supports item-14 extraSections', async () => {
    await switchTo(true);
    const { meta, bytes } = await downloadPackage(adminId, '2027');
    expect(meta.name).toBe('finance-package-holding-2027.zip');
    const entries = readZip(bytes);
    const manifest = FinancePackageManifest.parse(
      JSON.parse(must(entries.get('manifest.json'), 'yearly manifest').bytes.toString('utf8')),
    );

    expect(manifest.period).toBe('2027');
    expect(manifest.periodKind).toBe('year');
    expect(manifest.range).toEqual({ from: '2027-01-01', to: '2027-12-31' });
    // Q2 document is now included in the yearly package.
    expect([...entries.keys()]).toContain('originals/purchases/2027-04-15_q2-invoice.pdf');
    // Sub-period Q1 explanation rolls up into the year's `accountant/differences.csv`.
    const diffCsv = must(entries.get('accountant/differences.csv'), 'yearly differences').bytes.toString(
      'utf8',
    );
    expect(diffCsv).toContain('2027-Q1');
    expect(diffCsv).toContain('Credit note booked in April by accountant');

    // Exercise the `extraSections` hook designed for item 14 (`vat_filing`).
    const [adminRow] = await m.t.services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    const vatFilingStub: PeriodPackageSection = {
      id: 'vat_filing',
      readSnapshot: async () => ({ filedAt: '2027-04-18', period: '2027-Q1' }),
      async *entries(data, _ctx, record) {
        const body = `${JSON.stringify(data)}\n`;
        yield {
          name: 'vat-filing/2027-Q1-return.json',
          data: utf8Source(body),
          method: 'deflate',
          onWritten: (s) =>
            record({
              path: 'vat-filing/2027-Q1-return.json',
              section: 'vat_filing',
              mediaType: 'application/json',
              size: s.size,
              sha256: s.sha256,
              source: { kind: 'vat_filing', period: '2027-Q1' },
            }),
        };
      },
    };
    const chunks: Uint8Array[] = [];
    for await (const c of streamPeriodPackage(
      m.t.services.db,
      financeArchive(m.t.services),
      TEST_BURROW_ID,
      must(adminRow, 'adminRow'),
      '2027-Q1',
      '2027-04-20',
      'Europe/Amsterdam',
      { extraSections: [vatFilingStub] },
    )) {
      chunks.push(c);
    }
    const extEntries = readZip(Buffer.concat(chunks));
    const extManifest = FinancePackageManifest.parse(
      JSON.parse(must(extEntries.get('manifest.json'), 'ext manifest').bytes.toString('utf8')),
    );
    expect(extManifest.sections.vat_filing).toEqual({ included: true, fileCount: 1 });
    expect(extEntries.get('vat-filing/2027-Q1-return.json')?.bytes.toString('utf8')).toContain('2027-04-18');
  });

  it('keeps the route owner-only, export-stream-only, and cuts off mid-stream when Finance switches off', async () => {
    await switchTo(true);

    // 1. Member and admin cannot call or open `finance.exportsPackage`.
    for (const role of ['member', 'admin'] as const) {
      const other = await joined(role === 'admin' ? 'AdaPkg' : 'NoorPkg', role);
      expect(
        await other.request('finance.exportsPackage', {
          params: B,
          query: { administrationId: adminId, period: '2027-Q1' },
        }),
      ).toMatchObject({ t: 'error', code: 'unknown_op' });
      const opened = await other.open({
        kind: 'export',
        op: 'finance.exportsPackage',
        input: { params: B, query: { administrationId: adminId, period: '2027-Q1' } },
      });
      expect(opened.answer).not.toMatchObject({ t: 'opened' });
    }

    // 2. Owner calling plain `request` is told to use an export stream.
    expect(
      await owner.request('finance.exportsPackage', {
        params: B,
        query: { administrationId: adminId, period: '2027-Q1' },
      }),
    ).toMatchObject({ t: 'error', code: 'bad_request', details: { code: 'use_export_stream' } });

    // 3. Finance switched off refuses a new package stream.
    await switchTo(false);
    const refused = await owner.open({
      kind: 'export',
      op: 'finance.exportsPackage',
      input: { params: B, query: { administrationId: adminId, period: '2027-Q1' } },
    });
    expect(refused.answer).toMatchObject({ t: 'error', details: { code: 'finance_off' } });

    // 4. Mid-stream switch-off stops a large package with `STREAM_RESET.forbidden`.
    await switchTo(true);
    const bigAdmin = await createAdmin('Cutoff');
    const bigPdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(900_000), Buffer.from('\n%%EOF\n')]);
    const bigDoc = await upload('large-cutoff.pdf', bigPdf);
    await linkDossier({
      adminId: bigAdmin,
      documentId: bigDoc,
      kind: 'purchase_invoice',
      status: 'booked',
      issueDate: '2027-01-15',
      invoiceNumber: 'BIG-001',
    });

    owner.autoCredit = false;
    try {
      const opened = await owner.open({
        kind: 'export',
        op: 'finance.exportsPackage',
        input: { params: B, query: { administrationId: bigAdmin, period: '2027-Q1' } },
      });
      expect(opened.answer).toMatchObject({
        t: 'opened',
        meta: { kind: 'export', contentType: 'application/zip' },
      });
      await switchTo(false);
      owner.autoCredit = true;
      const received = (owner.streamData.get(opened.stream) ?? []).reduce((n, c) => n + c.length, 0);
      if (received > 0) owner.frame({ type: 'credit', streamId: opened.stream, credit: received });
      const got = await owner.readStream(opened.stream);
      expect(got.reset).toBe(STREAM_RESET.forbidden);
      expect(got.bytes.length).toBeLessThan(bigPdf.length);
    } finally {
      owner.autoCredit = true;
      await switchTo(true);
    }
  });

  it('omits EUR-only reports for a USD business and records missing disk files without failing', async () => {
    await switchTo(true);
    const usdAdmin = await createAdmin('DollarCo', 'USD');
    // Insert a document row pointing at a non-existent archive blob to simulate a missing file on disk.
    const missingDocId = newId('financeDocument');
    const now = new Date('2027-02-01T10:00:00Z');
    await m.t.services.db.insert(financeDocuments).values({
      id: missingDocId,
      burrowId: TEST_BURROW_ID,
      sha256: 'c'.repeat(64),
      size: 1234,
      mediaType: 'application/pdf',
      originalName: 'vanished.pdf',
      path: `sha256/cc/cc/${'c'.repeat(64)}`,
      firstSource: 'upload',
      receivedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await linkDossier({
      adminId: usdAdmin,
      documentId: missingDocId,
      kind: 'purchase_invoice',
      status: 'booked',
      issueDate: '2027-01-25',
      invoiceNumber: 'USD-001',
    });

    const { bytes } = await downloadPackage(usdAdmin, '2027-Q1');
    const entries = readZip(bytes);
    const manifest = FinancePackageManifest.parse(
      JSON.parse(must(entries.get('manifest.json'), 'usd manifest').bytes.toString('utf8')),
    );

    expect(entries.has('reports/profit-loss.csv')).toBe(true);
    expect(entries.has('reports/trial-balance.csv')).toBe(true);
    expect(entries.has('reports/journal.csv')).toBe(true);
    expect(entries.has('reports/open-items.csv')).toBe(true);
    expect(entries.has('reports/vat.csv')).toBe(false);
    expect(entries.has('reports/comparison.csv')).toBe(false);
    expect(manifest.omitted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'reports/vat.csv', reason: 'vat_not_eur' }),
        expect.objectContaining({ path: 'reports/comparison.csv', reason: 'vat_not_eur' }),
        expect.objectContaining({
          section: 'originals',
          reason: 'missing_file',
          documentId: missingDocId,
        }),
      ]),
    );
  });

  it('streams a realistic 160-document (~40 MiB) and 600-line journal package with bounded memory', async () => {
    await switchTo(true);
    const scaleAdminId = await createAdmin('Scale');
    const [scaleAdmin] = await m.t.services.db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, scaleAdminId));

    const archive = financeArchive(m.t.services);
    const now = new Date('2027-02-01T10:00:00Z');
    const DOC_COUNT = 160;
    const PHOTO_COUNT = 40;
    const DOC_SIZE = 256 * 1024; // 256 KiB * 160 = ~40 MiB total originals

    // Stage and commit 160 distinct originals directly on disk + DB (40 EXIF JPEGs, 120 PDFs).
    const baseJpeg = makeJpeg(16, 16, 'SCALE-EXIF-MARKER');
    // Pad each JPEG with a valid COM segment (~250 KiB) so stripping measurably shrinks it too, or pad PDFs with random bytes.
    const docRows: (typeof financeDocuments.$inferInsert)[] = [];
    const dossierRows: (typeof financeDossiers.$inferInsert)[] = [];
    const linkRows: (typeof financeDossierDocuments.$inferInsert)[] = [];
    const firstFourDocIds: string[] = [];

    for (let i = 0; i < DOC_COUNT; i++) {
      const isPhoto = i < PHOTO_COUNT;
      let fileBytes: Buffer;
      let mediaType: string;
      let name: string;
      if (isPhoto) {
        // JPEG carrying EXIF + a large APP14/entropy-free comment block (~60 KiB) + payload (~190 KiB via 4x ~48 KiB COM segments)
        // Wait: COM segments get stripped, so put incompressible image payload in an ICC_PROFILE APP2 block to keep ~250 KiB stored!
        const iccChunks: Buffer[] = [];
        const tag = Buffer.from('ICC_PROFILE\0', 'ascii');
        const payload = randomBytes(50_000);
        for (let k = 0; k < 5; k++) {
          const body = Buffer.concat([tag, Buffer.from([k + 1, 5, i & 0xff, (i >> 8) & 0xff]), payload]);
          const seg = Buffer.alloc(4 + body.length);
          seg.writeUInt16BE(0xffe2, 0);
          seg.writeUInt16BE(body.length + 2, 2);
          body.copy(seg, 4);
          iccChunks.push(seg);
        }
        fileBytes = Buffer.concat([baseJpeg.subarray(0, 2), ...iccChunks, baseJpeg.subarray(2)]);
        mediaType = 'image/jpeg';
        name = `receipt-${String(i + 1).padStart(3, '0')}.jpg`;
      } else {
        const header = Buffer.from(`%PDF-1.4\n% Doc ${i + 1}\n`);
        const footer = Buffer.from('\n%%EOF\n');
        const body = randomBytes(DOC_SIZE - header.length - footer.length);
        fileBytes = Buffer.concat([header, body, footer]);
        mediaType = 'application/pdf';
        name = `invoice-${String(i + 1).padStart(3, '0')}.pdf`;
      }

      const staged = await archive.files.stage([fileBytes], { maxBytes: 10 * 1024 * 1024 });
      const key = `sha256/${staged.sha256.slice(0, 2)}/${staged.sha256.slice(2, 4)}/${staged.sha256}`;
      await archive.files.commit(staged, key);

      const docId = newId('financeDocument');
      if (firstFourDocIds.length < 4) firstFourDocIds.push(docId);
      const dossierId = newId('financeDossier');
      docRows.push({
        id: docId,
        burrowId: TEST_BURROW_ID,
        sha256: staged.sha256,
        size: staged.size,
        mediaType,
        originalName: name,
        path: key,
        firstSource: 'upload',
        receivedAt: now,
        createdAt: now,
        updatedAt: now,
      });
      dossierRows.push({
        id: dossierId,
        burrowId: TEST_BURROW_ID,
        adminId: scaleAdminId,
        kind: isPhoto ? 'receipt' : 'purchase_invoice',
        status: 'booked',
        fields: {
          ...emptyInvoiceFields(),
          issueDate: `2027-01-${String((i % 28) + 1).padStart(2, '0')}`,
          invoiceNumber: isPhoto ? null : `SC-${String(i + 1).padStart(4, '0')}`,
        },
        invoiceNumberNorm: isPhoto ? null : `sc-${String(i + 1).padStart(4, '0')}`,
        createdAt: now,
        updatedAt: now,
      });
      linkRows.push({
        burrowId: TEST_BURROW_ID,
        dossierId,
        documentId: docId,
        role: 'original',
        createdAt: now,
      });
    }
    await m.t.services.db.insert(financeDocuments).values(docRows);
    await m.t.services.db.insert(financeDossiers).values(dossierRows);
    await m.t.services.db.insert(financeDossierDocuments).values(linkRows);

    // Seed 300 balanced journal entries (600 lines) to exercise multi-page `reports/journal.csv` streaming.
    const accounts = await m.t.services.db.query.financeAccounts.findMany({
      where: (a, { eq: eqOp }) => eqOp(a.adminId, scaleAdminId),
    });
    const expAcc = must(
      accounts.find((a) => a.code === '4220'),
      '4220 account',
    );
    const apAcc = must(
      accounts.find((a) => a.code === '1600'),
      '1600 account',
    );
    const entryRows: (typeof financeEntries.$inferInsert)[] = [];
    const lineRows: (typeof financeLines.$inferInsert)[] = [];
    for (let i = 1; i <= 300; i++) {
      const entryId = newId('financeEntry');
      entryRows.push({
        id: entryId,
        burrowId: TEST_BURROW_ID,
        adminId: scaleAdminId,
        number: i,
        entryDate: `2027-02-${String((i % 28) + 1).padStart(2, '0')}`,
        kind: 'purchase',
        description: `Scale entry ${i}`,
        lineCount: 2,
        at: now,
        by: IDS.mara,
      });
      lineRows.push(
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          adminId: scaleAdminId,
          entryId,
          lineNo: 1,
          accountId: expAcc.id,
          description: `Expense ${i}`,
          debit: 1_000,
          credit: 0,
          vatCode: 'none',
          documentId: firstFourDocIds[i % firstFourDocIds.length] ?? null,
        },
        {
          id: newId('financeLine'),
          burrowId: TEST_BURROW_ID,
          adminId: scaleAdminId,
          entryId,
          lineNo: 2,
          accountId: apAcc.id,
          description: `Payable ${i}`,
          debit: 0,
          credit: 1_000,
          vatCode: 'none',
          documentId: null,
        },
      );
    }
    await m.t.services.db.transaction(async (tx) => {
      await tx.insert(financeEntries).values(entryRows);
      await tx.insert(financeLines).values(lineRows);
    });

    // Stream the entire ~40 MiB package directly to disk and sample V8 heap growth.
    const tempDir = await mkdtemp(join(tmpdir(), 'whombat-pkg-scale-'));
    const zipPath = join(tempDir, 'scale-2027-Q1.zip');
    try {
      const baseHeap = process.memoryUsage().heapUsed;
      let peakHeapDelta = 0;
      let totalBytes = 0;
      let chunkCount = 0;
      const ws = createWriteStream(zipPath);

      for await (const chunk of streamPeriodPackage(
        m.t.services.db,
        archive,
        TEST_BURROW_ID,
        must(scaleAdmin, 'scaleAdmin'),
        '2027-Q1',
        '2027-04-02',
        'Europe/Amsterdam',
        { journalPageRows: 100 },
      )) {
        totalBytes += chunk.length;
        chunkCount += 1;
        if (!ws.write(chunk)) {
          await new Promise<void>((resolve) => ws.once('drain', resolve));
        }
        if (chunkCount % 64 === 0) {
          const delta = process.memoryUsage().heapUsed - baseHeap;
          if (delta > peakHeapDelta) peakHeapDelta = delta;
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.on('error', reject);
        ws.end(() => resolve());
      });

      const diskStat = await stat(zipPath);
      expect(diskStat.size).toBe(totalBytes);
      // 160 files * ~250 KiB = ~40 MiB archive on disk.
      expect(diskStat.size).toBeGreaterThan(38 * 1024 * 1024);
      // Streaming must not buffer the ~40 MiB package in heap (allow generous GC headroom below archive size).
      expect(peakHeapDelta).toBeLessThan(30 * 1024 * 1024);

      const { entryNames, extracted } = await inspectZipOnDisk(zipPath, [
        'manifest.json',
        'reports/journal.csv',
      ]);
      // 6 reports + 2 accountant + 160 originals + evidence.csv + manifest.json = 170 entries.
      expect(entryNames).toHaveLength(170);
      const manifest = FinancePackageManifest.parse(
        JSON.parse(must(extracted.get('manifest.json'), 'scale manifest').toString('utf8')),
      );
      expect(manifest.summary.originals).toBe(DOC_COUNT);
      expect(manifest.summary.exifStrippedPhotos).toBe(PHOTO_COUNT);
      expect(manifest.omitted).toEqual([]);

      // All 600 journal lines streamed across 6 pages (plus header row).
      const journalLines = must(extracted.get('reports/journal.csv'), 'scale journal')
        .toString('utf8')
        .trimEnd()
        .split('\r\n');
      expect(journalLines).toHaveLength(601);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 60_000);
});
