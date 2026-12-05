/**
 * Pure web helpers for opt-in Finance AI reading (Settings → Finance, the document page, and the receipt form).
 * Kept in its own file so the other Finance model files stay small.
 */
import {
  type AgentProvider,
  type FinanceAdministration,
  type FinanceAiModelChoice,
  type FinanceAiModelWhere,
  type FinanceAiWaitingCounts,
  type FinanceDossier,
  type FinanceDossierAiConsent,
  type FinanceTodoItem,
  sameAiRoute,
} from '@whombat/core';
import {
  administrationMayOwnOn,
  applyAiSuggestions,
  currencyExponent,
  hasUnconfirmedAiFields,
  minorToDecimal,
  receiptSuggestionInCurrency,
  receiptSuggestionKept,
  requiredMissing,
  shopAbroadByEvidence,
} from '@whombat/core/finance';
import { changeReceiptForm, type ReceiptForm, receiptFormFrom } from './receiptModel';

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

/** A listed model as a pick (`aiModelKey`'s value); null when the key isn't one of the box's models. */
export function pickOf(key: string, models: readonly FinanceAiModelChoice[]): AiModelPick | null {
  const parsed = parseAiModelKey(key);
  const listed = parsed
    ? models.find((m) => m.provider === parsed.provider && m.model === parsed.model)
    : undefined;
  return listed
    ? { provider: listed.provider, model: listed.model, label: listed.label, choice: listed, saved: false }
    : null;
}

/**
 * What a model's option is named by, where it runs: Claude or ChatGPT, and a model on the network by where its address
 * is — the owner's own network only for a private address, the internet for any other, and plain "your own model" when
 * Whombat can't reach it to tell.
 */
export function aiModelSourceKey(m: {
  provider: AgentProvider;
  where?: FinanceAiModelWhere | null;
}):
  | 'fin.ai.provider.claude'
  | 'fin.ai.provider.codex'
  | 'fin.ai.provider.local'
  | 'fin.ai.provider.internet'
  | 'fin.ai.provider.own' {
  if (m.provider !== 'local') return `fin.ai.provider.${m.provider}`;
  if (m.where?.kind === 'local') return 'fin.ai.provider.local';
  if (m.where?.kind === 'internet') return 'fin.ai.provider.internet';
  return 'fin.ai.provider.own';
}

export type WhereLineKey =
  | 'fin.ai.where.localHost'
  | 'fin.ai.where.local'
  | 'fin.ai.where.internet'
  | 'fin.ai.where.gateway'
  | 'fin.ai.where.gatewayAt'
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
    const values = { model: modelLabel, vendor: where.host ?? 'cloud', gateway: where.label ?? 'AI gateway' };
    // The gateway's address is part of the place the owner agrees to.
    return where.address
      ? { key: 'fin.ai.where.gatewayAt', values: { ...values, address: where.address } }
      : { key: 'fin.ai.where.gateway', values };
  }
  return {
    key: 'fin.ai.where.cloud',
    values: { model: modelLabel, vendor: where.label ?? 'cloud' },
  };
}

type ReceiptSuggestion = NonNullable<NonNullable<FinanceDossier['aiRead']>['receipt']>;

/**
 * A receipt dossier's AI suggestion as the form may use it: none once the receipt is typed or the dossier isn't a
 * receipt any more, and never for what the document's own reading found (the PDF reader's, an e-invoice's): those stay
 * the form's values.
 */
export function keptReceiptSuggestion(
  dossier: Pick<FinanceDossier, 'fields' | 'receipt' | 'aiRead' | 'evidence'> & {
    kind?: FinanceDossier['kind'];
  },
): ReceiptSuggestion | null {
  const suggestion = dossier.aiRead?.receipt;
  if (!suggestion || dossier.receipt || (dossier.kind !== undefined && dossier.kind !== 'receipt'))
    return null;
  return receiptSuggestionKept(suggestion, dossier.fields, dossier.evidence);
}

/**
 * The receipt form filled from what AI read, while the receipt isn't typed yet, with the form's keys AI filled so each
 * shows its AI marker until the owner saves. Only the receipt's own suggestion counts: nothing else marks a field AI's.
 */
export function receiptAiPrefill(
  dossier: Pick<FinanceDossier, 'fields' | 'receipt' | 'aiRead' | 'evidence'> & {
    kind?: FinanceDossier['kind'];
  },
): { form: ReceiptForm; aiFields: Set<string> } {
  const base = receiptFormFrom({ dossier });
  const suggestion = keptReceiptSuggestion(dossier);
  if (!suggestion || suggestion.fields.length === 0) return { form: base, aiFields: new Set() };
  return receiptFormWith(base, suggestion);
}

/**
 * `base` with a receipt suggestion's values in the fields the suggestion filled, under the receipt form's own rules: the
 * form's currency wins (typed, read on the document, or picked), else the one AI read comes with its amounts, which are
 * written in its decimals, and amounts read in another currency aren't filled; AI choosing *Hotel* goes through the
 * form's own kind change, so the whole bill's VAT goes as when the owner picks it, and a hotel bill's VAT as read is
 * never the room's alone; a shop the receipt's own evidence places abroad stays abroad; the deduction is always the
 * owner's choice.
 */
export function receiptFormWith(
  base: ReceiptForm,
  read: ReceiptSuggestion,
): { form: ReceiptForm; aiFields: Set<string> } {
  const suggestion = receiptSuggestionInCurrency(read, base.currency);
  const currency = base.currency || suggestion.currency || '';
  const exponent = currencyExponent(currency || null);
  const asText = (minor: number) => minorToDecimal(minor, exponent);
  const aiFields = new Set(suggestion.fields);
  const bought = suggestion.bought ?? base.bought;
  const vat = bought === 'hotel' ? null : (suggestion.vat ?? null);
  if (!vat) aiFields.delete('vat');
  const amounts = vat?.kind === 'amounts' ? vat.parts : null;
  const rate = amounts?.[0]?.rate ?? (vat?.kind === 'rate' ? vat.rate : null);
  const form: ReceiptForm = {
    ...base,
    shop: suggestion.shop ?? base.shop,
    date: suggestion.date ?? base.date,
    currency,
    total: typeof suggestion.total === 'number' ? asText(suggestion.total) : base.total,
    ...(vat
      ? {
          vatKind: vat.kind,
          rate: rate ?? base.rate,
          vat: amounts?.[0] ? asText(amounts[0].vat) : base.vat,
          second: amounts?.[1] ? { rate: amounts[1].rate, vat: asText(amounts[1].vat) } : null,
          rateChosen: rate !== null || base.rateChosen,
          // Read on the document: switching to Hotel clears it, as for what the PDF reader read.
          vatWholeBill: amounts !== null,
        }
      : {}),
    horeca: suggestion.horeca ?? base.horeca,
    // Deduction choice is always left to the owner, never pre-checked by AI.
    deduct: false,
    giftFor: suggestion.giftFor ?? base.giftFor,
    hotelFood:
      typeof suggestion.hotelFood === 'number' && suggestion.hotelFood > 0
        ? asText(suggestion.hotelFood)
        : base.hotelFood,
    stay: suggestion.stay ?? base.stay,
    shopAddress: suggestion.shopAddress ?? base.shopAddress,
    abroad: (suggestion.abroad ?? base.abroad) || shopAbroadByEvidence(base.shopCountry),
  };
  if (!(typeof suggestion.hotelFood === 'number' && suggestion.hotelFood > 0)) aiFields.delete('hotelFood');
  return { form: changeReceiptForm(form, bought !== base.bought ? { bought } : {}), aiFields };
}

/** Receipt form keys and the form fields each one fills (`vat` is the VAT choice with its rates and amounts). */
const RECEIPT_KEY_FIELDS: Record<string, readonly (keyof ReceiptForm)[]> = {
  shop: ['shop'],
  date: ['date'],
  currency: ['currency'],
  total: ['total'],
  vat: ['vatKind', 'rate', 'vat', 'second', 'rateChosen', 'vatWholeBill'],
  bought: ['bought'],
  horeca: ['horeca'],
  giftFor: ['giftFor'],
  hotelFood: ['hotelFood', 'hotelFoodNone'],
  stay: ['stay'],
  shopAddress: ['shopAddress'],
  abroad: ['abroad'],
};

/**
 * The form after the person picked another currency. The amounts AI filled (its keys in `aiKeys`, which the person
 * hasn't changed) are written in the currency AI read them in, the form's until now: they are emptied for the person to
 * type as printed, and lose their AI marker. Amounts the person typed stay. Says which keys it emptied.
 */
export function receiptCurrencyChanged(
  form: ReceiptForm,
  currency: string,
  aiKeys: ReadonlySet<string>,
): { form: ReceiptForm; cleared: string[] } {
  const next = changeReceiptForm(form, { currency });
  if (currency === form.currency) return { form: next, cleared: [] };
  const cleared: string[] = [];
  if (aiKeys.has('total') && next.total !== '') {
    next.total = '';
    cleared.push('total');
  }
  if (aiKeys.has('vat') && next.vatKind === 'amounts') {
    next.vat = '';
    next.second = next.second ? { ...next.second, vat: '' } : null;
    cleared.push('vat');
  }
  if (aiKeys.has('hotelFood') && next.hotelFood !== '') {
    next.hotelFood = '';
    cleared.push('hotelFood');
  }
  return { form: next, cleared };
}

/** The receipt form key a form field belongs to (its AI marker's), e.g. `rate` → `vat`. */
export function receiptKeyOf(field: keyof ReceiptForm): string {
  for (const [key, fields] of Object.entries(RECEIPT_KEY_FIELDS)) if (fields.includes(field)) return key;
  return field;
}

/**
 * A receipt suggestion that arrived while the form was open, filled into `keys` only (those the person hasn't typed
 * in): the rest of the form stays as they have it. The kind that will show is settled first (the person's choice wins
 * over AI's), so the VAT filled is the one that kind takes: never the whole bill's under *Hotel*. *Hotel* goes through
 * the form's own kind change. Says which keys it filled (a hotel bill's VAT isn't one), and which keys' values that
 * change cleared (`vat`: the whole bill's VAT).
 */
export function receiptFormFilled(
  form: ReceiptForm,
  suggestion: ReceiptSuggestion,
  keys: readonly string[],
): { form: ReceiptForm; keys: string[]; cleared: string[] } {
  const bought = keys.includes('bought') ? (suggestion.bought ?? form.bought) : form.bought;
  const all = receiptFormWith(form, { ...suggestion, bought });
  const next: ReceiptForm = { ...form };
  const put = <K extends keyof ReceiptForm>(field: K) => {
    next[field] = all.form[field];
  };
  const filled = keys.filter((key) => all.aiFields.has(key));
  for (const key of filled)
    if (key !== 'bought') for (const field of RECEIPT_KEY_FIELDS[key] ?? []) put(field);
  const out = changeReceiptForm(next, bought !== form.bought ? { bought } : {});
  const cleared = next.vat !== '' && out.vat === '' ? ['vat'] : [];
  return { form: out, keys: filled.filter((k) => !cleared.includes(k)), cleared };
}

/**
 * A receipt suggestion arriving in an open form: it fills what the person hasn't typed and what the form doesn't hold
 * from elsewhere (*Add receipt*'s bank line: its amount and day). A receipt in another currency than the line's prints
 * another amount than the line's: its amount as printed comes from the suggestion, or is left for the owner to type,
 * as for any receipt in another currency; the line's day stays.
 */
export function receiptSuggestionArrived(
  form: ReceiptForm,
  suggestion: ReceiptSuggestion,
  opts: { typed: ReadonlySet<string>; held?: readonly string[]; lineCurrency?: string | null },
): { form: ReceiptForm; keys: string[]; cleared: string[] } {
  const held = new Set(opts.held ?? []);
  const currency = form.currency || (opts.typed.has('currency') ? '' : (suggestion.currency ?? ''));
  const lineForeign =
    !!opts.lineCurrency &&
    !!currency &&
    currency !== opts.lineCurrency &&
    held.has('total') &&
    !opts.typed.has('total');
  const keys = suggestion.fields.filter(
    (k) => !opts.typed.has(k) && !(held.has(k) && !(lineForeign && k === 'total')),
  );
  return receiptFormFilled(lineForeign ? { ...form, total: '' } : form, suggestion, keys);
}

/**
 * The form with what a suggestion filled in `keys` put back as it was before (`baseline`): another photo was picked,
 * and the first one's values mustn't go with it. What the person typed stays.
 */
export function receiptFormCleared(
  form: ReceiptForm,
  baseline: ReceiptForm,
  keys: Iterable<string>,
): ReceiptForm {
  const next: ReceiptForm = { ...form };
  const put = <K extends keyof ReceiptForm>(field: K) => {
    next[field] = baseline[field];
  };
  for (const key of keys) for (const field of RECEIPT_KEY_FIELDS[key] ?? []) put(field);
  return changeReceiptForm(next, {});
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
export function receiptAiWaits(dossier: Pick<FinanceDossier, 'aiRead' | 'receipt' | 'kind'>): boolean {
  const s = dossier.aiRead?.receipt;
  return dossier.kind === 'receipt' && !!s && s.fields.length > 0 && !dossier.receipt;
}

/** Whether the Dossier review screen can offer a manual *Read with AI* button for this dossier. */
export function canOfferReadWithAi(
  dossier: Pick<FinanceDossier, 'status' | 'documents' | 'aiRead' | 'receipt'>,
  admin: Pick<FinanceAdministration, 'aiReading'> | null | undefined,
  aiConsent?: FinanceDossierAiConsent | null,
): boolean {
  const consented = admin ? admin.aiReading?.enabled === true : aiConsent?.status === 'consented';
  if (!consented) return false;
  if (['booked', 'proposed', 'not_invoice', 'duplicate'].includes(dossier.status)) return false;
  // A typed receipt is the owner's own reading; a read waiting for the update starts by itself.
  if (dossier.receipt) return false;
  if (dossier.aiRead?.status === 'reading' || dossier.aiRead?.problem === 'not_yet') return false;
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

/**
 * Notice shown on an unrouted document's page when AI reading couldn't run because one or more businesses its source
 * serves have AI reading off, or use different models or places. Null once routed, consented, settled or already read.
 */
export function dossierSharedAiNotice(
  dossier: Pick<
    FinanceDossier,
    'status' | 'kind' | 'documents' | 'aiRead' | 'receipt' | 'setAside' | 'problem' | 'fields'
  >,
  admin: Pick<FinanceAdministration, 'aiReading'> | null | undefined,
  aiConsent: FinanceDossierAiConsent | null | undefined,
):
  | { status: 'off'; offAdministrationIds: string[] }
  | { status: 'differs'; administrationIds: string[] }
  | null {
  if (admin || !aiConsent || aiConsent.status === 'consented') return null;
  if (dossier.setAside || dossier.receipt) return null;
  if (['booked', 'proposed', 'not_invoice', 'duplicate', 'error'].includes(dossier.status)) return null;
  if (dossier.aiRead?.status === 'reading' || dossier.aiRead?.status === 'done') return null;
  const hasUbl = dossier.documents.some(
    (d) => d.role === 'ubl' || d.document.mediaType.toLowerCase().includes('xml'),
  );
  if (hasUbl) return null;
  const hasReadable = dossier.documents.some((d) => {
    const mt = d.document.mediaType.toLowerCase();
    return mt.startsWith('image/') || mt === 'application/pdf';
  });
  if (!hasReadable) return null;

  if (aiConsent.status === 'differs') {
    return { status: 'differs', administrationIds: aiConsent.administrationIds };
  }
  const partiallyOn = aiConsent.offAdministrationIds.length < aiConsent.administrationIds.length;
  const needsReading =
    dossier.problem === 'no_text' ||
    (dossier.problem === null &&
      requiredMissing(
        dossier.kind === 'receipt' ? { ...dossier.fields, documentType: 'receipt' } : dossier.fields,
      ).length > 0);
  if (!partiallyOn && !needsReading) return null;
  return { status: 'off', offAdministrationIds: aiConsent.offAdministrationIds };
}

/** Disjoint breakdown fragments for Settings' waiting-documents summary (zero counts omitted). */
export function waitingBreakdownSpecs(waiting: FinanceAiWaitingCounts): {
  key:
    | 'fin.ai.wait.unreadable'
    | 'fin.ai.wait.noSupplier'
    | 'fin.ai.wait.missingFields'
    | 'fin.ai.wait.missingOther';
  count: number;
}[] {
  const parts: {
    key:
      | 'fin.ai.wait.unreadable'
      | 'fin.ai.wait.noSupplier'
      | 'fin.ai.wait.missingFields'
      | 'fin.ai.wait.missingOther';
    count: number;
  }[] = [];
  if (waiting.unreadable > 0) parts.push({ key: 'fin.ai.wait.unreadable', count: waiting.unreadable });
  if (waiting.noSupplier > 0) parts.push({ key: 'fin.ai.wait.noSupplier', count: waiting.noSupplier });
  if (waiting.missingFields > 0) {
    parts.push({
      key: waiting.noSupplier > 0 ? 'fin.ai.wait.missingOther' : 'fin.ai.wait.missingFields',
      count: waiting.missingFields,
    });
  }
  return parts;
}

/** Formats a list of business ids by their short names in the page's language (`A and B` / `A en B`). */
export function formatBusinessList(
  ids: readonly string[],
  admins: readonly Pick<FinanceAdministration, 'id' | 'name'>[],
  locale: string,
): string {
  const byId = new Map(admins.map((a) => [a.id, a.name]));
  const ordered = [
    ...admins.filter((a) => ids.includes(a.id)).map((a) => a.name),
    ...ids.filter((id) => !byId.has(id)),
  ];
  if (ordered.length <= 1) return ordered[0] ?? '';
  try {
    return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(ordered);
  } catch {
    return ordered.join(', ');
  }
}

/** Storage key prefix for dismissed To do AI-reading hints, kept per burrow in `localStorage`. */
export const TODO_AI_HINT_STORAGE_PREFIX = 'whombat:finance:ai-hint:';

/** Scope key for unrouted staging items in To do's AI-reading hint. */
export const TODO_AI_HINT_STAGING = 'staging';

/** Whether a To do item is an unreadable scan or check-fields dossier that AI reading could help with. */
export function isTodoAiHintItem(item: Pick<FinanceTodoItem, 'question' | 'dossier'>): boolean {
  const reason = item.question?.reason;
  if (reason === 'check_fields') return true;
  if (reason === 'unreadable') return item.dossier?.status !== 'error';
  return false;
}

/**
 * The business (or `'staging'`) a To do item's calm AI-reading hint belongs to when AI reading is off, or null when
 * AI reading is already on or the item isn't one AI reading helps with. A document waiting for its business counts only
 * the businesses it can be for, as the box's consent does: one that stopped before its known day can't be its buyer, so
 * its AI reading being off doesn't hold the document back; an undated one may be a stopped business's last invoice.
 */
export function todoAiHintScope(
  item: Pick<FinanceTodoItem, 'administrationId' | 'question' | 'dossier'>,
  admins: readonly Pick<FinanceAdministration, 'id' | 'aiReading' | 'endedOn'>[],
): string | null {
  if (!isTodoAiHintItem(item)) return null;
  if (item.administrationId) {
    const admin = admins.find((a) => a.id === item.administrationId);
    if (!admin || admin.aiReading?.enabled === true) return null;
    return admin.id;
  }
  const day = item.dossier?.issueDate ?? null;
  const candidates = admins.filter((a) => administrationMayOwnOn(a, day));
  if (candidates.length === 0 || candidates.every((a) => a.aiReading?.enabled === true)) return null;
  return TODO_AI_HINT_STAGING;
}

/**
 * Picks at most one To do row per business (and once for staging) to carry the calm AI-reading hint: the first
 * eligible row whose business has AI reading off and hasn't been dismissed.
 */
export function todoAiHintRows(
  items: readonly Pick<FinanceTodoItem, 'key' | 'administrationId' | 'question' | 'dossier'>[],
  admins: readonly Pick<FinanceAdministration, 'id' | 'aiReading' | 'endedOn'>[],
  dismissed: ReadonlySet<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Set<string>();
  for (const item of items) {
    const scope = todoAiHintScope(item, admins);
    if (!scope || dismissed.has(scope) || seen.has(scope)) continue;
    seen.add(scope);
    out.set(item.key, scope);
  }
  return out;
}

/** Reads dismissed To do AI-reading hint scopes for a burrow from `localStorage`. */
export function readDismissedAiHints(burrow: string): Set<string> {
  try {
    if (typeof window === 'undefined') return new Set();
    const raw = window.localStorage.getItem(`${TODO_AI_HINT_STORAGE_PREFIX}${burrow}`);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === 'string' && v.length > 0));
  } catch {
    return new Set();
  }
}

/** Persists dismissed To do AI-reading hint scopes for a burrow in `localStorage`. */
export function writeDismissedAiHints(burrow: string, scopes: ReadonlySet<string>): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(`${TODO_AI_HINT_STORAGE_PREFIX}${burrow}`, JSON.stringify([...scopes]));
  } catch {
    // Storage may be unavailable in private browsing; ignore quietly.
  }
}
