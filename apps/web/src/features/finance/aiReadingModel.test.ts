import type { FinanceAiModelChoice, FinanceDossier, FinanceTodoItem } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import {
  aiModelKey,
  aiModelSourceKey,
  aiRouteNeedsAgreeing,
  canOfferReadWithAi,
  dossierSharedAiNotice,
  formatBusinessList,
  isTodoAiHintItem,
  parseAiModelKey,
  receiptAiPrefill,
  receiptCurrencyChanged,
  receiptFormFilled,
  receiptSuggestionArrived,
  selectedAiModel,
  TODO_AI_HINT_STAGING,
  todoAiHintRows,
  todoAiHintScope,
  waitingBreakdownSpecs,
  whereLineSpec,
  withAiShown,
} from './aiReadingModel';
import { changeReceiptForm, receiptFormFrom } from './receiptModel';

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

/** A finished AI read with this receipt suggestion. */
function aiDone(receipt: NonNullable<FinanceDossier['aiRead']>['receipt']): FinanceDossier['aiRead'] {
  return {
    status: 'done',
    provider: 'local',
    model: 'qwen2.5-vl-7b',
    modelLabel: 'Qwen 2.5 VL',
    where: { kind: 'local', label: 'Studio Ollama', host: '10.100.0.5:11434' },
    startedAt: '2027-03-14T10:00:00.000Z',
    finishedAt: '2027-03-14T10:00:03.000Z',
    problem: null,
    totalsCheck: 'ok',
    unconfirmedFields: [],
    receipt,
  };
}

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
    // A model is named by where it runs: the own network only for a private address.
    expect(aiModelSourceKey({ provider: 'local', where: MODELS[0]?.where ?? null })).toBe(
      'fin.ai.provider.local',
    );
    expect(
      aiModelSourceKey({
        provider: 'local',
        where: { kind: 'internet', label: 'Studio Ollama', host: 'models.example.com', id: 'x' },
      }),
    ).toBe('fin.ai.provider.internet');
    expect(aiModelSourceKey({ provider: 'local', where: null })).toBe('fin.ai.provider.own');
    expect(aiModelSourceKey({ provider: 'claude', where: null })).toBe('fin.ai.provider.claude');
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
    // Nothing saved: the box's default.
    expect(
      selectedAiModel(
        { aiReading: { enabled: false, provider: null, model: null } },
        MODELS,
        'claude',
        'sonnet',
      )?.model,
    ).toBe('sonnet');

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
        currency: 'EUR',
        fields: ['shop', 'date', 'total', 'vat', 'currency'],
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

  it('takes AI’s Hotel through the form’s own kind change: the whole bill’s VAT the PDF reader found goes', () => {
    // €92.60 with one combined 21% row of €12.60, as the PDF reader read it.
    const pdf = { source: 'pdf_text' as const, documentId: 'fdc_1', page: 1, path: null, text: null };
    const dossier = {
      fields: {
        ...emptyInvoiceFields(),
        documentType: 'receipt' as const,
        currency: 'EUR',
        totalGross: 9260,
        totalVat: 1260,
        vat: [{ rate: '21', base: 6000, vat: 1260, vatCode: null }],
      },
      evidence: { totalGross: pdf, totalVat: pdf, 'vat.0.vat': pdf },
    };
    const hotel = {
      shop: 'Hotel Voorbeeld',
      bought: 'hotel' as const,
      hotelFood: 1210,
      currency: 'EUR',
      fields: ['shop', 'bought', 'hotelFood', 'currency'],
    };
    const before = receiptFormFrom({ dossier: { ...dossier, receipt: undefined } });
    expect([before.vat, before.vatWholeBill]).toEqual(['12.60', true]);
    // On opening.
    const opened = receiptAiPrefill({
      ...dossier,
      receipt: undefined,
      kind: 'receipt',
      aiRead: aiDone(hotel),
    });
    expect(opened.form).toMatchObject({ bought: 'hotel', vat: '', vatWholeBill: false, hotelFood: '12.10' });
    expect(opened.aiFields.has('vat')).toBe(false);
    // Arriving while the form is open, also over a VAT the form marked AI's before.
    const late = receiptSuggestionArrived(before, hotel, { typed: new Set() });
    expect(late.form).toMatchObject({ bought: 'hotel', vat: '', vatWholeBill: false });
    expect(late.keys).toContain('bought');
    expect(late.cleared).toEqual(['vat']);
  });

  it('fills a late VAT for the kind the owner chose: the whole bill’s never lands in Hotel’s room VAT', () => {
    // €92.60: a €60.50 room, €12.10 drinks and a €20 deposit, with €12.60 VAT on the whole bill.
    const chosen = changeReceiptForm({ ...receiptFormFrom({}), currency: 'EUR' }, { bought: 'hotel' });
    const late = receiptSuggestionArrived(
      chosen,
      {
        shop: 'Hotel Voorbeeld',
        date: '2026-09-21',
        total: 9260,
        vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1260 }] },
        bought: 'other',
        currency: 'EUR',
        fields: ['shop', 'date', 'total', 'vat', 'bought', 'currency'],
      },
      { typed: new Set(['bought']) },
    );
    expect(late.form).toMatchObject({ bought: 'hotel', total: '92.60', vat: '', vatWholeBill: false });
    expect(late.keys).not.toContain('vat');
    expect(late.keys).not.toContain('bought');
  });

  it('empties only AI’s amounts when the currency changes, and keeps what the owner typed', () => {
    const form = {
      ...receiptFormFrom({}),
      currency: 'JPY',
      total: '12100',
      vatKind: 'amounts' as const,
      rate: '9' as const,
      vat: '1000',
    };
    const changed = receiptCurrencyChanged(form, 'EUR', new Set(['total', 'currency']));
    expect(changed.form).toMatchObject({ currency: 'EUR', total: '', vat: '1000', rate: '9' });
    expect(changed.cleared).toEqual(['total']);
    expect(receiptCurrencyChanged(form, 'JPY', new Set(['total'])).cleared).toEqual([]);
  });

  it('on a bank line keeps the line’s amount and day, unless the receipt is in another currency', () => {
    const line = receiptFormFrom({
      bankLine: { amount: -6050, bookingDate: '2026-09-21', counterpartyName: 'Winkel', currency: 'EUR' },
    });
    const read = (currency: string, total: number) => ({
      shop: 'Winkel',
      date: '2026-09-20',
      total,
      currency,
      fields: ['shop', 'date', 'total', 'currency'],
    });
    const held = ['total', 'date'];
    const euros = receiptSuggestionArrived(line, read('EUR', 6000), {
      typed: new Set(),
      held,
      lineCurrency: 'EUR',
    });
    expect(euros.form).toMatchObject({ currency: 'EUR', total: '60.50', date: '2026-09-21' });
    expect(euros.keys).toEqual(['shop', 'currency']);
    // Yen: the line's euros aren't what the receipt prints; its own amount comes, in its decimals, and the day stays.
    const yen = receiptSuggestionArrived(line, read('JPY', 12100), {
      typed: new Set(),
      held,
      lineCurrency: 'EUR',
    });
    expect(yen.form).toMatchObject({ currency: 'JPY', total: '12100', date: '2026-09-21' });
    // Without an amount of its own, the owner types the printed one.
    const { total: _, ...noTotal } = read('JPY', 0);
    const typeIt = receiptSuggestionArrived(
      line,
      { ...noTotal, fields: ['shop', 'currency'] },
      { typed: new Set(), held, lineCurrency: 'EUR' },
    );
    expect(typeIt.form).toMatchObject({ currency: 'JPY', total: '' });
    // A currency the owner picked wins: yen amounts don't fill a euro receipt.
    const picked = receiptSuggestionArrived({ ...line, currency: 'EUR' }, read('JPY', 12100), {
      typed: new Set(['currency']),
      held,
      lineCurrency: 'EUR',
    });
    expect(picked.form).toMatchObject({ currency: 'EUR', total: '60.50' });
    expect(picked.keys).toEqual(['shop']);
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
          currency: 'EUR',
          fields: ['shop', 'date', 'total', 'vat', 'bought', 'horeca', 'shopAddress', 'abroad', 'currency'],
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
    // Unrouted shared-source dossier: offered only when shared aiConsent is consented.
    expect(
      canOfferReadWithAi({ status: 'needs_review', documents: [photoDoc] }, null, {
        status: 'consented',
        administrationIds: ['a', 'b'],
      }),
    ).toBe(true);
    expect(
      canOfferReadWithAi({ status: 'needs_review', documents: [photoDoc] }, null, {
        status: 'off',
        administrationIds: ['a', 'b'],
        offAdministrationIds: ['b'],
      }),
    ).toBe(false);
    expect(
      canOfferReadWithAi({ status: 'needs_review', documents: [photoDoc] }, null, {
        status: 'differs',
        administrationIds: ['a', 'b'],
      }),
    ).toBe(false);
  });

  it('builds shared-source notices, waiting breakdowns and business lists cleanly', () => {
    const admins = [
      { id: 'fad_1', name: 'Voorbeeld Holding' },
      { id: 'fad_2', name: 'Example Trading' },
      { id: 'fad_3', name: 'Voorbeeld Beheer' },
    ];
    expect(formatBusinessList(['fad_1'], admins, 'en')).toBe('Voorbeeld Holding');
    expect(formatBusinessList(['fad_1', 'fad_2'], admins, 'en')).toContain('and');
    expect(formatBusinessList(['fad_1', 'fad_2'], admins, 'nl')).toContain('en');
    expect(formatBusinessList(['fad_1', 'fad_2', 'fad_3'], admins, 'en')).toContain('Voorbeeld Beheer');

    const scanDossier = {
      status: 'needs_review' as const,
      kind: 'purchase_invoice' as const,
      documents: [
        {
          role: 'original' as const,
          document: {
            id: 'fdc_scan',
            sha256: 'a'.repeat(64),
            size: 1000,
            mediaType: 'application/pdf',
            name: 'scan.pdf',
            source: 'mail' as const,
            receivedAt: '2026-04-01T10:00:00Z',
            pageCount: 1,
          },
        },
      ],
      aiRead: null,
      receipt: undefined,
      setAside: false,
      problem: 'no_text' as const,
      fields: emptyInvoiceFields(),
    };

    expect(
      dossierSharedAiNotice(scanDossier, null, {
        status: 'off',
        administrationIds: ['fad_1', 'fad_2'],
        offAdministrationIds: ['fad_2'],
      }),
    ).toEqual({
      status: 'off',
      offAdministrationIds: ['fad_2'],
    });
    expect(
      dossierSharedAiNotice(scanDossier, null, {
        status: 'differs',
        administrationIds: ['fad_1', 'fad_2'],
      }),
    ).toEqual({
      status: 'differs',
      administrationIds: ['fad_1', 'fad_2'],
    });
    expect(
      dossierSharedAiNotice(scanDossier, null, {
        status: 'consented',
        administrationIds: ['fad_1', 'fad_2'],
      }),
    ).toBeNull();
    // Routed dossier never shows the shared-source notice.
    expect(
      dossierSharedAiNotice(
        scanDossier,
        { aiReading: { enabled: false, provider: null, model: null } },
        { status: 'off', administrationIds: ['fad_1', 'fad_2'], offAdministrationIds: ['fad_2'] },
      ),
    ).toBeNull();

    expect(waitingBreakdownSpecs({ total: 4, unreadable: 2, noSupplier: 1, missingFields: 1 })).toEqual([
      { key: 'fin.ai.wait.unreadable', count: 2 },
      { key: 'fin.ai.wait.noSupplier', count: 1 },
      { key: 'fin.ai.wait.missingOther', count: 1 },
    ]);
    expect(waitingBreakdownSpecs({ total: 2, unreadable: 0, noSupplier: 0, missingFields: 2 })).toEqual([
      { key: 'fin.ai.wait.missingFields', count: 2 },
    ]);
  });

  it('places To do AI hints once per business when off, skips errors and respects dismissals', () => {
    const mkItem = (
      key: string,
      adminId: string | null,
      reason: 'unreadable' | 'check_fields' | 'amounts_mismatch',
      status: 'needs_review' | 'error' = 'needs_review',
    ): FinanceTodoItem =>
      ({
        key,
        group: 'look',
        kind: 'question',
        administrationId: adminId,
        date: '2026-04-01',
        question: {
          id: `fqs_${key}`,
          dossierId: `fds_${key}`,
          administrationId: adminId,
          reason,
          status: 'open',
          dossierVersion: 1,
          createdAt: '2026-04-01T09:00:00Z',
          answeredAt: null,
        },
        dossier: {
          id: `fds_${key}`,
          administrationId: adminId,
          kind: 'purchase_invoice',
          status,
          counterpartyName: null,
          invoiceNumber: null,
          issueDate: null,
          totalGross: null,
          currency: 'EUR',
          openQuestions: 1,
          openReason: reason,
          createdAt: '2026-04-01T09:00:00Z',
        },
        bankLine: null,
        proposal: null,
        difference: null,
        checksOk: false,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
      }) as FinanceTodoItem;

    const admins = [
      { id: 'fad_a', aiReading: { enabled: false, provider: null, model: null } },
      { id: 'fad_b', aiReading: { enabled: true, provider: 'local' as const, model: 'qwen2.5-vl-7b' } },
    ];
    const err = mkItem('err', 'fad_a', 'unreadable', 'error');
    const a1 = mkItem('a1', 'fad_a', 'unreadable');
    const a2 = mkItem('a2', 'fad_a', 'check_fields');
    const b1 = mkItem('b1', 'fad_b', 'unreadable');
    const other = mkItem('other', 'fad_a', 'amounts_mismatch');
    const s1 = mkItem('s1', null, 'unreadable');
    const s2 = mkItem('s2', null, 'check_fields');
    const items = [err, a1, a2, b1, other, s1, s2];
    expect(isTodoAiHintItem(err)).toBe(false);
    expect(isTodoAiHintItem(a1)).toBe(true);
    expect(isTodoAiHintItem(other)).toBe(false);
    expect(todoAiHintScope(a1, admins)).toBe('fad_a');
    expect(todoAiHintScope(b1, admins)).toBeNull();
    expect(todoAiHintScope(s1, admins)).toBe(TODO_AI_HINT_STAGING);

    // Shown once for fad_a (first eligible row `a1`, not `err` or `a2`), not for fad_b (on), once for staging (`s1`).
    const placed = todoAiHintRows(items, admins, new Set());
    expect([...placed.entries()]).toEqual([
      ['a1', 'fad_a'],
      ['s1', TODO_AI_HINT_STAGING],
    ]);

    // Dismissing fad_a hides it while staging stays.
    const afterDismiss = todoAiHintRows(items, admins, new Set(['fad_a']));
    expect([...afterDismiss.entries()]).toEqual([['s1', TODO_AI_HINT_STAGING]]);

    // When all businesses are on, staging hint is hidden too.
    const allOn = admins.map((a) => ({
      ...a,
      aiReading: { enabled: true, provider: 'local' as const, model: 'qwen2.5-vl-7b' },
    }));
    expect([...todoAiHintRows(items, allOn, new Set()).entries()]).toEqual([]);

    // A stopped holding with AI reading off doesn't hold back a waiting document dated after it stopped.
    const withHolding = [
      ...allOn,
      { id: 'fad_hold', aiReading: { enabled: false, provider: null, model: null }, endedOn: '2025-06-30' },
    ];
    const dated = (key: string, issueDate: string | null): FinanceTodoItem => {
      const item = mkItem(key, null, 'unreadable');
      return { ...item, dossier: item.dossier ? { ...item.dossier, issueDate } : null };
    };
    expect(todoAiHintScope(dated('after', '2026-02-10'), withHolding)).toBeNull();
    // Dated while it still traded, or undated (it may be the holding's last invoice), it can be the holding's: the hint
    // stays.
    expect(todoAiHintScope(dated('before', '2025-06-30'), withHolding)).toBe(TODO_AI_HINT_STAGING);
    expect(todoAiHintScope(dated('undated', null), withHolding)).toBe(TODO_AI_HINT_STAGING);
    // A routed document follows its own business only.
    expect(todoAiHintScope(mkItem('routed', 'fad_hold', 'unreadable'), withHolding)).toBe('fad_hold');
  });
});
