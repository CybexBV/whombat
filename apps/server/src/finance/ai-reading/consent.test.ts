/**
 * Unit tests for `dossierNeedsAutoAiRead` (auto AI reading trigger alignment with `requiredMissing` and consent guards).
 */
import type {
  FinanceAiModelWhere,
  FinanceAiReadingSetting,
  FinanceAiReadState,
  InvoiceFields,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { withFolderBusinesses } from '../documents/sources-today';
import type { DossierRow } from '../documents/views';
import {
  dossierNeedsAutoAiRead,
  dossierNeedsWaitingAiRead,
  evaluateAiConsent,
  governingAdminIdsFromSources,
  governingAdminIdsOn,
  readAskedByOwner,
  readStillWanted,
  settingAllowsRead,
  waitingCategoryOf,
} from './consent';

function completeFields(over: Partial<InvoiceFields> = {}): InvoiceFields {
  const empty = emptyInvoiceFields();
  return {
    ...empty,
    documentType: 'invoice',
    invoiceNumber: 'INV-2026-001',
    issueDate: '2026-04-01',
    currency: 'EUR',
    totalGross: 12100,
    supplier: { ...empty.supplier, name: 'Voorbeeld Leverancier B.V.' },
    ...over,
  };
}

function dossier(over: Partial<DossierRow> = {}): DossierRow {
  const now = new Date('2026-04-02T10:00:00Z');
  return {
    id: 'fds_00000000000000000000000001',
    burrowId: 'burrow-hq',
    adminId: 'fad_00000000000000000000000001',
    kind: 'purchase_invoice',
    status: 'needs_review',
    version: 1,
    fields: completeFields(),
    evidence: {},
    checks: [],
    counterpartyId: null,
    invoiceNumberNorm: 'INV2026001',
    routing: null,
    relatedDossierId: null,
    duplicateOf: null,
    extractorVersion: 'pdf-text-8',
    problem: null,
    setAsideAt: null,
    privateAt: null,
    beforeStartAt: null,
    arrivedOn: null,
    receipt: null,
    aiRead: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

describe('dossierNeedsAutoAiRead', () => {
  it('stays false for a PDF with all required invoice fields present', () => {
    expect(dossierNeedsAutoAiRead(dossier())).toBe(false);
    expect(
      dossierNeedsAutoAiRead(dossier({ fields: completeFields({ totalGross: null, amountDue: 12100 }) })),
    ).toBe(false);
  });

  it('triggers when a PDF is missing invoice number, currency or has an unknown document type', () => {
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ invoiceNumber: null }) }))).toBe(true);
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ currency: null }) }))).toBe(true);
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ documentType: 'unknown' }) }))).toBe(
      true,
    );
  });

  it('triggers when a PDF is missing supplier name, issue date or total', () => {
    const empty = emptyInvoiceFields();
    expect(
      dossierNeedsAutoAiRead(
        dossier({ fields: completeFields({ supplier: { ...empty.supplier, name: null } }) }),
      ),
    ).toBe(true);
    expect(dossierNeedsAutoAiRead(dossier({ fields: completeFields({ issueDate: null }) }))).toBe(true);
    expect(
      dossierNeedsAutoAiRead(dossier({ fields: completeFields({ totalGross: null, amountDue: null }) })),
    ).toBe(true);
  });

  it('triggers for unreadable scans (`no_text`) and skips other PDF problems or non-PDF extractors', () => {
    expect(dossierNeedsAutoAiRead(dossier({ problem: 'no_text', extractorVersion: 'none-1' }))).toBe(true);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ problem: 'pdf_password', fields: completeFields({ invoiceNumber: null }) }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ extractorVersion: 'ubl-1', fields: completeFields({ invoiceNumber: null }) }),
      ),
    ).toBe(false);
  });

  it('aligns receipt PDFs with required receipt fields without requiring an invoice number', () => {
    const receiptComplete = completeFields({ documentType: 'receipt', invoiceNumber: null });
    expect(dossierNeedsAutoAiRead(dossier({ kind: 'receipt', fields: receiptComplete }))).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ kind: 'receipt', fields: { ...receiptComplete, documentType: 'unknown' } }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(dossier({ kind: 'receipt', fields: { ...receiptComplete, currency: null } })),
    ).toBe(true);
    expect(
      dossierNeedsAutoAiRead(dossier({ kind: 'receipt', fields: { ...receiptComplete, issueDate: null } })),
    ).toBe(true);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          kind: 'receipt',
          problem: 'no_text',
          fields: emptyInvoiceFields(),
          extractorVersion: 'none-1',
        }),
      ),
    ).toBe(true);
    expect(
      dossierNeedsAutoAiRead(
        dossier({ kind: 'receipt', problem: 'too_large', fields: emptyInvoiceFields() }),
      ),
    ).toBe(false);
  });

  it('keeps every skip and consent guard (status, private, set aside, typed receipt, UBL/person evidence, active/done AI read)', () => {
    const missing = completeFields({ invoiceNumber: null });
    for (const status of ['booked', 'proposed', 'not_invoice', 'duplicate'] as const) {
      expect(dossierNeedsAutoAiRead(dossier({ status, fields: missing }))).toBe(false);
    }
    expect(dossierNeedsAutoAiRead(dossier({ privateAt: new Date(), fields: missing }))).toBe(false);
    expect(dossierNeedsAutoAiRead(dossier({ setAsideAt: new Date(), fields: missing }))).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          kind: 'receipt',
          fields: emptyInvoiceFields(),
          receipt: {
            shop: 'Bakkerij Voorbeeld',
            date: '2026-04-01',
            currency: 'EUR',
            total: 500,
            vat: { kind: 'none' },
            bought: 'food_drink',
            shopAddress: true,
            abroad: false,
            deductible: false,
            checks: [],
            typingSeconds: 10,
          },
        }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          fields: missing,
          evidence: {
            'supplier.name': { source: 'person', documentId: null, page: null, path: null, text: null },
          },
        }),
      ),
    ).toBe(false);
    expect(
      dossierNeedsAutoAiRead(
        dossier({
          fields: missing,
          evidence: {
            'supplier.name': { source: 'ubl', documentId: null, page: null, path: null, text: null },
          },
        }),
      ),
    ).toBe(false);
    const aiBase: FinanceAiReadState = {
      status: 'reading',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      modelLabel: 'Claude',
      where: { kind: 'cloud', label: 'Anthropic', host: null },
      startedAt: '2026-04-02T10:00:00Z',
      finishedAt: null,
      problem: null,
      totalsCheck: null,
      unconfirmedFields: [],
      receipt: null,
      suggested: [],
      suggestedVat: [],
    };
    expect(dossierNeedsAutoAiRead(dossier({ fields: missing, aiRead: aiBase }))).toBe(false);
    expect(dossierNeedsAutoAiRead(dossier({ fields: missing, aiRead: { ...aiBase, status: 'done' } }))).toBe(
      false,
    );
    // A failed read (e.g. `not_yet` waiting for update) remains eligible to start when resumed.
    expect(
      dossierNeedsAutoAiRead(
        dossier({ fields: missing, aiRead: { ...aiBase, status: 'failed', problem: 'not_yet' } }),
      ),
    ).toBe(true);
  });
});

describe('dossierNeedsWaitingAiRead & waitingCategoryOf', () => {
  it('excludes files already rejected as unsupported while keeping stopped or failed reads eligible', () => {
    const missing = completeFields({ invoiceNumber: null });
    const aiBase: FinanceAiReadState = {
      status: 'failed',
      provider: 'local',
      model: 'qwen2.5-vl-7b',
      modelLabel: 'Qwen',
      where: { kind: 'local', label: 'Studio', host: 'http://10.100.0.12:11434/v1' },
      startedAt: '2026-04-02T10:00:00Z',
      finishedAt: '2026-04-02T10:01:00Z',
      problem: 'unsupported_file',
      totalsCheck: null,
      unconfirmedFields: [],
      receipt: null,
      suggested: [],
      suggestedVat: [],
    };
    expect(dossierNeedsWaitingAiRead(dossier({ fields: missing, aiRead: aiBase }))).toBe(false);
    expect(
      dossierNeedsWaitingAiRead(dossier({ fields: missing, aiRead: { ...aiBase, problem: 'stopped' } })),
    ).toBe(true);
    expect(dossierNeedsWaitingAiRead(dossier({ problem: 'no_text', extractorVersion: 'none-1' }))).toBe(true);
  });

  it('classifies waiting dossiers into disjoint unreadable, noSupplier and missingFields buckets', () => {
    const empty = emptyInvoiceFields();
    expect(waitingCategoryOf({ problem: 'no_text', fields: empty })).toBe('unreadable');
    expect(
      waitingCategoryOf({
        problem: null,
        fields: completeFields({ supplier: { ...empty.supplier, name: null }, invoiceNumber: null }),
      }),
    ).toBe('noSupplier');
    expect(
      waitingCategoryOf({
        problem: null,
        fields: completeFields({ invoiceNumber: null }),
      }),
    ).toBe('missingFields');
  });
});

describe('governingAdminIdsFromSources', () => {
  const A = 'fad_0000000000000000000000000a';
  const B = 'fad_0000000000000000000000000b';
  const C = 'fad_0000000000000000000000000c';

  it('uses the routed business alone once assigned', () => {
    expect(governingAdminIdsFromSources(A, [{ source: 'mail', sourceRef: { adminIds: [A, B, C] } }])).toEqual(
      [A],
    );
  });

  it('collects sorted unique businesses from shared mail sources and drops unknown sources', () => {
    expect(
      governingAdminIdsFromSources(null, [{ source: 'mail', sourceRef: { adminIds: [C, A, B, A] } }]),
    ).toEqual([A, B, C]);
    expect(
      governingAdminIdsFromSources(null, [
        { source: 'mail', sourceRef: { adminIds: [B, A] } },
        { source: 'mail', sourceRef: { adminIds: [C, B] } },
      ]),
    ).toEqual([A, B, C]);
    // Any mail source missing `adminIds` refuses consent for the whole unrouted dossier.
    expect(
      governingAdminIdsFromSources(null, [
        { source: 'mail', sourceRef: { adminIds: [A, B] } },
        { source: 'mail', sourceRef: {} },
      ]),
    ).toEqual([]);
    expect(governingAdminIdsFromSources(null, [{ source: 'mail', sourceRef: { adminIds: [] } }])).toEqual([]);
  });

  it('prefers non-dropped dossier uploads and ignores import-purpose or dropped sources', () => {
    expect(
      governingAdminIdsFromSources(null, [
        { source: 'upload', sourceRef: { purpose: 'dossier', administrationId: B } },
      ]),
    ).toEqual([B]);
    expect(
      governingAdminIdsFromSources(null, [
        { source: 'upload', sourceRef: { purpose: 'dossier', administrationId: B, dropped: true } },
        { source: 'mail', sourceRef: { adminIds: [A, C] } },
      ]),
    ).toEqual([A, C]);
    expect(
      governingAdminIdsFromSources(null, [
        { source: 'upload', sourceRef: { purpose: 'import', administrationId: B } },
      ]),
    ).toEqual([]);
    expect(governingAdminIdsFromSources(null, [{ source: 'upload', sourceRef: {} }])).toEqual([]);
  });
});

describe('governingAdminIdsOn', () => {
  const A = 'fad_0000000000000000000000000a';
  const B = 'fad_0000000000000000000000000b';
  const HOLDING = 'fad_00000000000000000000000hd';
  const shared = [{ source: 'mail', sourceRef: { adminIds: [A, B, HOLDING] } }];
  const admins = new Map([
    [A, { endedOn: null }],
    [B, { endedOn: null }],
    [HOLDING, { endedOn: '2025-06-30' }],
  ]);
  const unrouted = (issueDate: string | null) => ({ adminId: null, fields: { issueDate } });

  it('leaves out a business that stopped before the document’s known day', () => {
    expect(governingAdminIdsOn(unrouted('2026-02-10'), shared, admins)).toEqual([A, B]);
    expect(governingAdminIdsOn(unrouted('2025-06-30'), shared, admins)).toEqual([A, B, HOLDING].sort());
  });

  it('keeps a stopped business for an undated document: it may be its last invoice', () => {
    expect(governingAdminIdsOn(unrouted(null), shared, admins)).toEqual([A, B, HOLDING].sort());
    expect(
      governingAdminIdsOn(unrouted(null), [{ source: 'mail', sourceRef: { adminIds: [HOLDING] } }], admins),
    ).toEqual([HOLDING]);
  });

  it('keeps the routed business alone, a business it doesn’t know, and nobody when all stopped', () => {
    expect(governingAdminIdsOn({ adminId: HOLDING, fields: { issueDate: null } }, shared, admins)).toEqual([
      HOLDING,
    ]);
    expect(
      governingAdminIdsOn(unrouted('2026-02-10'), shared, new Map([[HOLDING, { endedOn: '2025-06-30' }]])),
    ).toEqual([A, B]);
    expect(
      governingAdminIdsOn(
        unrouted('2026-02-10'),
        [{ source: 'mail', sourceRef: { adminIds: [HOLDING] } }],
        admins,
      ),
    ).toEqual([]);
  });
});

describe('governing businesses of a shared mail folder today', () => {
  const A = 'fad_0000000000000000000000000a';
  const B = 'fad_0000000000000000000000000b';
  const C = 'fad_0000000000000000000000000c';
  const read = { connectionId: 'con_gmail', folderId: 'Label_invoices' };
  const came = [
    { source: 'mail', sourceRef: { mailSourceId: 'fml_shared', ...read, adminIds: [A, B] } },
    { source: 'mail', sourceRef: { mailSourceId: 'fml_gone', ...read, adminIds: [B] } },
  ];
  const folders = (adminIds: string[], where = read) => new Map([['fml_shared', { ...where, adminIds }]]);
  const admins = new Map([
    [A, { endedOn: null }],
    [B, { endedOn: null }],
    [C, { endedOn: '2025-06-30' }],
  ]);
  const unrouted = (issueDate: string | null) => ({ adminId: null, fields: { issueDate } });

  it('counts a business added to the folder after the document came in, as routing does', () => {
    const today = withFolderBusinesses(came, folders([A, B, C]));
    expect(today[0]?.sourceRef.adminIds).toEqual([A, B, C]);
    // A folder Finance no longer reads keeps the list the document came in with.
    expect(today[1]?.sourceRef.adminIds).toEqual([B]);
    expect(governingAdminIdsOn(unrouted('2025-03-01'), today, admins)).toEqual([A, B, C]);
  });

  it('keeps the list a document came in with once its mail source reads another folder or mailbox', () => {
    for (const elsewhere of [
      { ...read, folderId: 'Label_other' },
      { ...read, connectionId: 'con_outlook' },
    ]) {
      const today = withFolderBusinesses(came, folders([A], elsewhere));
      expect(today[0]?.sourceRef.adminIds).toEqual([A, B]);
      expect(governingAdminIdsOn(unrouted('2026-02-10'), today, admins)).toEqual([A, B]);
    }
    // Mail stored without saying which folder it came from can't be matched to the folder now.
    const unsaid = [{ source: 'mail', sourceRef: { mailSourceId: 'fml_shared', adminIds: [A, B] } }];
    expect(withFolderBusinesses(unsaid, folders([A]))[0]?.sourceRef.adminIds).toEqual([A, B]);
  });

  it('still leaves out a business added to the folder that stopped before the document’s day', () => {
    const today = withFolderBusinesses(came, folders([A, B, C]));
    expect(governingAdminIdsOn(unrouted('2026-02-10'), today, admins)).toEqual([A, B]);
  });

  it('leaves uploads and mail without a folder as they came', () => {
    const upload = {
      source: 'upload',
      sourceRef: { administrationId: A, mailSourceId: 'fml_shared', ...read },
    };
    const noFolder = { source: 'mail', sourceRef: { adminIds: [B] } };
    expect(withFolderBusinesses([upload, noFolder], folders([C]))).toEqual([upload, noFolder]);
  });
});

describe('settingAllowsRead', () => {
  const route: FinanceAiModelWhere = { kind: 'local', label: 'Studio', host: 'http://10.100.0.12:11434/v1' };
  const read = { provider: 'local', model: 'qwen2.5-vl-7b', route } as const;
  const on: FinanceAiReadingSetting = {
    enabled: true,
    provider: 'local',
    model: 'qwen2.5-vl-7b',
    where: route,
  };

  it('allows a read only with AI reading on, the read’s provider and model, and the place it goes', () => {
    expect(settingAllowsRead(on, read)).toBe(true);
    expect(settingAllowsRead({ ...on, enabled: false }, read)).toBe(false);
    expect(settingAllowsRead({ ...on, model: 'llava' }, read)).toBe(false);
    expect(settingAllowsRead({ ...on, provider: 'claude' }, read)).toBe(false);
    expect(settingAllowsRead({ ...on, where: { ...route, host: 'http://10.100.0.13:11434/v1' } }, read)).toBe(
      false,
    );
    expect(settingAllowsRead(on, { ...read, route: null })).toBe(false);
    expect(settingAllowsRead(null, read)).toBe(false);
  });
});

describe('readStillWanted', () => {
  const startedAt = new Date('2026-04-02T10:00:00Z');
  const read = { startedAt };
  const reading: FinanceAiReadState = {
    status: 'reading',
    provider: 'local',
    model: 'qwen2.5-vl-7b',
    modelLabel: 'Qwen',
    where: { kind: 'local', label: 'Studio', host: 'http://10.100.0.12:11434/v1' },
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    problem: null,
    totalsCheck: null,
    unconfirmedFields: [],
    receipt: null,
  };
  const later = new Date('2026-04-02T10:05:00Z');

  it('goes on while the dossier is unchanged or still waits, and stops a read Finance asked for once filled in', () => {
    const missing = completeFields({ invoiceNumber: null });
    expect(readStillWanted(read, dossier({ aiRead: reading, updatedAt: startedAt }))).toBe(true);
    expect(readStillWanted(read, dossier({ aiRead: reading, fields: missing, updatedAt: later }))).toBe(true);
    expect(readStillWanted(read, dossier({ aiRead: reading, updatedAt: later }))).toBe(false);
  });

  it('keeps the owner’s own ask whatever changed on the document meanwhile', () => {
    const owners = { ...reading, askedByOwner: true };
    expect(readAskedByOwner(read, dossier({ aiRead: owners }))).toBe(true);
    expect(readStillWanted(read, dossier({ aiRead: owners, updatedAt: later }))).toBe(true);
    // Routed and with a credit note linked, as the owner filled it in: still theirs to have read.
    expect(
      readStillWanted(
        read,
        dossier({
          aiRead: owners,
          adminId: 'fad_0000000000000000000000000b',
          relatedDossierId: 'fds_00000000000000000000000009',
          evidence: {
            invoiceNumber: { source: 'person', documentId: null, page: null, path: null, text: null },
          },
          updatedAt: later,
        }),
      ),
    ).toBe(true);
  });

  it('holds only the read the owner asked for, not a later one Finance asked for', () => {
    const earlier = { ...reading, askedByOwner: true, startedAt: '2026-04-02T09:00:00.000Z' };
    expect(readAskedByOwner(read, dossier({ aiRead: earlier }))).toBe(false);
    expect(readStillWanted(read, dossier({ aiRead: earlier, updatedAt: later }))).toBe(false);
  });
});

describe('evaluateAiConsent', () => {
  const A = 'fad_0000000000000000000000000a';
  const B = 'fad_0000000000000000000000000b';
  const C = 'fad_0000000000000000000000000c';
  const localRoute: FinanceAiModelWhere = {
    kind: 'local',
    label: 'Studio Ollama',
    host: 'http://10.100.0.12:11434/v1',
    id: 'http://10.100.0.12:11434/v1',
  };
  const otherLocalRoute: FinanceAiModelWhere = {
    kind: 'local',
    label: 'Backup Ollama',
    host: 'http://10.100.0.99:11434/v1',
    id: 'http://10.100.0.99:11434/v1',
  };
  const cloudRoute: FinanceAiModelWhere = {
    kind: 'cloud',
    label: 'Anthropic',
    host: null,
    id: 'cloud:Anthropic',
  };
  const on = (
    provider: 'local' | 'claude' | 'codex' = 'local',
    model = 'qwen2.5-vl-7b',
    where: FinanceAiModelWhere | null = localRoute,
  ): FinanceAiReadingSetting => ({ enabled: true, provider, model, where });
  const off: FinanceAiReadingSetting = { enabled: false, provider: null, model: null, where: null };

  const mapOf = (entries: Array<[string, FinanceAiReadingSetting | null]>) =>
    new Map(entries.map(([id, aiReading]) => [id, { id, aiReading }]));

  it('returns no_source when no business governs', () => {
    expect(evaluateAiConsent([], mapOf([[A, on()]]))).toEqual({ kind: 'no_source' });
  });

  it('consents for a single or shared source only when every business is on with the same provider, model and route', () => {
    expect(evaluateAiConsent([A], mapOf([[A, on()]]))).toMatchObject({
      kind: 'consented',
      adminIds: [A],
      anchorAdminId: A,
      provider: 'local',
      model: 'qwen2.5-vl-7b',
    });
    expect(
      evaluateAiConsent(
        [A, B, C],
        mapOf([
          [A, on()],
          [B, on()],
          [C, on()],
        ]),
      ),
    ).toMatchObject({
      kind: 'consented',
      adminIds: [A, B, C],
      anchorAdminId: A,
      provider: 'local',
      model: 'qwen2.5-vl-7b',
    });
  });

  it('reports which governing businesses have AI reading off', () => {
    expect(
      evaluateAiConsent(
        [A, B, C],
        mapOf([
          [A, on()],
          [B, off],
          [C, on()],
        ]),
      ),
    ).toEqual({
      kind: 'off',
      adminIds: [A, B, C],
      offAdminIds: [B],
      onAdminIds: [A, C],
    });
    expect(
      evaluateAiConsent(
        [A, B],
        mapOf([
          [A, off],
          [B, null],
        ]),
      ),
    ).toEqual({
      kind: 'off',
      adminIds: [A, B],
      offAdminIds: [A, B],
      onAdminIds: [],
    });
    // Missing business row counts as off, never silently skipped.
    expect(evaluateAiConsent([A, B], mapOf([[A, on()]]))).toEqual({
      kind: 'off',
      adminIds: [A, B],
      offAdminIds: [B],
      onAdminIds: [A],
    });
  });

  it('returns differs when businesses disagree on provider, model or route', () => {
    // Different model
    expect(
      evaluateAiConsent(
        [A, B],
        mapOf([
          [A, on('local', 'qwen2.5-vl-7b', localRoute)],
          [B, on('local', 'qwen2.5-vl-32b', localRoute)],
        ]),
      ),
    ).toEqual({ kind: 'differs', adminIds: [A, B] });

    // Different provider
    expect(
      evaluateAiConsent(
        [A, B],
        mapOf([
          [A, on('local', 'qwen2.5-vl-7b', localRoute)],
          [B, on('claude', 'sonnet', cloudRoute)],
        ]),
      ),
    ).toEqual({ kind: 'differs', adminIds: [A, B] });

    // Same provider and model, different consented route
    expect(
      evaluateAiConsent(
        [A, B],
        mapOf([
          [A, on('local', 'qwen2.5-vl-7b', localRoute)],
          [B, on('local', 'qwen2.5-vl-7b', otherLocalRoute)],
        ]),
      ),
    ).toEqual({ kind: 'differs', adminIds: [A, B] });

    // One business has no consented `where` yet -> differs (sameAiRoute false)
    expect(
      evaluateAiConsent(
        [A, B],
        mapOf([
          [A, on('local', 'qwen2.5-vl-7b', localRoute)],
          [B, on('local', 'qwen2.5-vl-7b', null)],
        ]),
      ),
    ).toEqual({ kind: 'differs', adminIds: [A, B] });
  });
});
