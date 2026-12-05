/**
 * Mail stored before the update that taught Finance deeds and minutes, judged again once (docs/architecture/finance.md,
 * "Mail intake"): from the inbox, an untouched deed waiting as an invoice is put aside through the pipeline, signed by
 * Finance; one the owner changed before, a real invoice that names a deed and a deed from the owner's own label stay. The
 * owner's *Reopen* brings it back, and the pass doesn't run again. Needs Postgres: it reads the box's dossiers, their
 * pages and sources and the audit log, and writes through the commit pipeline.
 */

import { randomBytes } from 'node:crypto';
import { newId } from '@whombat/core';
import { emptyInvoiceFields, MAIL_FOLDER_INBOX } from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  events,
  financeDocumentPages,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeMilestones,
  principals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { vatFilingKit } from '../../test/finance-vat-filing';
import { useTestServer } from '../../test/harness';
import { leftAloneMilestoneKey, putAsideAfterUpdate } from './aside-after-update';
import { financeActOnDossier } from './commands';

const t = useTestServer({ seed: true });
const kit = vatFilingKit(t);
const db = () => t.services.db;
let seq = 0;

beforeAll(async () => {
  await kit.init();
  await t.services.background.settle();
});

/** What Finance read from a deed: a date and the notary's costs, enough to have passed as an invoice before. */
const deedFields = {
  ...emptyInvoiceFields(),
  documentType: 'invoice' as const,
  issueDate: '2026-04-07',
  totalGross: 125000,
};

const deedPages = [
  'AFSCHRIFT\nAKTE VAN FUSIE\nHeden, zeven april tweeduizend zesentwintig, verschenen voor mij, notaris:',
  'De verkrijgende vennootschap neemt alle rechten en plichten over.',
  'Artikel 4\nDe kosten van deze akte komen voor rekening van de verkrijgende vennootschap.',
  'Bijlage',
  'Bijlage',
  'Bijlage',
  'De notaris zendt voor deze akte een factuur.',
];

/** A dossier stored from mail before the update, waiting in no business as Finance read it then. */
async function mailed(o: { folderId: string; pages: string[]; fields?: typeof deedFields }): Promise<string> {
  seq += 1;
  const now = new Date();
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 16,
      mediaType: 'application/pdf',
      originalName: `scan-${seq}.pdf`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'mail',
      receivedAt: now,
      textExtracted: true,
      createdAt: now,
      updatedAt: now,
    });
  await db()
    .insert(financeDocumentSources)
    .values({
      burrowId: TEST_BURROW_ID,
      documentId,
      source: 'mail',
      sourceRef: {
        provider: 'google',
        folderId: o.folderId,
        messageId: `m-aside-${seq}`,
        sender: 'notaris@example.com',
        adminIds: [],
      },
      seenAt: now,
    });
  await db()
    .insert(financeDocumentPages)
    .values(
      o.pages.map((text, i) => ({ burrowId: TEST_BURROW_ID, documentId, page: i + 1, text, createdAt: now })),
    );
  const id = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: null,
      kind: 'purchase_invoice',
      status: 'needs_review',
      fields: o.fields ?? deedFields,
      routing: { decision: 'ask', rule: null, reason: 'no_evidence', candidates: [], evidence: [] },
      extractorVersion: 'pdf-text-8',
      checks: [],
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
  await db()
    .insert(financeDossierDocuments)
    .values({ burrowId: TEST_BURROW_ID, dossierId: id, documentId, role: 'pdf', createdAt: now });
  return id;
}

const dossier = async (id: string) =>
  (await db().select().from(financeDossiers).where(eq(financeDossiers.id, id)))[0];

const act = async (id: string, action: 'not_invoice' | 'reopen') => {
  const row = await dossier(id);
  const res = await t.commit(IDS.mara, financeActOnDossier, {
    dossierId: id,
    act: { action, expectedVersion: row?.version ?? 0 },
  });
  expect(res.status).toBe('ok');
};

/** The update arrives: the box's documents weren't judged by these rules yet, and the pass runs. */
async function update(): Promise<number> {
  await db()
    .delete(financeMilestones)
    .where(eq(financeMilestones.key, leftAloneMilestoneKey(TEST_BURROW_ID)));
  const scheduled = await putAsideAfterUpdate(t.services, TEST_BURROW_ID);
  await t.services.background.settle();
  return scheduled;
}

describe('mail judged again after the update', () => {
  it('puts aside an untouched deed from the inbox, and leaves what someone touched, a real invoice and a label alone', async () => {
    const deed = await mailed({ folderId: MAIL_FOLDER_INBOX, pages: deedPages });
    // The owner said it isn't an invoice and then brought it back: it is theirs now.
    const touched = await mailed({ folderId: MAIL_FOLDER_INBOX, pages: deedPages });
    await act(touched, 'not_invoice');
    await act(touched, 'reopen');
    const invoice = await mailed({
      folderId: MAIL_FOLDER_INBOX,
      pages: [
        'Notariskantoor Voorbeeld\nFactuur 2026-0451\nAkte van levering, Kerkstraat 1\nTotaal € 1.512,50',
      ],
      fields: { ...deedFields, invoiceNumber: '2026-0451', totalVat: 26250 } as typeof deedFields,
    });
    const labelled = await mailed({ folderId: 'Label_7', pages: deedPages });

    expect(await update()).toBe(1);

    const aside = await dossier(deed);
    expect(aside).toMatchObject({ status: 'not_invoice', kind: 'other', adminId: null, routing: null });
    expect(aside?.setAsideAt).not.toBeNull();
    expect(aside?.privateAt).toBeNull();
    for (const id of [touched, invoice, labelled]) {
      const row = await dossier(id);
      expect(row?.status, id).not.toBe('not_invoice');
      expect(row?.setAsideAt, id).toBeNull();
    }
    // Signed by Finance, never as the owner.
    const signed = await db()
      .select({ payload: events.payload, kind: principals.kind })
      .from(events)
      .innerJoin(principals, eq(principals.id, events.actorId))
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'finance.dossier_changed')));
    const ofDeed = signed.filter((e) => e.payload.dossierId === deed);
    expect(ofDeed.map((e) => e.kind)).toEqual(['system']);

    // Once: the owner's reopen brings it back, and the next start leaves it so.
    await act(deed, 'reopen');
    expect((await dossier(deed))?.setAsideAt).toBeNull();
    expect(await putAsideAfterUpdate(t.services, TEST_BURROW_ID)).toBe(0);
    await t.services.background.settle();
    expect((await dossier(deed))?.status).not.toBe('not_invoice');
  });
});
