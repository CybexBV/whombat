/**
 * Booking one invoice teaches the supplier's other waiting untouched rule-made suspense drafts:
 * - three waiting rule drafts of one supplier on suspense; booking one on an account redrafts the other two onto
 *   that account and the VAT the rules allow;
 * - a draft already on a real account (including one with a totals-differ suspense line), a draft the owner edited,
 *   one the assistant made, another supplier's draft, and a draft in another business all stay untouched;
 * - VAT rules still apply to redrafted drafts (foreign supplier stays `review`, a Dutch invoice keeps its own rate, KOR
 *   keeps gross drafting without storing `none` as `defaultVatCode`);
 * - *Book all* of several drafts of one supplier leaves real-account drafts intact and leaves no stale draft;
 * - an already-learned supplier's waiting suspense drafts are redrafted on the next approval (even when defaults don't
 *   change) and by the once-only catch-up (`redraftForLearnedDefaultsOnce`) at startup or when Finance turns on.
 * Needs Postgres: tests `afterPosting`, `learnDefaults`, `redraftForLearnedDefaults`, `redraftForLearnedDefaultsOnce`
 * and *Book all* through the real commit pipeline and journal triggers.
 */
import type { ProposalLine } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeCounterparties, financeMilestones, financeProposals } from '../../db/schema/index';
import { IDS } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeApproveProposal, financeCreateProposal, financeUpdateProposal } from '../commands/booking';
import { financeSetEnabled } from '../commands/settings';
import {
  financeRedraftForLearnedDefaults,
  learnedDraftsMilestoneKey,
  redraftForLearnedDefaultsOnce,
} from './learned-update-redraft';

const t = useTestServer({ seed: true });
const kit = financeVatKit(t);
const { db, key, apiCall, adminBody, seedParty, seedDossier, draftForDossier, pendingDraftOf } = kit;

beforeAll(() => kit.init());

async function business(name: string, over: Parameters<typeof adminBody>[1] = {}) {
  const made = await apiCall('finance.administrationsCreate', {
    body: adminBody(name, {
      vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'standard' }],
      ...over,
    }),
  });
  return made.administration.id as string;
}

/** Moves the main (suspense or cost) line of a draft onto `accountCode` with `vatCode`, dropping any placeholder. */
function movedLines(
  lines: readonly ProposalLine[],
  fromCode: string,
  accountCode: string,
  vatCode: ProposalLine['vatCode'],
): ProposalLine[] {
  return lines.map((l) => {
    if (l.accountCode === fromCode) {
      const { placeholder: _, ...rest } = l;
      return { ...rest, accountCode, vatCode };
    }
    if (l.vatCode === 'review') return { ...l, vatCode };
    return l;
  });
}

describe('one booking teaches the supplier’s waiting drafts', () => {
  it('redrafts untouched rule drafts of the same supplier onto the learned account and VAT while sparing edited, assistant, other-supplier and other-business drafts', async () => {
    const adminA = await business('LearnA');
    const adminB = await business('LearnB');
    const supplier = await seedParty(adminA, 'Voorbeeld Energie B.V.', {
      country: 'NL',
      vatId: 'NL001122334B01',
    });
    const otherSupplier = await seedParty(adminA, 'Voorbeeld Water B.V.', {
      country: 'NL',
      vatId: 'NL009988776B01',
    });

    const d1 = await seedDossier({
      adminId: adminA,
      counterpartyId: supplier,
      issueDate: '2026-03-01',
      invoiceNumber: 'EN-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Energie B.V.',
      supplierVatId: 'NL001122334B01',
    });
    const d2 = await seedDossier({
      adminId: adminA,
      counterpartyId: supplier,
      issueDate: '2026-03-05',
      invoiceNumber: 'EN-2',
      net: 20000,
      vat: 4200,
      vatRate: '21',
      supplierName: 'Voorbeeld Energie B.V.',
      supplierVatId: 'NL001122334B01',
    });
    const d3 = await seedDossier({
      adminId: adminA,
      counterpartyId: supplier,
      issueDate: '2026-03-10',
      invoiceNumber: 'EN-3',
      net: 15000,
      vat: 3150,
      vatRate: '21',
      supplierName: 'Voorbeeld Energie B.V.',
      supplierVatId: 'NL001122334B01',
    });
    const dEdited = await seedDossier({
      adminId: adminA,
      counterpartyId: supplier,
      issueDate: '2026-03-12',
      invoiceNumber: 'EN-4',
      net: 5000,
      vat: 1050,
      vatRate: '21',
      supplierName: 'Voorbeeld Energie B.V.',
      supplierVatId: 'NL001122334B01',
    });
    const dAssistant = await seedDossier({
      adminId: adminA,
      counterpartyId: supplier,
      issueDate: '2026-03-13',
      invoiceNumber: 'EN-5',
      net: 6000,
      vat: 1260,
      vatRate: '21',
      supplierName: 'Voorbeeld Energie B.V.',
      supplierVatId: 'NL001122334B01',
    });
    const dOtherSupplier = await seedDossier({
      adminId: adminA,
      counterpartyId: otherSupplier,
      issueDate: '2026-03-14',
      invoiceNumber: 'WA-1',
      net: 8000,
      vat: 1680,
      vatRate: '21',
      supplierName: 'Voorbeeld Water B.V.',
      supplierVatId: 'NL009988776B01',
    });
    const dOtherAdmin = await seedDossier({
      adminId: adminB,
      counterpartyId: supplier,
      issueDate: '2026-03-15',
      invoiceNumber: 'EN-B1',
      net: 9000,
      vat: 1890,
      vatRate: '21',
      supplierName: 'Voorbeeld Energie B.V.',
      supplierVatId: 'NL001122334B01',
    });

    const p1 = await draftForDossier(d1);
    const p2Before = await draftForDossier(d2);
    const p3Before = await draftForDossier(d3);
    const pEditedBefore = await draftForDossier(dEdited);
    const pOtherSupplierBefore = await draftForDossier(dOtherSupplier);
    const pOtherAdminBefore = await draftForDossier(dOtherAdmin);

    // Every initial rule draft landed on suspense with a placeholder.
    for (const p of [p1, p2Before, p3Before, pOtherSupplierBefore, pOtherAdminBefore]) {
      expect(p.madeBy).toBe('rule');
      expect(p.lines.some((l) => l.accountCode === '1990' && l.placeholder)).toBe(true);
    }

    // The owner edited one draft onto 4300.
    const editedRes = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pEditedBefore.id,
      expectedVersion: pEditedBefore.version,
      lines: movedLines(pEditedBefore.lines, '1990', '4300', 'nl_high'),
    });
    expect(editedRes.status).toBe('ok');

    // The assistant made a draft of its own for dAssistant.
    const assistantRes = await t.commit(
      IDS.dusty,
      financeCreateProposal,
      {
        administrationId: adminA,
        dossierId: dAssistant,
        kind: 'purchase',
        entryDate: '2026-03-13',
        description: 'Assistant draft',
        counterpartyId: supplier,
        invoiceNumber: 'EN-5',
        lines: [
          {
            accountCode: '4300',
            debit: 6000,
            credit: 0,
            description: 'Assistant line',
            vatCode: 'nl_high',
            vatRate: '21',
            vatBase: 6000,
            sourceCurrency: null,
            sourceAmount: null,
            fxRate: null,
            fxSource: null,
            counterpartyId: null,
            itemRef: null,
            documentId: null,
            bankLineId: null,
          },
          {
            accountCode: '1520',
            debit: 1260,
            credit: 0,
            description: 'VAT',
            vatCode: 'nl_high',
            vatRate: '21',
            vatBase: 6000,
            sourceCurrency: null,
            sourceAmount: null,
            fxRate: null,
            fxSource: null,
            counterpartyId: null,
            itemRef: null,
            documentId: null,
            bankLineId: null,
          },
          {
            accountCode: '1600',
            debit: 0,
            credit: 7260,
            description: 'Payable',
            vatCode: null,
            vatRate: null,
            vatBase: null,
            sourceCurrency: null,
            sourceAmount: null,
            fxRate: null,
            fxSource: null,
            counterpartyId: supplier,
            itemRef: `${supplier}:EN5`,
            documentId: null,
            bankLineId: null,
          },
        ],
      },
      { onBehalfOf: { principalId: IDS.mara } },
    );
    expect(assistantRes.status).toBe('ok');
    if (assistantRes.status !== 'ok') throw new Error('assistant draft failed');
    const pAssistantBefore = assistantRes.result;

    // Owner moves p1 onto 4220 (nl_high) and books it.
    const moved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: p1.id,
      expectedVersion: p1.version,
      lines: movedLines(p1.lines, '1990', '4220', 'nl_high'),
    });
    expect(moved.status).toBe('ok');
    if (moved.status !== 'ok') throw new Error('move failed');
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: p1.id,
      expectedVersion: moved.result.version,
      idempotencyKey: key(),
    });
    expect(approved.status).toBe('ok');

    // The supplier learned 4220 and nl_high in adminA.
    const [party] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, supplier));
    expect(party?.defaultAccountCode[adminA]).toBe('4220');
    expect(party?.defaultVatCode[adminA]).toBe('nl_high');

    // Both untouched waiting rule drafts of that supplier in adminA are redrafted onto 4220 with nl_high.
    for (const [dossierId, old] of [
      [d2, p2Before],
      [d3, p3Before],
    ] as const) {
      const next = await pendingDraftOf(dossierId);
      expect(next).not.toBeNull();
      expect(next?.id).not.toBe(old.id);
      expect(next?.madeBy).toBe('rule');
      expect(next?.edited).toBe(false);
      expect(next?.version).toBe(1);
      const costLine = next?.lines.find((l) => l.accountCode === '4220');
      expect(costLine).toBeDefined();
      expect(costLine?.vatCode).toBe('nl_high');
      expect(costLine?.placeholder).toBeFalsy();
      expect(next?.lines.some((l) => l.accountCode === '1990')).toBe(false);
      const [oldRow] = await db()
        .select({ status: financeProposals.status })
        .from(financeProposals)
        .where(eq(financeProposals.id, old.id));
      expect(oldRow?.status).toBe('superseded');
    }

    // Edited, assistant-made, other-supplier and other-business drafts all stayed untouched.
    const pEditedAfter = await pendingDraftOf(dEdited);
    expect(pEditedAfter?.id).toBe(pEditedBefore.id);
    expect(pEditedAfter?.lines.some((l) => l.accountCode === '4300')).toBe(true);

    const pAssistantAfter = await pendingDraftOf(dAssistant);
    expect(pAssistantAfter?.id).toBe(pAssistantBefore.id);
    expect(pAssistantAfter?.madeBy).toBe('assistant');

    const pOtherSupplierAfter = await pendingDraftOf(dOtherSupplier);
    expect(pOtherSupplierAfter?.id).toBe(pOtherSupplierBefore.id);
    expect(pOtherSupplierAfter?.lines.some((l) => l.accountCode === '1990' && l.placeholder)).toBe(true);

    const pOtherAdminAfter = await pendingDraftOf(dOtherAdmin);
    expect(pOtherAdminAfter?.id).toBe(pOtherAdminBefore.id);
    expect(pOtherAdminAfter?.lines.some((l) => l.accountCode === '1990' && l.placeholder)).toBe(true);

    // Book all of the two newly-redrafted drafts succeeds and leaves no stale draft.
    const p2Next = await pendingDraftOf(d2);
    const p3Next = await pendingDraftOf(d3);
    if (!p2Next || !p3Next) throw new Error('expected redrafted drafts');
    const pressId = `press_${key().slice(0, 12)}`;
    for (const draft of [p2Next, p3Next]) {
      const res = await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: draft.id,
        expectedVersion: draft.version,
        idempotencyKey: key(),
        bookAll: { pressId },
      });
      expect(res.status).toBe('ok');
    }
    expect(await pendingDraftOf(d2)).toBeNull();
    expect(await pendingDraftOf(d3)).toBeNull();
  });

  it('keeps all VAT rules on redrafted drafts (foreign supplier, disagreeing rate, KOR gross)', async () => {
    const adminStd = await business('VatRulesStd');
    const foreign = await seedParty(adminStd, 'Voorbeeld Belgie N.V.', {
      country: 'BE',
      vatId: 'BE0123456789',
    });
    const f1 = await seedDossier({
      adminId: adminStd,
      counterpartyId: foreign,
      issueDate: '2026-04-01',
      invoiceNumber: 'BE-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Belgie N.V.',
      supplierVatId: 'BE0123456789',
    });
    const f2 = await seedDossier({
      adminId: adminStd,
      counterpartyId: foreign,
      issueDate: '2026-04-02',
      invoiceNumber: 'BE-2',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Belgie N.V.',
      supplierVatId: 'BE0123456789',
    });
    const pf1 = await draftForDossier(f1);
    await draftForDossier(f2);
    const movedF1 = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pf1.id,
      expectedVersion: pf1.version,
      lines: movedLines(pf1.lines, '1990', '4220', 'nl_high'),
    });
    if (movedF1.status !== 'ok') throw new Error('move foreign failed');
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pf1.id,
      expectedVersion: movedF1.result.version,
      idempotencyKey: key(),
    });
    // Foreign supplier gets the learned account 4220 (no placeholder), yet keeps `review` for VAT.
    const pf2After = await pendingDraftOf(f2);
    const f2Line = pf2After?.lines.find((l) => l.accountCode === '4220');
    expect(f2Line).toBeDefined();
    expect(f2Line?.placeholder).toBeFalsy();
    expect(f2Line?.vatCode).toBe('review');

    // Dutch supplier: an invoice at 9% keeps its own rate when learned VAT is 21% (`nl_high`).
    const dutch = await seedParty(adminStd, 'Voorbeeld Mixed B.V.', {
      country: 'NL',
      vatId: 'NL001122335B01',
    });
    const m1 = await seedDossier({
      adminId: adminStd,
      counterpartyId: dutch,
      issueDate: '2026-04-03',
      invoiceNumber: 'MX-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Mixed B.V.',
      supplierVatId: 'NL001122335B01',
    });
    const m2 = await seedDossier({
      adminId: adminStd,
      counterpartyId: dutch,
      issueDate: '2026-04-04',
      invoiceNumber: 'MX-2',
      net: 10000,
      vat: 900,
      vatRate: '9',
      supplierName: 'Voorbeeld Mixed B.V.',
      supplierVatId: 'NL001122335B01',
    });
    const pm1 = await draftForDossier(m1);
    await draftForDossier(m2);
    const movedM1 = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pm1.id,
      expectedVersion: pm1.version,
      lines: movedLines(pm1.lines, '1990', '4220', 'nl_high'),
    });
    if (movedM1.status !== 'ok') throw new Error('move mixed failed');
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pm1.id,
      expectedVersion: movedM1.result.version,
      idempotencyKey: key(),
    });
    const pm2After = await pendingDraftOf(m2);
    const m2Line = pm2After?.lines.find((l) => l.accountCode === '4220');
    expect(m2Line).toBeDefined();
    expect(m2Line?.placeholder).toBeFalsy();
    expect(m2Line?.vatCode).toBe('nl_low');

    // KOR business: waiting gross draft moves onto 4220 with `none` and `defaultVatCode` is not set to `none`.
    const adminKor = await business('VatRulesKor', {
      formKind: 'eenmanszaak',
      legalForm: 'Eenmanszaak',
      vatFiling: 'kor',
      vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }],
    });
    const korSup = await seedParty(adminKor, 'Voorbeeld Papier B.V.', {
      country: 'NL',
      vatId: 'NL001122336B01',
    });
    const k1 = await seedDossier({
      adminId: adminKor,
      counterpartyId: korSup,
      issueDate: '2026-04-05',
      invoiceNumber: 'KR-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Papier B.V.',
      supplierVatId: 'NL001122336B01',
    });
    const k2 = await seedDossier({
      adminId: adminKor,
      counterpartyId: korSup,
      issueDate: '2026-04-06',
      invoiceNumber: 'KR-2',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Papier B.V.',
      supplierVatId: 'NL001122336B01',
    });
    const pk1 = await draftForDossier(k1);
    await draftForDossier(k2);
    const movedK1 = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pk1.id,
      expectedVersion: pk1.version,
      lines: movedLines(pk1.lines, '1990', '4220', 'none'),
    });
    if (movedK1.status !== 'ok') throw new Error('move kor failed');
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pk1.id,
      expectedVersion: movedK1.result.version,
      idempotencyKey: key(),
    });
    const pk2After = await pendingDraftOf(k2);
    const k2Line = pk2After?.lines.find((l) => l.accountCode === '4220');
    expect(k2Line).toBeDefined();
    expect(k2Line?.debit).toBe(12100);
    expect(k2Line?.vatCode).toBe('none');
    const [korParty] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, korSup));
    expect(korParty?.defaultAccountCode[adminKor]).toBe('4220');
    expect(korParty?.defaultVatCode[adminKor]).toBeUndefined();
  });

  it('keeps real-account drafts intact during Book all while moving waiting suspense drafts onto the learned account', async () => {
    const adminId = await business('BookAllSame');
    // Supplier has a known account 4220 but no learned VAT code yet: approving draft 1 teaches `nl_high`,
    // while drafts 2 and 3 already have identical lines from their 21% invoice rate and must not be superseded.
    const supplier = await seedParty(adminId, 'Voorbeeld Hosting B.V.', {
      country: 'NL',
      vatId: 'NL001122337B01',
      accountCode: '4220',
    });
    const ids = await Promise.all(
      [1, 2, 3].map((n) =>
        seedDossier({
          adminId,
          counterpartyId: supplier,
          issueDate: `2026-05-0${n}`,
          invoiceNumber: `HS-${n}`,
          net: 10000,
          vat: 2100,
          vatRate: '21',
          supplierName: 'Voorbeeld Hosting B.V.',
          supplierVatId: 'NL001122337B01',
        }),
      ),
    );
    const [id0, id1, id2] = ids;
    expect(id0 && id1 && id2).toBeTruthy();
    const drafts = await Promise.all(ids.map((id) => draftForDossier(id)));
    const [d0, d1, d2] = drafts;
    expect(d0 && d1 && d2).toBeTruthy();
    if (!id1 || !id2 || !d0 || !d1 || !d2) return;
    const pressId = `press_${key().slice(0, 12)}`;
    // Approve draft 1 via Book all: defaultVatCode changes to nl_high, yet drafts 2 and 3 keep their ids/versions.
    const first = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: d0.id,
      expectedVersion: d0.version,
      idempotencyKey: key(),
      bookAll: { pressId },
    });
    expect(first.status).toBe('ok');
    expect((await pendingDraftOf(id1))?.id).toBe(d1.id);
    expect((await pendingDraftOf(id2))?.id).toBe(d2.id);

    // Approving drafts 2 and 3 via the same Book all press succeeds cleanly and leaves no pending drafts.
    for (const draft of drafts.slice(1)) {
      const res = await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: draft.id,
        expectedVersion: draft.version,
        idempotencyKey: key(),
        bookAll: { pressId },
      });
      expect(res.status).toBe('ok');
    }
    for (const id of ids) expect(await pendingDraftOf(id)).toBeNull();

    // A waiting untouched rule draft already on a real account (4100) stays on 4100 when another invoice of the same
    // supplier is booked on a different account (4220), even if the 4100 draft has a totals-differ suspense line,
    // while an untouched suspense placeholder draft of that same supplier moves onto 4220.
    const changed = await seedParty(adminId, 'Voorbeeld Telecom B.V.', {
      country: 'NL',
      vatId: 'NL001122338B01',
    });
    // Draft cSusp while the supplier still has no learned account, so its cost line lands on suspense (1990).
    const cSusp = await seedDossier({
      adminId,
      counterpartyId: changed,
      issueDate: '2026-05-09',
      invoiceNumber: 'TC-0',
      net: 4000,
      vat: 840,
      vatRate: '21',
      supplierName: 'Voorbeeld Telecom B.V.',
      supplierVatId: 'NL001122338B01',
    });
    const pcSuspBefore = await draftForDossier(cSusp);
    expect(pcSuspBefore.lines.some((l) => l.accountCode === '1990' && l.placeholder)).toBe(true);

    // Now give the supplier learned defaults 4100/nl_high and draft c1 and c2 onto 4100.
    await db()
      .update(financeCounterparties)
      .set({
        defaultAccountCode: { [adminId]: '4100' },
        defaultVatCode: { [adminId]: 'nl_high' },
      })
      .where(eq(financeCounterparties.id, changed));
    const c1 = await seedDossier({
      adminId,
      counterpartyId: changed,
      issueDate: '2026-05-10',
      invoiceNumber: 'TC-1',
      net: 5000,
      vat: 1050,
      vatRate: '21',
      supplierName: 'Voorbeeld Telecom B.V.',
      supplierVatId: 'NL001122338B01',
    });
    const c2 = await seedDossier({
      adminId,
      counterpartyId: changed,
      issueDate: '2026-05-11',
      invoiceNumber: 'TC-2',
      net: 5000,
      vat: 1050,
      vatRate: '21',
      supplierName: 'Voorbeeld Telecom B.V.',
      supplierVatId: 'NL001122338B01',
    });
    const pc1 = await draftForDossier(c1);
    const pc2 = await draftForDossier(c2);
    expect(pc2.lines.some((l) => l.accountCode === '4100')).toBe(true);

    const movedC1 = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pc1.id,
      expectedVersion: pc1.version,
      lines: movedLines(pc1.lines, '4100', '4220', 'nl_high'),
    });
    if (movedC1.status !== 'ok') throw new Error('move c1 failed');
    const batch2 = `press_${key().slice(0, 12)}`;
    const app1 = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pc1.id,
      expectedVersion: movedC1.result.version,
      idempotencyKey: key(),
      bookAll: { pressId: batch2 },
    });
    expect(app1.status).toBe('ok');

    // c2 was already on real account 4100: it stays untouched (same id and version) and Book all approves it cleanly.
    const pc2After = await pendingDraftOf(c2);
    expect(pc2After?.id).toBe(pc2.id);
    expect(pc2After?.version).toBe(pc2.version);
    expect(pc2After?.lines.some((l) => l.accountCode === '4100')).toBe(true);
    const app2 = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pc2.id,
      expectedVersion: pc2.version,
      idempotencyKey: key(),
      bookAll: { pressId: batch2 },
    });
    expect(app2.status).toBe('ok');

    // cSusp was on suspense (placeholder cost line): it moved onto 4220.
    const pcSuspAfter = await pendingDraftOf(cSusp);
    expect(pcSuspAfter?.id).not.toBe(pcSuspBefore.id);
    expect(pcSuspAfter?.lines.some((l) => l.accountCode === '4220' && !l.placeholder)).toBe(true);
    expect(pcSuspAfter?.lines.some((l) => l.accountCode === '1990')).toBe(false);
  });

  it('redrafts waiting suspense drafts of an already-learned supplier even when the approved booking does not change defaults', async () => {
    const adminId = await business('AlreadyLearned');
    const supplier = await seedParty(adminId, 'Voorbeeld Stroom B.V.', {
      country: 'NL',
      vatId: 'NL001122340B01',
    });

    // Older waiting draft made on suspense before the supplier learned an account.
    const dOldSusp = await seedDossier({
      adminId,
      counterpartyId: supplier,
      issueDate: '2026-06-01',
      invoiceNumber: 'ST-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Stroom B.V.',
      supplierVatId: 'NL001122340B01',
    });
    const pOldSusp = await draftForDossier(dOldSusp);
    expect(pOldSusp.lines.some((l) => l.accountCode === '1990' && l.placeholder)).toBe(true);

    // Supplier already learned 4220/nl_high (for example before this update), and a new invoice drafts on 4220/nl_high.
    await db()
      .update(financeCounterparties)
      .set({
        defaultAccountCode: { [adminId]: '4220' },
        defaultVatCode: { [adminId]: 'nl_high' },
      })
      .where(eq(financeCounterparties.id, supplier));
    const dNext = await seedDossier({
      adminId,
      counterpartyId: supplier,
      issueDate: '2026-06-10',
      invoiceNumber: 'ST-2',
      net: 12000,
      vat: 2520,
      vatRate: '21',
      supplierName: 'Voorbeeld Stroom B.V.',
      supplierVatId: 'NL001122340B01',
    });
    const pNext = await draftForDossier(dNext);
    expect(pNext.lines.some((l) => l.accountCode === '4220' && l.vatCode === 'nl_high')).toBe(true);

    // Approving pNext does not change defaultAccountCode or defaultVatCode, yet dOldSusp still moves onto 4220/nl_high.
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pNext.id,
      expectedVersion: pNext.version,
      idempotencyKey: key(),
    });
    expect(approved.status).toBe('ok');

    const pOldAfter = await pendingDraftOf(dOldSusp);
    expect(pOldAfter).not.toBeNull();
    expect(pOldAfter?.id).not.toBe(pOldSusp.id);
    expect(
      pOldAfter?.lines.some((l) => l.accountCode === '4220' && l.vatCode === 'nl_high' && !l.placeholder),
    ).toBe(true);
    expect(pOldAfter?.lines.some((l) => l.accountCode === '1990')).toBe(false);
  });

  it('spares a real-account draft that only has a totals-differ suspense line', async () => {
    const adminId = await business('TotalsDifferReal');
    const supplier = await seedParty(adminId, 'Voorbeeld Verschil B.V.', {
      country: 'NL',
      vatId: 'NL001122342B01',
      accountCode: '4100',
      vatCode: 'nl_high',
    });

    const dBook = await seedDossier({
      adminId,
      counterpartyId: supplier,
      issueDate: '2026-06-15',
      invoiceNumber: 'VS-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Verschil B.V.',
      supplierVatId: 'NL001122342B01',
    });
    const dWithDiff = await seedDossier({
      adminId,
      counterpartyId: supplier,
      issueDate: '2026-06-16',
      invoiceNumber: 'VS-2',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Verschil B.V.',
      supplierVatId: 'NL001122342B01',
    });
    const pBook = await draftForDossier(dBook);
    const pWithDiff = await draftForDossier(dWithDiff);
    // Simulate a rule-made draft on 4100 that also has a totals-differ suspense placeholder line (vatCode: null).
    const diffLines: ProposalLine[] = [
      ...pWithDiff.lines,
      {
        accountCode: '1990',
        debit: 500,
        credit: 0,
        description: 'Difference',
        vatCode: null,
        vatRate: null,
        vatBase: null,
        sourceCurrency: null,
        sourceAmount: null,
        fxRate: null,
        fxSource: null,
        counterpartyId: supplier,
        itemRef: null,
        documentId: null,
        bankLineId: null,
        placeholder: true,
      },
    ];
    await db()
      .update(financeProposals)
      .set({ lines: diffLines })
      .where(eq(financeProposals.id, pWithDiff.id));

    // Booking dBook onto 4220 changes the supplier's default account, yet dWithDiff (already on 4100) stays untouched.
    const moved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pBook.id,
      expectedVersion: pBook.version,
      lines: movedLines(pBook.lines, '4100', '4220', 'nl_high'),
    });
    if (moved.status !== 'ok') throw new Error('move failed');
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pBook.id,
      expectedVersion: moved.result.version,
      idempotencyKey: key(),
    });
    expect(approved.status).toBe('ok');

    const after = await pendingDraftOf(dWithDiff);
    expect(after?.id).toBe(pWithDiff.id);
    expect(after?.lines.some((l) => l.accountCode === '4100')).toBe(true);
  });

  it('catches up pre-update suspense drafts for already-learned suppliers once, and when Finance turns on', async () => {
    const adminId = await business('CatchUpOnce');
    const learnedSup = await seedParty(adminId, 'Voorbeeld Glasvezel B.V.', {
      country: 'NL',
      vatId: 'NL001122343B01',
    });
    const unlearnedSup = await seedParty(adminId, 'Voorbeeld Nieuw B.V.', {
      country: 'NL',
      vatId: 'NL001122344B01',
    });

    // Draft three invoices on suspense before learnedSup learns an account.
    const dSusp = await seedDossier({
      adminId,
      counterpartyId: learnedSup,
      issueDate: '2026-07-01',
      invoiceNumber: 'GL-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
      supplierName: 'Voorbeeld Glasvezel B.V.',
      supplierVatId: 'NL001122343B01',
    });
    const dEdited = await seedDossier({
      adminId,
      counterpartyId: learnedSup,
      issueDate: '2026-07-02',
      invoiceNumber: 'GL-2',
      net: 8000,
      vat: 1680,
      vatRate: '21',
      supplierName: 'Voorbeeld Glasvezel B.V.',
      supplierVatId: 'NL001122343B01',
    });
    const dUnlearned = await seedDossier({
      adminId,
      counterpartyId: unlearnedSup,
      issueDate: '2026-07-03',
      invoiceNumber: 'NW-1',
      net: 5000,
      vat: 1050,
      vatRate: '21',
      supplierName: 'Voorbeeld Nieuw B.V.',
      supplierVatId: 'NL001122344B01',
    });
    const pSusp = await draftForDossier(dSusp);
    const pEdited = await draftForDossier(dEdited);
    const pUnlearned = await draftForDossier(dUnlearned);

    // Owner edited dEdited onto 4300.
    const editRes = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: pEdited.id,
      expectedVersion: pEdited.version,
      lines: movedLines(pEdited.lines, '1990', '4300', 'nl_high'),
    });
    expect(editRes.status).toBe('ok');

    // Now learnedSup already has 4100/nl_high (so dReal drafts on 4100), then moves to 4220/nl_high before the update.
    await db()
      .update(financeCounterparties)
      .set({ defaultAccountCode: { [adminId]: '4100' }, defaultVatCode: { [adminId]: 'nl_high' } })
      .where(eq(financeCounterparties.id, learnedSup));
    const dReal = await seedDossier({
      adminId,
      counterpartyId: learnedSup,
      issueDate: '2026-07-04',
      invoiceNumber: 'GL-3',
      net: 6000,
      vat: 1260,
      vatRate: '21',
      supplierName: 'Voorbeeld Glasvezel B.V.',
      supplierVatId: 'NL001122343B01',
    });
    const pReal = await draftForDossier(dReal);
    expect(pReal.lines.some((l) => l.accountCode === '4100')).toBe(true);

    await db()
      .update(financeCounterparties)
      .set({ defaultAccountCode: { [adminId]: '4220' }, defaultVatCode: { [adminId]: 'nl_high' } })
      .where(eq(financeCounterparties.id, learnedSup));

    // Simulate a business created before this update (no catch-up milestone yet).
    await db()
      .delete(financeMilestones)
      .where(eq(financeMilestones.key, learnedDraftsMilestoneKey(adminId)));

    const scheduled = await redraftForLearnedDefaultsOnce(t.services);
    expect(scheduled).toBeGreaterThanOrEqual(1);
    await t.services.background.settle();

    // Untouched suspense draft of learnedSup moved onto 4220/nl_high.
    const pSuspAfter = await pendingDraftOf(dSusp);
    expect(pSuspAfter?.id).not.toBe(pSusp.id);
    expect(
      pSuspAfter?.lines.some((l) => l.accountCode === '4220' && l.vatCode === 'nl_high' && !l.placeholder),
    ).toBe(true);
    expect(pSuspAfter?.lines.some((l) => l.accountCode === '1990')).toBe(false);

    // Real-account draft, edited draft and unlearned supplier's draft all stayed untouched.
    expect((await pendingDraftOf(dReal))?.id).toBe(pReal.id);
    expect((await pendingDraftOf(dEdited))?.id).toBe(pEdited.id);
    expect((await pendingDraftOf(dUnlearned))?.id).toBe(pUnlearned.id);

    // Done once: running the catch-up again schedules nothing and does nothing even if invoked directly.
    const dLaterSusp = await seedDossier({
      adminId,
      counterpartyId: unlearnedSup,
      issueDate: '2026-07-05',
      invoiceNumber: 'NW-2',
      net: 3000,
      vat: 630,
      vatRate: '21',
      supplierName: 'Voorbeeld Nieuw B.V.',
      supplierVatId: 'NL001122344B01',
    });
    const pLaterSusp = await draftForDossier(dLaterSusp);
    await db()
      .update(financeCounterparties)
      .set({ defaultAccountCode: { [adminId]: '4220' }, defaultVatCode: { [adminId]: 'nl_high' } })
      .where(eq(financeCounterparties.id, unlearnedSup));

    expect(await redraftForLearnedDefaultsOnce(t.services)).toBe(0);
    const second = await t.commit(IDS.mara, financeRedraftForLearnedDefaults, { administrationId: adminId });
    expect(second.status === 'ok' && second.result.made).toBe(0);
    expect((await pendingDraftOf(dLaterSusp))?.id).toBe(pLaterSusp.id);

    // A business skipped while Finance was off catches up once Finance is switched back on.
    await db()
      .delete(financeMilestones)
      .where(eq(financeMilestones.key, learnedDraftsMilestoneKey(adminId)));
    await t.commit(IDS.mara, financeSetEnabled, { enabled: false });
    try {
      expect(await redraftForLearnedDefaultsOnce(t.services)).toBe(0);
      await t.services.background.settle();
      expect((await pendingDraftOf(dLaterSusp))?.id).toBe(pLaterSusp.id);
    } finally {
      await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
    }
    await t.services.background.settle();
    const pLaterAfter = await pendingDraftOf(dLaterSusp);
    expect(pLaterAfter?.id).not.toBe(pLaterSusp.id);
    expect(pLaterAfter?.lines.some((l) => l.accountCode === '4220' && !l.placeholder)).toBe(true);
  });
});
