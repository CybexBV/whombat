/**
 * Pure web helpers for opt-in Finance AI reading (Settings → Finance, the document page, and the receipt form).
 * Kept in its own file so the other Finance model files stay small.
 */
import {
  type AgentProvider,
  type FinanceAdministration,
  type FinanceAiModelChoice,
  type FinanceAiModelWhere,
  type FinanceDossier,
  sameAiRoute,
} from '@whombat/core';
import { applyAiSuggestions, hasUnconfirmedAiFields } from '@whombat/core/finance';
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

/** The model a business's row shows: the one the owner saved, or the box's suggestion before they saved one. */
export interface AiModelPick {
  provider: AgentProvider;
  model: string;
  label: string;
  /** The box's listed model it is; null when the saved model isn't listed any more. */
  choice: FinanceAiModelChoice | null;
  /** The owner saved it for this business (on or off); false for the box's suggestion. */
  saved: boolean;
}

/**
 * The saved model for a business, listed or not: a saved model that is no longer listed stays the owner's choice and
 * shows as unavailable, never replaced by the box's default. Before anything is saved, the box's default suggestion.
 */
export function selectedAiModel(
  admin: Pick<FinanceAdministration, 'aiReading'>,
  models: readonly FinanceAiModelChoice[],
  defaultProvider: AgentProvider | null,
  defaultModel: string | null,
): AiModelPick | null {
  const s = admin.aiReading;
  if (s?.provider && s.model) {
    const listed = models.find((m) => m.provider === s.provider && m.model === s.model) ?? null;
    return {
      provider: s.provider,
      model: s.model,
      label: listed?.label ?? s.model,
      choice: listed,
      saved: true,
    };
  }
  const def =
    (defaultProvider && defaultModel
      ? models.find((m) => m.provider === defaultProvider && m.model === defaultModel)
      : undefined) ??
    models.find((m) => m.ready) ??
    models[0];
  return def
    ? { provider: def.provider, model: def.model, label: def.label, choice: def, saved: false }
    : null;
}

/**
 * Whether a business that reads with AI waits for the owner to agree again: the place its model runs now is not the
 * place they agreed to (or they switched on before Whombat kept that), so no document is sent until they do.
 */
export function aiRouteNeedsAgreeing(
  admin: Pick<FinanceAdministration, 'aiReading'>,
  pick: AiModelPick | null,
): boolean {
  if (!admin.aiReading?.enabled || !pick?.saved || !pick.choice?.where) return false;
  return !sameAiRoute(admin.aiReading.where, pick.choice.where);
}

export type WhereLineKey =
  | 'fin.ai.where.localHost'
  | 'fin.ai.where.local'
  | 'fin.ai.where.internet'
  | 'fin.ai.where.gateway'
  | 'fin.ai.where.cloud'
  | 'fin.ai.where.unreachable';

/**
 * Translation key and values saying where a model takes a document (never parsed from prose). Only a private address
 * on the owner's own network gets the words that the document stays there.
 */
export function whereLineSpec(
  modelLabel: string,
  where: FinanceAiModelWhere | null,
): { key: WhereLineKey; values: Record<string, string> } {
  if (!where) return { key: 'fin.ai.where.unreachable', values: { model: modelLabel } };
  if (where.kind === 'local') {
    if (where.host) {
      return { key: 'fin.ai.where.localHost', values: { model: modelLabel, host: where.host } };
    }
    return { key: 'fin.ai.where.local', values: { model: modelLabel } };
  }
  if (where.kind === 'internet') {
    return { key: 'fin.ai.where.internet', values: { model: modelLabel, host: where.host ?? '' } };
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
 * The receipt form filled from what AI read, while the receipt isn't typed yet, with the form's keys AI filled so each
 * shows its AI marker until the owner saves. Only the receipt's own suggestion counts: nothing else marks a field AI's.
 */
export function receiptAiPrefill(
  dossier: Pick<FinanceDossier, 'fields' | 'receipt' | 'aiRead' | 'evidence'>,
): { form: ReceiptForm; aiFields: Set<string> } {
  const base = receiptFormFrom({ dossier });
  const suggestion = !dossier.receipt ? dossier.aiRead?.receipt : null;
  if (!suggestion || suggestion.fields.length === 0) return { form: base, aiFields: new Set() };
  return receiptFormWith(base, suggestion);
}

/** `base` with a receipt suggestion's values in the fields the suggestion filled. */
export function receiptFormWith(
  base: ReceiptForm,
  suggestion: NonNullable<NonNullable<FinanceDossier['aiRead']>['receipt']>,
): { form: ReceiptForm; aiFields: Set<string> } {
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

/** Receipt form keys and the form fields each one fills (`vat` is the VAT choice with its rates and amounts). */
const RECEIPT_KEY_FIELDS: Record<string, readonly (keyof ReceiptForm)[]> = {
  shop: ['shop'],
  date: ['date'],
  total: ['total'],
  vat: ['vatKind', 'rate', 'vat', 'second'],
  bought: ['bought'],
  horeca: ['horeca'],
  giftFor: ['giftFor'],
  hotelFood: ['hotelFood'],
  stay: ['stay'],
  shopAddress: ['shopAddress'],
  abroad: ['abroad'],
};

/** The receipt form key a form field belongs to (its AI marker's), e.g. `rate` → `vat`. */
export function receiptKeyOf(field: keyof ReceiptForm): string {
  for (const [key, fields] of Object.entries(RECEIPT_KEY_FIELDS)) if (fields.includes(field)) return key;
  return field;
}

/**
 * A receipt suggestion that arrived while the form was open, filled into `keys` only (those the person hasn't typed
 * in): the rest of the form stays as they have it.
 */
export function receiptFormFilled(
  form: ReceiptForm,
  suggestion: NonNullable<NonNullable<FinanceDossier['aiRead']>['receipt']>,
  keys: readonly string[],
): ReceiptForm {
  const all = receiptFormWith(form, suggestion).form;
  const next: ReceiptForm = { ...form };
  const put = <K extends keyof ReceiptForm>(field: K) => {
    next[field] = all[field];
  };
  for (const key of keys) for (const field of RECEIPT_KEY_FIELDS[key] ?? []) put(field);
  return next;
}

/**
 * The dossier as its page shows it: AI's suggestions laid over the fields that are still empty, each marked AI's.
 * Confirm fields confirms exactly these (the server lays the same suggestions over the same version).
 */
export function withAiShown<D extends Pick<FinanceDossier, 'fields' | 'evidence' | 'aiRead'>>(
  dossier: D,
  documentId: string | null,
): D {
  if (!hasAiFieldSuggestions(dossier)) return dossier;
  const shown = applyAiSuggestions(dossier.fields, dossier.evidence, dossier.aiRead, 'ai', documentId);
  return { ...dossier, fields: shown.fields, evidence: shown.evidence };
}

/** Whether the document's page has AI values to show and confirm (a receipt's are confirmed in Type receipt). */
export function hasAiFieldSuggestions(dossier: Pick<FinanceDossier, 'aiRead'>): boolean {
  const ai = dossier.aiRead;
  return (ai?.suggested?.length ?? 0) > 0 || (ai?.suggestedVat?.length ?? 0) > 0;
}

/** Whether a receipt's AI suggestion waits to be checked in Type receipt. */
export function receiptAiWaits(dossier: Pick<FinanceDossier, 'aiRead' | 'receipt'>): boolean {
  const s = dossier.aiRead?.receipt;
  return !!s && s.fields.length > 0 && !dossier.receipt;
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
