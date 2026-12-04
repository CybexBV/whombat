/**
 * Booking one invoice teaches the supplier's other waiting untouched rule drafts:
 * - three waiting rule drafts of one supplier on suspense; booking one on an account redrafts the other two onto
 *   that account and the VAT the rules allow;
 * - a draft the owner edited, one the assistant made, another supplier's draft, and a draft in another business all
 *   stay untouched;
 * - VAT rules still apply to redrafted drafts (foreign supplier stays `review`, disagreeing rate stays `review`, KOR
 *   keeps gross drafting without storing `none` as `defaultVatCode`);
 * - when `learnDefaults` changes nothing, waiting untouched drafts are not replaced;
 * - *Book all* of several drafts of one supplier succeeds and leaves no stale draft.
 * Needs Postgres: tests `afterPosting`, `learnDefaults`, `redraftForLearnedDefaults` and *Book all* through the
 * real commit pipeline and journal triggers.
 */
import type { ProposalLine } from '@whombat/core';
import { FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeCounterparties, financeProposals } from '../../db/schema/index';
import { IDS } from '../../seed/test-world';
import { financeVatKit } from '../../test/finance-vat';
import { useTestServer } from '../../test/harness';
import { financeApproveProposal, financeCreateProposal, financeUpdateProposal } from '../commands/booking';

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

    // Dutch supplier: invoice at 9% stays `review` when learned VAT is 21% (`nl_high`).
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
    expect(m2Line?.vatCode).toBe('review');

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

  it('does nothing when learnDefaults changes nothing and keeps matching Book all drafts intact', async () => {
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

    // When a supplier already has 4100/nl_high and an edited draft in Book all changes it to 4220,
    // the waiting untouched rule draft moves to 4220 and Book all skips the superseded id cleanly.
    const changed = await seedParty(adminId, 'Voorbeeld Telecom B.V.', {
      country: 'NL',
      vatId: 'NL001122338B01',
      accountCode: '4100',
      vatCode: 'nl_high',
    });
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
    const pc2Refused = await apiCall(
      'finance.proposalsApprove',
      {
        params: { proposalId: pc2.id },
        body: { expectedVersion: pc2.version, idempotencyKey: key(), bookAll: { pressId: batch2 } },
      },
      FINANCE_VAT_SCHEME_MINOR,
    ).catch((e: { extra?: { details?: { code?: string } } }) => e.extra?.details);
    expect(pc2Refused).toMatchObject({ code: 'draft_outdated' });
    const pc2Fresh = await pendingDraftOf(c2);
    expect(pc2Fresh?.id).not.toBe(pc2.id);
    expect(pc2Fresh?.lines.some((l) => l.accountCode === '4220')).toBe(true);
  });
});
