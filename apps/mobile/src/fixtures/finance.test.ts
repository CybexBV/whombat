/**
 * Finance in the phone's demo world: every read and answer parses with its endpoint's schema (the client checks them),
 * an answer takes its question off To do, and the offers to answer the rest the same way come back as a box sends them.
 */
import { api } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { DEMO_HOLDING, DEMO_TRADING } from './finance';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';
const f = api.finance;

function setup(finance = true) {
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({ inner: createFixtureFetch(), now, assistant: false, finance });
  return demoClient(server.fetch, { validateResponses: true });
}

function ok<T>(res: { status: string; data?: T }): T {
  if (res.status !== 'ok') throw new Error(res.status);
  return res.data as T;
}

describe('Finance in the demo world', () => {
  it('stays off unless asked for', async () => {
    await expect(setup(false).request(f.status, { params: { burrow } })).rejects.toThrow(/No route/);
  });

  it('reads Finance as the owner sees it: on, two businesses, their figures and To do', async () => {
    const client = setup();
    // Finance is the owner's: the demo says Mara owns its burrow.
    const me = ok(await client.request(api.me.get, {}));
    expect(me.memberships.find((m) => m.burrowSlug === burrow)?.role).toBe('owner');
    expect(ok(await client.request(f.status, { params: { burrow } })).enabled).toBe(true);
    const { administrations } = ok(await client.request(f.administrationsList, { params: { burrow } }));
    expect(administrations.map((a) => a.id)).toEqual([DEMO_HOLDING, DEMO_TRADING]);
    const { businesses } = ok(await client.request(f.overview, { params: { burrow }, query: {} }));
    expect(businesses).toHaveLength(2);
    const todo = ok(await client.request(f.todo, { params: { burrow }, query: {} }));
    expect(todo.counts.ready).toBe(3);
    expect(todo.supplierCards).toHaveLength(1);
    expect(todo.businessGroups).toHaveLength(1);
    expect(todo.receiptGroups?.[0]?.receipts).toHaveLength(4);
    expect(todo.paymentGroups).toHaveLength(2);
    // The box's counts are its rows and each payment group as one choice (its payments aren't rows); the other cards
    // are counted by the app, each once.
    expect(todo.counts.ready + todo.counts.choice + todo.counts.look).toBe(
      todo.items.length + (todo.paymentGroups?.length ?? 0),
    );
    const payment = todo.items.find((i) => i.kind === 'bank_line' && !i.sureAnswer);
    const answers = ok(
      await client.request(f.bankAnswers, { params: { burrow, bankLineId: payment?.bankLine?.id ?? '' } }),
    );
    expect(answers.choices.map((c) => c.answer)).toContain('own_transfer');
  });

  it('takes an answered question off To do, and offers the same answer for the rest', async () => {
    const client = setup();
    const todo = async () => ok(await client.request(f.todo, { params: { burrow }, query: {} }));
    const first = await todo();

    const ready = first.items.find((i) => i.group === 'ready' && i.proposal);
    await client.request(f.proposalsApprove, {
      params: { burrow, proposalId: ready?.proposal?.id ?? '' },
      body: { expectedVersion: 1, idempotencyKey: 'demo-approve-key-0001' },
    });

    const which = first.items.find((i) => i.question?.reason === 'choose_administration');
    const dossierId = which?.dossier?.id ?? '';
    const { dossier } = ok(await client.request(f.dossiersGet, { params: { burrow, dossierId } }));
    const routed = ok(
      await client.request(f.dossiersRoute, {
        params: { burrow, dossierId },
        body: { expectedVersion: dossier.version, administrationId: DEMO_HOLDING },
      }),
    );
    expect(routed.sameSupplier?.dossierIds).toHaveLength(1);
    const same = ok(
      await client.request(f.dossiersSameSupplier, {
        params: { burrow, dossierId },
        body: {
          counterpartyId: routed.sameSupplier?.counterpartyId ?? '',
          answer: { to: 'business', administrationId: DEMO_HOLDING },
          dossierIds: routed.sameSupplier?.dossierIds ?? [],
        },
      }),
    );
    expect(same.done).toBe(1);

    const own = first.items.find((i) => i.kind === 'bank_line' && !i.sureAnswer)?.bankLine;
    const answered = ok(
      await client.request(f.bankAnswer, {
        params: { burrow, bankLineId: own?.id ?? '' },
        body: { answer: 'own_transfer', expectedDraft: null },
      }),
    );
    expect(answered.sameWay?.bankLineIds).toHaveLength(2);
    const yes = ok(
      await client.request(f.bankAnswerSame, {
        params: { burrow, bankLineId: own?.id ?? '' },
        body: { answer: { answer: 'own_transfer' }, bankLineIds: answered.sameWay?.bankLineIds ?? [] },
      }),
    );
    expect(yes.done).toBe(2);

    const receipt = first.items.find((i) => i.kind === 'item')?.itemAsk;
    ok(
      await client.request(f.itemAnswer, {
        params: { burrow },
        body: {
          administrationId: DEMO_HOLDING,
          dossierId: receipt?.dossierId ?? '',
          itemRef: receipt?.itemRef ?? '',
          answer: 'own_money',
          open: receipt?.open ?? 0,
        },
      }),
    );

    const card = first.supplierCards?.[0];
    ok(
      await client.request(f.supplierChoice, {
        params: { burrow, counterpartyId: card?.counterpartyId ?? '' },
        body: { administrationId: card?.administrationId ?? '', choice: 'hosting', expected: null },
      }),
    );
    const group = first.businessGroups?.[0];
    ok(
      await client.request(f.dossiersAnswerGroup, {
        params: { burrow },
        body: {
          by: group?.by ?? 'addressee',
          key: group?.key ?? '',
          answer: { to: 'private' },
          dossiers: (group?.dossiers ?? []).map((d) => ({ id: d.id, version: d.version })),
        },
      }),
    );

    const receipts = first.receiptGroups?.[0];
    const all = ok(
      await client.request(f.itemAnswers, {
        params: { burrow },
        body: {
          answer: 'card',
          items: (receipts?.receipts ?? []).map((r) => ({
            administrationId: receipts?.administrationId ?? '',
            dossierId: r.dossierId,
            itemRef: r.itemRef,
            open: r.open,
          })),
        },
      }),
    );
    expect(all).toMatchObject({ done: 4, refused: [] });

    const after = await todo();
    const keys = after.items.map((i) => i.key);
    for (const gone of [ready?.key, which?.key, `b:${own?.id}`, `i:${receipt?.dossierId}`])
      expect(keys).not.toContain(gone);
    expect(after.supplierCards).toEqual([]);
    expect(after.businessGroups).toEqual([]);
    expect(after.receiptGroups).toEqual([]);
  });

  it('reserves a receipt’s upload in the business it was added in', async () => {
    const client = setup();
    const { upload } = ok(
      await client.request(f.documentsUpload, {
        params: { burrow },
        body: { name: 'receipt.jpg', size: 1200, purpose: 'receipt', administrationId: DEMO_TRADING },
      }),
    );
    expect(upload.status).toBe('uploading');
  });
});
