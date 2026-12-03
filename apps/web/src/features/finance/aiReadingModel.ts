/**
 * Pure web helpers for opt-in Finance AI reading (Settings → Finance, Documents review screen, and 1c's receipt form).
 * Kept in its own file so existing Finance model files stay small and stage-1c files need minimal changes.
 */
import type {
  AgentProvider,
  FinanceAdministration,
  FinanceAiModelChoice,
  FinanceAiModelWhere,
  FinanceDossier,
} from '@whombat/core';
import { hasUnconfirmedAiFields } from '@whombat/core/finance';
import { type ReceiptForm, receiptFormFrom } from './receiptModel';

/** Stable `<select>` value encoding a `(provider, model)` pair. */
export function aiModelKey(provider: AgentProvider, model: string): string {
  return `${provider}:${model}`;
}

/** Decodes a `<select>` value back into `{ provider, model }`, or null. */
export function parseAiModelKey(value: string): { provider: AgentProvider; model: string } | null {
  const at = value.indexOf(':');
  if (at <= 0) return null;
  const provider = value.slice(0, at);
  const model = value.slice(at + 1).trim();
  if ((provider !== 'claude' && provider !== 'codex' && provider !== 'local') || !model) return null;
  return { provider, model };
}

/** Finds the model choice matching a business's saved AI reading setting, or picks the box's suggested default. */
export function selectedAiModel(
  admin: Pick<FinanceAdministration, 'aiReading'>,
  models: readonly FinanceAiModelChoice[],
  defaultProvider: AgentProvider | null,
  defaultModel: string | null,
): FinanceAiModelChoice | null {
  const s = admin.aiReading;
  if (s?.provider && s.model) {
    const exact = models.find((m) => m.provider === s.provider && m.model === s.model);
    if (exact) return exact;
  }
  if (defaultProvider && defaultModel) {
    const def = models.find((m) => m.provider === defaultProvider && m.model === defaultModel);
    if (def) return def;
  }
  return models.find((m) => m.ready) ?? models[0] ?? null;
}

/** Translation key and values describing where a model runs (never parsed from prose). */
export function whereLineSpec(
  modelLabel: string,
  where: FinanceAiModelWhere,
): {
  key: 'fin.ai.where.localHost' | 'fin.ai.where.local' | 'fin.ai.where.gateway' | 'fin.ai.where.cloud';
  values: Record<string, string>;
} {
  if (where.kind === 'local') {
    if (where.host) {
      return { key: 'fin.ai.where.localHost', values: { model: modelLabel, host: where.host } };
    }
    return { key: 'fin.ai.where.local', values: { model: modelLabel } };
  }
  if (where.kind === 'gateway') {
    return {
      key: 'fin.ai.where.gateway',
      values: {
        model: modelLabel,
        vendor: where.host ?? 'cloud',
        gateway: where.label ?? 'AI gateway',
      },
    };
  }
  return {
    key: 'fin.ai.where.cloud',
    values: { model: modelLabel, vendor: where.label ?? 'cloud' },
  };
}

/** Cents as decimal string (`48.40`), matching `receiptModel.ts`. */
const asText = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? '' : (cents / 100).toFixed(2);

/**
 * Prefills 1c's receipt form from AI suggestions when the owner has not saved a typed receipt yet, and returns the
 * set of receipt form field keys that were populated by AI so each one renders its "AI" marker until confirmed.
 */
export function receiptAiPrefill(
  dossier: Pick<FinanceDossier, 'fields' | 'receipt' | 'aiRead' | 'evidence'>,
): { form: ReceiptForm; aiFields: Set<string> } {
  const base = receiptFormFrom({ dossier });
  const suggestion = !dossier.receipt ? dossier.aiRead?.receipt : null;
  if (!suggestion || suggestion.fields.length === 0) {
    // Even without a receipt suggestion object, mark fields whose dossier evidence is `'ai'`.
    const aiFields = new Set<string>();
    if (!dossier.receipt) {
      if (dossier.evidence['supplier.name']?.source === 'ai') aiFields.add('shop');
      if (dossier.evidence.issueDate?.source === 'ai') aiFields.add('date');
      if (dossier.evidence.totalGross?.source === 'ai') aiFields.add('total');
      if (dossier.evidence.totalVat?.source === 'ai' || dossier.evidence['vat.0.vat']?.source === 'ai')
        aiFields.add('vat');
    }
    return { form: base, aiFields };
  }

  const amounts = suggestion.vat?.kind === 'amounts' ? suggestion.vat.parts : null;
  const form: ReceiptForm = {
    shop: suggestion.shop ?? base.shop,
    date: suggestion.date ?? base.date,
    total:
      suggestion.total !== null && suggestion.total !== undefined ? asText(suggestion.total) : base.total,
    bought: suggestion.bought ?? base.bought,
    vatKind: suggestion.vat?.kind ?? base.vatKind,
    rate: amounts?.[0]?.rate ?? (suggestion.vat?.kind === 'rate' ? suggestion.vat.rate : base.rate),
    vat: amounts?.[0] ? asText(amounts[0].vat) : base.vat,
    second: amounts?.[1] ? { rate: amounts[1].rate, vat: asText(amounts[1].vat) } : base.second,
    horeca: suggestion.horeca ?? base.horeca,
    // Deduction choice is always left to the owner, never pre-checked by AI.
    deduct: false,
    giftFor: suggestion.giftFor ?? base.giftFor,
    hotelFood:
      suggestion.hotelFood !== null && suggestion.hotelFood !== undefined
        ? asText(suggestion.hotelFood)
        : base.hotelFood,
    stay: suggestion.stay ?? base.stay,
    shopAddress: suggestion.shopAddress ?? base.shopAddress,
    abroad: suggestion.abroad ?? base.abroad,
  };
  return { form, aiFields: new Set(suggestion.fields) };
}

/** Whether the Dossier review screen can offer a manual *Read with AI* button for this dossier. */
export function canOfferReadWithAi(
  dossier: Pick<FinanceDossier, 'status' | 'documents' | 'aiRead'>,
  admin: Pick<FinanceAdministration, 'aiReading'> | null | undefined,
): boolean {
  if (!admin?.aiReading?.enabled) return false;
  if (['booked', 'proposed', 'not_invoice', 'duplicate'].includes(dossier.status)) return false;
  if (dossier.aiRead?.status === 'reading') return false;
  const hasUbl = dossier.documents.some(
    (d) => d.role === 'ubl' || d.document.mediaType.toLowerCase().includes('xml'),
  );
  if (hasUbl) return false;
  return dossier.documents.some((d) => {
    const mt = d.document.mediaType.toLowerCase();
    return mt.startsWith('image/') || mt === 'application/pdf';
  });
}

/** Whether a dossier currently awaits owner confirmation of AI-read fields. */
export function dossierHasUnconfirmedAi(
  dossier: Pick<FinanceDossier, 'evidence' | 'aiRead' | 'receipt'>,
): boolean {
  return hasUnconfirmedAiFields(dossier);
}
