import { describe, expect, it } from 'vitest';
import { minimalPdfPages } from '../../../test/pdf';
import {
  buildApprovalHtml,
  buildAuditLogHtml,
  buildExportIndexJson,
  buildHostileDeepJson,
  buildMinimalMsg,
  buildMinutesPdf,
  buildPrintedVatReturnPdf,
  buildReturnCopyHtml,
  buildTaxAssessmentPdf,
  SYNTHETIC_ENTITIES,
} from '../fixtures';
import { readAccountantFile } from './index';

describe('PDF, HTML, MSG and JSON accountant readers', () => {
  it('reads printed return, minutes and tax assessment PDFs without AI', async () => {
    const vatPdf = await readAccountantFile({
      name: 'aangifte-ob.pdf',
      bytes: buildPrintedVatReturnPdf(),
      mediaType: 'application/pdf',
    });
    expect(vatPdf).toMatchObject({
      kind: 'vat_return',
      topic: 'vat',
      role: 'copy',
      readSource: 'text',
      sure: false,
      period: { from: '2026-07-01', to: '2026-09-30' },
      fiscalYear: 2026,
      facts: [],
      problems: [],
    });
    expect(vatPdf.identifiers.vatNumbers).toEqual([SYNTHETIC_ENTITIES.holding.vat]);
    expect(vatPdf.identifiers.kvks).toEqual([SYNTHETIC_ENTITIES.holding.kvk]);
    expect(vatPdf.pages).toHaveLength(1);

    const minutesPdf = await readAccountantFile({
      name: 'notulen.pdf',
      bytes: buildMinutesPdf(),
      mediaType: 'application/pdf',
    });
    expect(minutesPdf).toMatchObject({
      kind: 'minutes',
      topic: 'minutes',
      role: 'main',
      readSource: 'text',
      sure: false,
      fiscalYear: 2025,
    });

    const assessmentPdf = await readAccountantFile({
      name: 'va-2026.pdf',
      bytes: buildTaxAssessmentPdf(),
      mediaType: 'application/pdf',
    });
    expect(assessmentPdf).toMatchObject({
      kind: 'tax_assessment',
      topic: 'corporate_tax',
      role: 'evidence',
      readSource: 'text',
      sure: false,
      fiscalYear: 2026,
    });
    expect(assessmentPdf.identifiers.rsins).toEqual([SYNTHETIC_ENTITIES.diensten.rsin]);
  });

  it('leaves scanned PDFs unclassified with no error and flags damaged PDFs unreadable', async () => {
    const scan = await readAccountantFile({
      name: 'aangifte-omzetbelasting-scan.pdf',
      bytes: minimalPdfPages([[]]),
      mediaType: 'application/pdf',
    });
    expect(scan).toMatchObject({
      kind: 'other',
      readSource: null,
      pages: null,
      problems: [],
    });

    const broken = await readAccountantFile({
      name: 'broken.pdf',
      bytes: Buffer.from('%PDF-1.4 broken data'),
      mediaType: 'application/pdf',
    });
    expect(broken.kind).toBe('other');
    expect(broken.readSource).toBeNull();
    expect(broken.problems[0]?.code).toBe('unreadable');
  });

  it('reads HTML approval, audit log and return copy pages while stripping scripts and styles', async () => {
    const approval = await readAccountantFile({
      name: 'akkoord.html',
      bytes: buildApprovalHtml(),
      mediaType: 'text/html',
    });
    expect(approval).toMatchObject({
      kind: 'client_approval',
      topic: 'vat',
      role: 'approval',
      readSource: 'text',
      sure: false,
      period: { from: '2026-07-01', to: '2026-09-30' },
      facts: [],
    });
    expect(approval.pages?.[0]).not.toContain('portal ui helper');
    expect(approval.pages?.[0]).not.toContain('font-family');
    expect(approval.identifiers.vatNumbers).toEqual([SYNTHETIC_ENTITIES.holding.vat]);

    const log = await readAccountantFile({
      name: 'audit-log.html',
      bytes: buildAuditLogHtml(),
      mediaType: 'text/html',
    });
    expect(log).toMatchObject({
      kind: 'audit_log',
      topic: 'vat',
      role: 'audit_log',
      readSource: 'text',
      sure: false,
    });
    expect(log.identifiers.kvks).toEqual([SYNTHETIC_ENTITIES.holding.kvk]);

    const copy = await readAccountantFile({
      name: 'aangifte-ob.html',
      bytes: buildReturnCopyHtml(),
      mediaType: 'text/html',
    });
    expect(copy).toMatchObject({
      kind: 'vat_return',
      topic: 'vat',
      role: 'copy',
      readSource: 'text',
      sure: false,
    });
  });

  it('drops page text and flags privatePerson when HTML contains a BSN', async () => {
    const html = Buffer.from(
      `<!DOCTYPE html><html><body><p>Aangifte inkomstenbelasting 2025</p><p>BSN: ${SYNTHETIC_ENTITIES.person.bsn}</p></body></html>`,
      'utf8',
    );
    const read = await readAccountantFile({ name: 'ib.html', bytes: html, mediaType: 'text/html' });
    expect(read.identifiers.privatePerson).toBe(true);
    expect(read.pages).toBeNull();
    expect(read.problems).toContainEqual({ code: 'private_person', at: null });
    expect(JSON.stringify(read)).not.toContain(SYNTHETIC_ENTITIES.person.bsn);
  });

  it('takes a person’s income tax by its words alone as theirs until the owner says what it is', async () => {
    const html = Buffer.from(
      `<!DOCTYPE html><html><body><p>Aangifte inkomstenbelasting 2025</p><p>Btw-nummer: ${SYNTHETIC_ENTITIES.holding.vat}</p></body></html>`,
      'utf8',
    );
    const first = await readAccountantFile({ name: 'stuk.html', bytes: html, mediaType: 'text/html' });
    expect(first).toMatchObject({ kind: 'income_tax_return', pages: null });
    expect(first.problems).toContainEqual({ code: 'private_person', at: null });
    // No citizen service number named it: only its words did, and they keep nothing.
    expect(first.identifiers).toEqual({
      vatNumbers: [],
      rsins: [],
      kvks: [],
      names: [],
      privatePerson: false,
    });

    const described = await readAccountantFile({
      name: 'stuk.html',
      bytes: html,
      mediaType: 'text/html',
      describedAs: 'corporate_tax_return',
    });
    expect(described.pages).toHaveLength(1);
    expect(described.identifiers.vatNumbers).toEqual([SYNTHETIC_ENTITIES.holding.vat]);
    expect(described.problems).toEqual([]);

    // A citizen service number keeps it a person's own whatever the owner says.
    const withBsn = Buffer.from(
      `<!DOCTYPE html><html><body><p>Aangifte inkomstenbelasting 2025</p><p>BSN: ${SYNTHETIC_ENTITIES.person.bsn}</p></body></html>`,
      'utf8',
    );
    const kept = await readAccountantFile({
      name: 'ib.html',
      bytes: withBsn,
      mediaType: 'text/html',
      describedAs: 'corporate_tax_return',
    });
    expect(kept).toMatchObject({ pages: null, identifiers: { privatePerson: true } });
  });

  it('reads Outlook .msg subject and plain body (mini-stream and regular FAT) without unpacking attachments', async () => {
    const small = await readAccountantFile({
      name: 'begeleiding.msg',
      bytes: buildMinimalMsg({ includeAttachmentStorage: true }),
      mediaType: 'application/vnd.ms-outlook',
    });
    expect(small).toMatchObject({
      kind: 'correspondence',
      topic: 'vat',
      role: 'attachment',
      readSource: 'text',
      sure: false,
      period: { from: '2026-07-01', to: '2026-09-30' },
      problems: [],
    });
    expect(small.pages).toHaveLength(1);
    expect(small.pages?.[0]).toContain('Aangifte omzetbelasting Q3 2026');
    expect(small.identifiers.vatNumbers).toEqual([SYNTHETIC_ENTITIES.holding.vat]);

    // Body > 4096 bytes exercises regular FAT stream reading (outside the mini-stream).
    const longBody = `${'Toelichting bij de jaarrekening 2025. '.repeat(200)}KvK: ${SYNTHETIC_ENTITIES.werk.kvk}`;
    const large = await readAccountantFile({
      name: 'groot.msg',
      bytes: buildMinimalMsg({ subject: 'Jaarrekening 2025', body: longBody }),
      mediaType: 'application/octet-stream',
    });
    expect(large.kind).toBe('correspondence');
    expect(large.pages).toHaveLength(1);
    expect(large.identifiers.kvks).toEqual([SYNTHETIC_ENTITIES.werk.kvk]);

    // Corrupt MSG: correspondence, pages null, no error.
    const corrupt = await readAccountantFile({
      name: 'kapot.msg',
      bytes: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]),
      mediaType: 'application/vnd.ms-outlook',
    });
    expect(corrupt).toMatchObject({
      kind: 'correspondence',
      role: 'attachment',
      pages: null,
      problems: [],
    });
  });

  it('marks root JSON index files as export_index and does not crash on hostile deep JSON', async () => {
    const ok = await readAccountantFile({
      name: 'export.json',
      bytes: buildExportIndexJson(['Voorbeeld Holding B.V.']),
      mediaType: 'application/json',
    });
    expect(ok).toMatchObject({
      kind: 'export_index',
      topic: 'other',
      role: 'attachment',
      facts: [],
      pages: null,
      problems: [],
    });

    const hostile = await readAccountantFile({
      name: 'hostile.json',
      bytes: buildHostileDeepJson(30_000),
      mediaType: 'application/json',
    });
    expect(hostile).toMatchObject({
      kind: 'export_index',
      role: 'attachment',
      facts: [],
      problems: [],
    });
  });

  it('marks unknown binary files as other / unreadable', async () => {
    const read = await readAccountantFile({
      name: 'blob.bin',
      bytes: Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe]),
      mediaType: 'application/octet-stream',
    });
    expect(read).toMatchObject({ kind: 'other', readSource: null, pages: null });
    expect(read.problems[0]?.code).toBe('unreadable');
  });
});
