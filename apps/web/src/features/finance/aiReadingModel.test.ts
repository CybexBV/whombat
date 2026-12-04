import type { FinanceAdministration, FinanceAiModelChoice, FinanceDossier } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import {
  aiModelKey,
  aiRouteNeedsAgreeing,
  canOfferReadWithAi,
  parseAiModelKey,
  receiptAiPrefill,
  receiptFormFilled,
  selectedAiModel,
  whereLineSpec,
  withAiShown,
} from './aiReadingModel';
import { receiptFormFrom } from './receiptModel';

const MODELS: FinanceAiModelChoice[] = [
  {
    provider: 'local',
    model: 'qwen2.5-vl-7b',
    label: 'Qwen 2.5 VL',
    description: 'Local',
    isDefault: true,
    ready: true,
    where: { kind: 'local', label: 'Studio', host: '10.100.0.5:11434' },
  },
  {
    provider: 'claude',
    model: 'sonnet',
    label: 'Sonnet',
    description: 'Claude Sonnet',
    isDefault: true,
    ready: true,
    where: { kind: 'cloud', label: 'Anthropic', host: null },
  },
  {
    provider: 'codex',
    model: 'gpt-5.4',
    label: 'GPT-5.4',
    description: 'OpenAI GPT-5.4',
    isDefault: true,
    ready: false,
    where: { kind: 'gateway', label: 'My Gateway', host: 'OpenAI' },
  },
];

describe('aiReadingModel', () => {
  it('encodes and parses provider:model keys cleanly', () => {
    const key = aiModelKey('local', 'qwen2.5:7b-vl');
    expect(key).toBe('local:qwen2.5:7b-vl');
    expect(parseAiModelKey(key)).toEqual({ provider: 'local', model: 'qwen2.5:7b-vl' });
    expect(parseAiModelKey('invalid:model')).toBeNull();
  });

  it('explains where each model runs via structured keys', () => {
    const [local, cloud, gateway] = MODELS;
    if (!local || !cloud || !gateway) throw new Error('missing fixture models');
    expect(whereLineSpec('Qwen 2.5 VL', local.where)).toEqual({
      key: 'fin.ai.where.localHost',
      values: { model: 'Qwen 2.5 VL', host: '10.100.0.5:11434' },
    });
    expect(whereLineSpec('Sonnet', cloud.where)).toEqual({
      key: 'fin.ai.where.cloud',
      values: { model: 'Sonnet', vendor: 'Anthropic' },
    });
    expect(whereLineSpec('GPT-5.4', gateway.where)).toEqual({
      key: 'fin.ai.where.gateway',
      values: { model: 'GPT-5.4', vendor: 'OpenAI', gateway: 'My Gateway' },
    });
    // The gateway's address is named, as part of the place the owner agrees to.
    expect(whereLineSpec('GPT-5.4', { ...gateway.where, address: 'gateway.example.com' } as never)).toEqual({
      key: 'fin.ai.where.gatewayAt',
      values: { model: 'GPT-5.4', vendor: 'OpenAI', gateway: 'My Gateway', address: 'gateway.example.com' },
    });
  });

  it('says own network only for a private address, and nothing is sent where Whombat can’t reach the model', () => {
    expect(whereLineSpec('Qwen', { kind: 'internet', label: null, host: 'models.example.com' })).toEqual({
      key: 'fin.ai.where.internet',
      values: { model: 'Qwen', host: 'models.example.com' },
    });
    expect(whereLineSpec('Qwen', null).key).toBe('fin.ai.where.unreachable');
  });

  it('keeps a saved model that is no longer listed, never the default in its place, and asks again when its place moved', () => {
    const gone = selectedAiModel(
      { aiReading: { enabled: true, provider: 'claude', model: 'sonnet-old' } },
      MODELS,
      'claude',
      'sonnet',
    );
    expect(gone).toMatchObject({ provider: 'claude', model: 'sonnet-old', choice: null, saved: true });
    const offKept = selectedAiModel(
      { aiReading: { enabled: false, provider: 'local', model: 'qwen2.5-vl-7b' } },
      MODELS,
      'claude',
      'sonnet',
    );
    expect(offKept).toMatchObject({ model: 'qwen2.5-vl-7b', saved: true });

    const local = MODELS[0]?.where ?? null;
    const agreed = { enabled: true, provider: 'local' as const, model: 'qwen2.5-vl-7b', where: local };
    expect(
      aiRouteNeedsAgreeing({ aiReading: agreed }, selectedAiModel({ aiReading: agreed }, MODELS, null, null)),
    ).toBe(false);
    const moved = { ...agreed, where: { kind: 'local' as const, label: 'Studio', host: '10.100.0.9:11434' } };
    expect(
      aiRouteNeedsAgreeing({ aiReading: moved }, selectedAiModel({ aiReading: moved }, MODELS, null, null)),
    ).toBe(true);
    // Switched on before Whombat kept the place: asked once.
    const before = { enabled: true, provider: 'local' as const, model: 'qwen2.5-vl-7b' };
    expect(
      aiRouteNeedsAgreeing({ aiReading: before }, selectedAiModel({ aiReading: before }, MODELS, null, null)),
    ).toBe(true);
  });

  it('shows AI’s values only in empty fields nobody read, marked AI’s', () => {
    const fields = {
      ...emptyInvoiceFields(),
      invoiceNumber: 'F-1',
      supplier: { ...emptyInvoiceFields().supplier },
    };
    const dossier = {
      fields,
      evidence: {
        invoiceNumber: { source: 'pdf_text', documentId: 'fdc_1', page: 1, path: null, text: 'F-1' },
      } as FinanceDossier['evidence'],
      aiRead: {
        status: 'done' as const,
        provider: 'local' as const,
        model: 'qwen2.5-vl-7b',
        modelLabel: 'Qwen',
        where: { kind: 'local' as const, label: null, host: null },
        startedAt: '2027-03-14T10:00:00.000Z',
        finishedAt: '2027-03-14T10:00:03.000Z',
        problem: null,
        totalsCheck: 'ok' as const,
        receipt: null,
        unconfirmedFields: ['invoiceNumber', 'supplier.name'],
        suggested: [
          { path: 'invoiceNumber' as const, value: 'F-9', page: 1, text: null },
          { path: 'supplier.name' as const, value: 'Voorbeeld B.V.', page: 1, text: null },
        ],
      },
    };
    const shown = withAiShown(dossier, 'fdc_1');
    expect(shown.fields.invoiceNumber).toBe('F-1');
    expect(shown.fields.supplier.name).toBe('Voorbeeld B.V.');
    expect(shown.evidence['supplier.name']?.source).toBe('ai');
    expect(shown.evidence.invoiceNumber?.source).toBe('pdf_text');
    expect(dossier.fields.supplier.name).toBeNull();
  });

  it('fills a suggestion that arrives while typing into the fields not typed in only', () => {
    const typed = { ...receiptFormFrom({}), shop: 'Typed Shop', total: '12.00' };
    const { form: filled } = receiptFormFilled(
      typed,
      {
        shop: 'AI Shop',
        date: '2027-03-14',
        total: 2450,
        vat: { kind: 'amounts', parts: [{ rate: '9', vat: 202 }] },
        fields: ['shop', 'date', 'total', 'vat'],
      },
      ['date', 'vat'],
    );
    expect([filled.shop, filled.total, filled.date, filled.vatKind, filled.rate, filled.vat]).toEqual([
      'Typed Shop',
      '12.00',
      '2027-03-14',
      'amounts',
      '9',
      '2.02',
    ]);
  });

  it('picks the saved model first, then the box default', () => {
    const saved: Pick<FinanceAdministration, 'aiReading'> = {
      aiReading: { enabled: true, provider: 'local', model: 'qwen2.5-vl-7b' },
    };
    expect(selectedAiModel(saved, MODELS, 'claude', 'sonnet')?.model).toBe('qwen2.5-vl-7b');
    expect(
      selectedAiModel(
        { aiReading: { enabled: false, provider: null, model: null } },
        MODELS,
        'claude',
        'sonnet',
      )?.model,
    ).toBe('sonnet');
  });

  it('prefills 1c receipt form from AI suggestions and marks every AI field without pre-checking deduct', () => {
    const dossier: Pick<FinanceDossier, 'fields' | 'receipt' | 'aiRead' | 'evidence'> = {
      fields: { ...emptyInvoiceFields(), documentType: 'receipt' },
      evidence: {},
      aiRead: {
        status: 'done',
        provider: 'local',
        model: 'qwen2.5-vl-7b',
        modelLabel: 'Qwen 2.5 VL',
        where: { kind: 'local', label: 'Studio Ollama', host: '10.100.0.5:11434' },
        startedAt: '2027-03-14T10:00:00.000Z',
        finishedAt: '2027-03-14T10:00:03.000Z',
        problem: null,
        totalsCheck: 'ok',
        unconfirmedFields: ['supplier.name', 'totalGross'],
        receipt: {
          shop: 'Café Voorbeeld',
          date: '2027-03-14',
          total: 2450,
          vat: { kind: 'amounts', parts: [{ rate: '9', vat: 202 }] },
          bought: 'food_drink',
          horeca: true,
          shopAddress: true,
          abroad: false,
          fields: ['shop', 'date', 'total', 'vat', 'bought', 'horeca', 'shopAddress', 'abroad'],
        },
      },
    };
    const { form, aiFields } = receiptAiPrefill(dossier);
    expect(form.shop).toBe('Café Voorbeeld');
    expect(form.date).toBe('2027-03-14');
    expect(form.total).toBe('24.50');
    expect(form.bought).toBe('food_drink');
    expect(form.horeca).toBe(true);
    expect(form.vatKind).toBe('amounts');
    expect(form.rate).toBe('9');
    expect(form.vat).toBe('2.02');
    expect(form.deduct).toBe(false);
    expect([...aiFields]).toEqual(
      expect.arrayContaining(['shop', 'date', 'total', 'vat', 'bought', 'horeca', 'shopAddress', 'abroad']),
    );
  });

  it('marks no receipt field AI’s without a receipt suggestion, whatever the evidence says', () => {
    const { aiFields } = receiptAiPrefill({
      fields: { ...emptyInvoiceFields(), documentType: 'receipt' },
      evidence: {
        'supplier.name': { source: 'ai', documentId: 'fdc_1', page: 1, path: null, text: 'Shop' },
      },
      aiRead: null,
    });
    expect([...aiFields]).toEqual([]);
  });

  it('only offers Read with AI when enabled for the business and dossier has an image or PDF (no UBL)', () => {
    const onAdmin = { aiReading: { enabled: true, provider: 'local' as const, model: 'qwen2.5-vl-7b' } };
    const offAdmin = { aiReading: { enabled: false, provider: null, model: null } };
    const photoDoc = {
      role: 'original' as const,
      document: {
        id: 'fdc_1',
        sha256: 'a'.repeat(64),
        size: 1000,
        mediaType: 'image/jpeg',
        name: 'bon.jpg',
        source: 'upload' as const,
        receivedAt: '2027-03-14T10:00:00.000Z',
        pageCount: null,
      },
    };
    expect(canOfferReadWithAi({ status: 'needs_review', documents: [photoDoc] }, onAdmin)).toBe(true);
    expect(canOfferReadWithAi({ status: 'needs_review', documents: [photoDoc] }, offAdmin)).toBe(false);
    expect(canOfferReadWithAi({ status: 'booked', documents: [photoDoc] }, onAdmin)).toBe(false);
    // Not on a receipt the owner typed already.
    const typed = {
      shop: 'Tankstation Voorbeeld',
      date: '2027-03-14',
      total: 6050,
    } as unknown as NonNullable<FinanceDossier['receipt']>;
    expect(
      canOfferReadWithAi({ status: 'needs_review', documents: [photoDoc], receipt: typed }, onAdmin),
    ).toBe(false);
  });
});
