/**
 * The accountant's documents as web and phone read them the same way (Whombat finance.md, “The accountant's
 * documents”): what an added file is sent as and what it became, what a finding's press sends, the documents per year
 * and filing, and a ZIP's review: what the owner's choices count and what Save, Add and Drop send.
 */
import type {
  AccountantBatchEntry,
  AccountantBatchFolder,
  FinanceAccountantBatch,
  FinanceAccountantFile,
  FinanceAccountantFinding,
  FinanceAccountantGroup,
} from '@whombat/core';
import { FINANCE_ACCOUNTANT_ZIP_MAX_BYTES, FINANCE_DOCUMENT_MAX_BYTES } from '@whombat/core';
import { FINANCE_ACCOUNTANT_MINOR } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  accountantUploaded,
  accountantUploadMax,
  accountantUploadPurpose,
  accountantYears,
  batchChoicesChanged,
  batchCounts,
  batchDecideBody,
  batchOver,
  businessesFor,
  canReadWithAi,
  describedRole,
  entryAddable,
  entryName,
  factInferred,
  factToCheck,
  financeAccountantOn,
  findingActBody,
  findingInferred,
  findingPresses,
  groupMain,
  groupOthers,
  isOwnPapers,
  NO_BATCH_CHOICES,
  sortFindings,
} from './accountant';

const NO_IDS = { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: false };

function file(id: string, extra: Partial<FinanceAccountantFile> = {}): FinanceAccountantFile {
  return {
    id,
    administrationId: 'fad_a',
    documentId: `fdo_${id}`,
    name: `${id}.xbrl`,
    path: null,
    mediaType: 'application/xml',
    size: 100,
    kind: 'vat_return',
    role: 'main',
    topic: 'vat',
    readSource: 'xbrl',
    readState: 'read',
    period: { from: '2026-07-01', to: '2026-09-30' },
    periodKey: '2026-Q3',
    fiscalYear: null,
    groupId: null,
    supersededBy: null,
    reference: null,
    madeAt: null,
    identifiers: NO_IDS,
    problems: [],
    factCount: 0,
    explanation: null,
    addedAt: '2026-10-01T10:00:00Z',
    version: 1,
    ...extra,
  };
}

function group(id: string, extra: Partial<FinanceAccountantGroup> = {}): FinanceAccountantGroup {
  return {
    id,
    administrationId: 'fad_a',
    topic: 'vat',
    period: null,
    periodKey: null,
    fiscalYear: null,
    mainFileId: null,
    files: [],
    ...extra,
  };
}

function finding(key: string, extra: Partial<FinanceAccountantFinding> = {}): FinanceAccountantFinding {
  return {
    key,
    administrationId: 'fad_a',
    kind: 'vat_differs',
    topic: 'vat',
    period: null,
    periodKey: null,
    fiscalYear: null,
    ours: 1000,
    theirs: 1200,
    difference: -200,
    currency: 'EUR',
    rows: [],
    fileIds: [],
    groupId: null,
    suggestion: 'use_reference_vat',
    digest: 'd1',
    state: 'open',
    ...extra,
  };
}

describe('adding files', () => {
  it('is on from the accountant minor', () => {
    expect(financeAccountantOn({ major: 5, minor: FINANCE_ACCOUNTANT_MINOR })).toBe(true);
    expect(financeAccountantOn({ major: 5, minor: FINANCE_ACCOUNTANT_MINOR - 1 })).toBe(false);
  });

  it('sends a ZIP for review and anything else as one document, each up to its own size', () => {
    expect(accountantUploadPurpose({ name: 'Export.ZIP' })).toBe('accountant_zip');
    expect(accountantUploadPurpose({ name: 'export', type: 'application/x-zip-compressed' })).toBe(
      'accountant_zip',
    );
    expect(accountantUploadPurpose({ name: 'btw-q3.xbrl', type: 'application/xml' })).toBe('accountant');
    // A report package is one document, whatever type the browser gives it.
    expect(accountantUploadPurpose({ name: 'jaarrekening.xbri', type: 'application/zip' })).toBe(
      'accountant',
    );
    expect(accountantUploadMax({ name: 'jaarrekening.xbri', type: 'application/zip' })).toBe(
      FINANCE_DOCUMENT_MAX_BYTES,
    );
    expect(accountantUploadMax({ name: 'a.zip' })).toBe(FINANCE_ACCOUNTANT_ZIP_MAX_BYTES);
    expect(accountantUploadMax({ name: 'a.pdf' })).toBe(FINANCE_DOCUMENT_MAX_BYTES);
  });

  it('reads a ZIP’s review from the stream, else from the reservation', () => {
    const upload = { id: 'fup_1', status: 'uploading' as const, documentId: null, batchId: 'fab_res' };
    expect(accountantUploaded('accountant_zip', upload, { uploadId: 'fup_1', batchId: 'fab_done' })).toEqual({
      kind: 'zip',
      uploadId: 'fup_1',
      batchId: 'fab_done',
    });
    expect(accountantUploaded('accountant_zip', upload, { attachmentId: 'x' })).toMatchObject({
      batchId: 'fab_res',
    });
    expect(accountantUploaded('accountant_zip', { ...upload, batchId: undefined }, null)).toMatchObject({
      batchId: null,
    });
  });

  it('takes a file the box already had as a duplicate', () => {
    const upload = { id: 'fup_2', status: 'stored' as const, documentId: 'fdo_1', batchId: null };
    expect(accountantUploaded('accountant', upload, undefined)).toEqual({
      kind: 'file',
      uploadId: 'fup_2',
      documentId: 'fdo_1',
      duplicate: true,
    });
  });
});

describe('findings', () => {
  it('sends back the figures the owner saw', () => {
    expect(findingActBody(finding('vat_differs:2026-Q3'), 'apply')).toEqual({
      administrationId: 'fad_a',
      key: 'vat_differs:2026-Q3',
      action: 'apply',
      expected: { ours: 1000, theirs: 1200, digest: 'd1' },
    });
  });

  it('offers its suggestion and putting it away while open, bringing it back once put away', () => {
    expect(findingPresses(finding('a'))).toEqual(['apply', 'dismiss']);
    expect(findingPresses(finding('a', { suggestion: null }))).toEqual(['dismiss']);
    expect(findingPresses(finding('a', { state: 'dismissed' }))).toEqual(['reopen']);
    expect(findingPresses(finding('a', { state: 'done' }))).toEqual([]);
  });

  it('lists open ones first, newest period first', () => {
    const q2 = finding('q2', { period: { from: '2026-04-01', to: '2026-06-30' } });
    const q3 = finding('q3', { period: { from: '2026-07-01', to: '2026-09-30' } });
    const away = finding('away', { state: 'dismissed', period: { from: '2026-10-01', to: '2026-12-31' } });
    const done = finding('done', { state: 'done' });
    expect(sortFindings([away, q2, done, q3]).map((x) => x.key)).toEqual(['q3', 'q2', 'done', 'away']);
  });

  it('marks VAT boxes as Whombat’s own reading, other figures not', () => {
    expect(factInferred('vat.1a.vat')).toBe(true);
    expect(factInferred('vat.5g.vat')).toBe(true);
    expect(factInferred('vatcorr.total_new')).toBe(false);
    expect(factInferred('annual.equity')).toBe(false);
    expect(findingInferred({ rows: [{ key: 'vat.5b.vat', ours: 1, theirs: 2, difference: -1 }] })).toBe(true);
    expect(findingInferred({ rows: [{ key: 'vpb.tax', ours: 1, theirs: 2, difference: -1 }] })).toBe(false);
  });

  it('says to check a VAT box by where the figure came from, not by who described the file', () => {
    // A filing the owner described keeps its filing's figures: their boxes are still Whombat's reading.
    expect(
      factToCheck({ key: 'vat.1a.vat', evidence: { source: 'xbrl', concept: 'c', context: null } }),
    ).toBe(true);
    expect(factToCheck({ key: 'vat.1a.vat', evidence: { source: 'ai', page: 1, quote: '€ 1,00' } })).toBe(
      true,
    );
    expect(factToCheck({ key: 'vat.1a.vat', evidence: { source: 'owner' } })).toBe(false);
    expect(factToCheck({ key: 'vpb.tax', evidence: { source: 'xbrl', concept: 'c', context: null } })).toBe(
      false,
    );
  });
});

describe('the documents per year', () => {
  it('puts each group in its year, VAT first and the newest period first, newest year first', () => {
    const q2 = group('g2', { period: { from: '2026-04-01', to: '2026-06-30' } });
    const q3 = group('g3', { period: { from: '2026-07-01', to: '2026-09-30' } });
    const accounts = group('ga', { topic: 'annual_accounts', fiscalYear: 2025 });
    const tax = group('gt', { topic: 'corporate_tax', fiscalYear: 2026 });
    const loose = file('loose', { period: null, fiscalYear: null });
    const years = accountantYears({ groups: [accounts, tax, q2, q3], loose: [loose] });
    expect(years.map((y) => y.year)).toEqual([2026, 2025, null]);
    expect(years[0]?.groups.map((g) => g.id)).toEqual(['g3', 'g2', 'gt']);
    expect(years[2]?.loose.map((x) => x.id)).toEqual(['loose']);
  });

  it('shows a filing’s current version first and its older versions after its other copies', () => {
    const current = file('new', { madeAt: '2026-10-20T10:00:00Z' });
    const older = file('old', { supersededBy: 'new', madeAt: '2026-10-10T10:00:00Z' });
    const receipt = file('rcpt', { role: 'evidence', kind: 'submission_receipt' });
    const copy = file('pdf', { role: 'copy' });
    const g = group('g', { mainFileId: 'new', files: [receipt, older, copy, current] });
    expect(groupMain(g)?.id).toBe('new');
    expect(groupOthers(g).map((x) => x.id)).toEqual(['old', 'pdf', 'rcpt']);
    expect(groupMain(group('g', { files: [older, current] }))?.id).toBe('new');
  });

  it('offers AI only where the business allows it, never for a person’s own file', () => {
    expect(canReadWithAi(file('a', { readState: 'waits_for_ai' }), true)).toBe(true);
    expect(canReadWithAi(file('a', { readState: 'waits_for_ai' }), false)).toBe(false);
    expect(canReadWithAi(file('a', { readState: 'read' }), true)).toBe(false);
    expect(
      canReadWithAi(
        file('a', { readState: 'unread', problems: [{ code: 'private_person', at: null }] }),
        true,
      ),
    ).toBe(false);
    expect(canReadWithAi(file('a', { readState: 'unread', administrationId: null }), true)).toBe(false);
  });

  it('gives a described file the part its new kind has, keeping a print a print', () => {
    const letter = file('a', { kind: 'other', role: 'attachment' });
    expect(describedRole(letter, 'vat_return')).toBe('main');
    expect(describedRole(letter, 'other')).toBe('attachment');
    expect(describedRole(letter, 'client_approval')).toBe('approval');
    const print = file('p', { role: 'copy' });
    expect(describedRole(print, 'vat_correction')).toBe('copy');
    expect(describedRole(print, 'correspondence')).toBe('attachment');
  });

  it('takes a file for a person’s own papers by its private_person problem, also once the owner marked it', () => {
    expect(isOwnPapers(file('a'))).toBe(false);
    expect(
      isOwnPapers(file('a', { administrationId: null, problems: [{ code: 'private_person', at: null }] })),
    ).toBe(true);
  });

  it('offers a person’s own papers only an eenmanszaak to go in', () => {
    const admins = [
      { id: 'fad_bv', formKind: 'bv' as const },
      { id: 'fad_ez', formKind: 'eenmanszaak' as const },
      { id: 'fad_new', formKind: null },
    ];
    const own = file('a', { administrationId: null, problems: [{ code: 'private_person', at: null }] });
    expect(businessesFor(own, admins).map((a) => a.id)).toEqual(['fad_ez']);
    expect(businessesFor(own, admins.slice(0, 1))).toEqual([]);
    expect(businessesFor(file('b', { administrationId: null }), admins)).toHaveLength(3);
    // Made private by the owner, not by what is in it: any business may take it back.
    const marked = file('c', { administrationId: null, problems: [{ code: 'private_person', at: 'owner' }] });
    expect(businessesFor(marked, admins)).toHaveLength(3);
    // The owner's mark over what is in it: a citizen service number, an income tax return or a paper of one.
    const owner = [{ code: 'private_person' as const, at: 'owner' }];
    const numbered = file('d', {
      administrationId: null,
      problems: owner,
      identifiers: { vatNumbers: [], rsins: [], kvks: [], names: [], privatePerson: true },
    });
    expect(businessesFor(numbered, admins).map((a) => a.id)).toEqual(['fad_ez']);
    const ownReturn = file('e', { kind: 'income_tax_return', topic: 'income_tax', problems: owner });
    expect(businessesFor(ownReturn, admins).map((a) => a.id)).toEqual(['fad_ez']);
    const approval = file('f', {
      kind: 'client_approval',
      role: 'approval',
      topic: 'income_tax',
      problems: owner,
    });
    expect(businessesFor(approval, admins).map((a) => a.id)).toEqual(['fad_ez']);
  });
});

describe('a ZIP’s review', () => {
  const folder = (key: string, extra: Partial<AccountantBatchFolder> = {}): AccountantBatchFolder => ({
    key,
    label: key,
    suggestedAdministrationId: 'fad_a',
    matchedBy: 'vat',
    privatePerson: false,
    administrationId: 'fad_a',
    include: true,
    files: 2,
    years: [2026],
    conflicts: 0,
    ...extra,
  });
  const entry = (
    path: string,
    folderKey: string,
    extra: Partial<AccountantBatchEntry> = {},
  ): AccountantBatchEntry => ({
    path,
    folderKey,
    size: 10,
    sha256: null,
    kind: 'vat_return',
    topic: 'vat',
    period: null,
    groupKey: null,
    identifiers: NO_IDS,
    problems: [],
    known: false,
    include: true,
    ...extra,
  });
  // As the box sends them: a file it keeps already, or one it skipped (no bytes read), comes with `include: false`.
  const batch: Pick<FinanceAccountantBatch, 'folders' | 'entries' | 'version'> = {
    version: 4,
    folders: [folder('A/'), folder('Me/', { privatePerson: true, administrationId: null, include: false })],
    entries: [
      entry('A/q3.xbrl', 'A/', { sha256: 'a'.repeat(64) }),
      entry('A/q2.xbrl', 'A/', { sha256: 'b'.repeat(64), known: true, include: false }),
      entry('A/__MACOSX/', 'A/', { include: false, problems: [{ code: 'unreadable', at: null }] }),
      entry('Me/ib.pdf', 'Me/', { sha256: 'c'.repeat(64), include: false }),
    ],
  };

  it('counts a file the box keeps already as already here, never as left out', () => {
    expect(batchCounts(batch, NO_BATCH_CHOICES)).toEqual({ files: 4, adds: 1, known: 1, leftOut: 2 });
    expect(batchChoicesChanged(batch, NO_BATCH_CHOICES)).toBe(false);
  });

  it('leaves a folder without a business out, and takes a person’s own file in only one by one', () => {
    const folderIn = { folders: { 'Me/': { administrationId: 'fad_a', include: true } }, entries: {} };
    expect(batchCounts(batch, folderIn).adds).toBe(1);
    const fileIn = { ...folderIn, entries: { 'Me/ib.pdf': true } };
    expect(batchCounts(batch, fileIn)).toMatchObject({ adds: 2, known: 1, leftOut: 1 });
    const noBusiness = { folders: { 'A/': { administrationId: null, include: true } }, entries: {} };
    expect(batchCounts(batch, noBusiness)).toMatchObject({ adds: 0, known: 1 });
  });

  it('lets only a file whose bytes were read, new to the box and safe be ticked', () => {
    const sha256 = 'd'.repeat(64);
    expect(entryAddable({ sha256, known: false, problems: [] })).toBe(true);
    expect(entryAddable({ sha256: null, known: false, problems: [] })).toBe(false);
    expect(entryAddable({ sha256, known: true, problems: [] })).toBe(false);
    for (const code of ['unsafe', 'too_large', 'same_content'] as const)
      expect(entryAddable({ sha256, known: false, problems: [{ code, at: null }] })).toBe(false);
    expect(entryAddable({ sha256, known: false, problems: [{ code: 'private_person', at: null }] })).toBe(
      true,
    );
    // A ticked box that can't be added still counts nothing.
    const ticked = { folders: {}, entries: { 'A/q2.xbrl': true, 'A/__MACOSX/': true } };
    expect(batchCounts(batch, ticked)).toMatchObject({ adds: 1, known: 1, leftOut: 2 });
  });

  it('keeps a ZIP waiting while it is read, reviewed or added, and lets it go after', () => {
    for (const s of ['reading', 'review', 'adding'] as const) expect(batchOver(s)).toBe(false);
    for (const s of ['added', 'dropped', 'refused', 'expired'] as const) expect(batchOver(s)).toBe(true);
  });

  it('sends every folder as chosen and only the files whose own choice changed', () => {
    const choices = {
      folders: { 'Me/': { administrationId: 'fad_a', include: true } },
      entries: { 'Me/ib.pdf': true, 'A/q3.xbrl': false, 'A/q2.xbrl': true },
    };
    expect(batchChoicesChanged(batch, choices)).toBe(true);
    expect(batchDecideBody(batch, choices, 'add')).toEqual({
      expectedVersion: 4,
      decision: 'add',
      folders: [
        { key: 'A/', administrationId: 'fad_a', include: true },
        { key: 'Me/', administrationId: 'fad_a', include: true },
      ],
      exclude: ['A/q3.xbrl'],
      include: ['Me/ib.pdf'],
    });
    expect(batchDecideBody(batch, choices, 'drop')).toEqual({ expectedVersion: 4, decision: 'drop' });
  });

  it('names a file without its folders', () => {
    expect(entryName('Acme BV/2026/btw-q3.xbrl')).toBe('btw-q3.xbrl');
  });
});
