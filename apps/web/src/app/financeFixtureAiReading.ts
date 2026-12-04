// i18n-ignore-file: Finance fixture model names and test data
/**
 * Fixture handlers for Finance AI reading (`finance.aiReadingModels`, `finance.aiReadingSet`,
 * `finance.dossiersReadWithAi`), kept in a separate file so `financeFixtures.ts` stays under the line cap.
 */
import {
  type FinanceAdministration,
  type FinanceAiModelChoice,
  type FinanceAiModelWhere,
  type FinanceDossier,
  sameAiRoute,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  applyAiSuggestions,
  applyFinanceAiReport,
  hasUnconfirmedAiFields,
  withoutAiSuggestions,
} from '@whombat/core/finance';

const f = api.finance;

export const FIXTURE_AI_MODELS: readonly FinanceAiModelChoice[] = [
  {
    provider: 'local',
    model: 'qwen2.5-vl-7b',
    label: 'Qwen 2.5 VL 7B',
    description: 'Local vision model on your network',
    isDefault: true,
    ready: true,
    where: {
      kind: 'local',
      label: 'Studio Ollama',
      host: 'http://10.100.0.12:11434/v1',
      id: 'http://10.100.0.12:11434/v1',
    },
  },
  {
    provider: 'claude',
    model: 'sonnet',
    label: 'Sonnet',
    description: 'Anthropic Claude Sonnet',
    isDefault: true,
    ready: true,
    where: { kind: 'cloud', label: 'Anthropic', host: null, id: 'cloud:Anthropic' },
  },
  {
    provider: 'codex',
    model: 'gpt-5.4',
    label: 'GPT-5.4',
    description: 'OpenAI GPT-5.4',
    isDefault: true,
    ready: true,
    where: {
      kind: 'gateway',
      label: 'Cloudflare AI Gateway',
      host: 'OpenAI',
      address: 'https://gateway.example.com/v1',
      id: 'gateway:con_fxgateway:OpenAI:https://gateway.example.com:443/v1',
    },
  },
];

export async function handleFixtureAiReading(args: {
  epId: string;
  params: Record<string, string>;
  req: Request;
  admins: FinanceAdministration[];
  dossiers: FinanceDossier[];
  json: (body: unknown, status?: number) => Response;
  notFound: () => Response;
  stale: (current: unknown) => Response;
}): Promise<Response | null> {
  const { epId, params, req, admins, dossiers, json, notFound, stale } = args;
  if (epId === f.aiReadingModels.id) {
    return json({
      models: FIXTURE_AI_MODELS,
      defaultProvider: 'claude',
      defaultModel: 'sonnet',
    });
  }
  if (epId === f.aiReadingSet.id) {
    const a = admins.find((x) => x.id === params.administrationId);
    if (!a) return notFound();
    const text = await req.text();
    const b = (text ? JSON.parse(text) : {}) as {
      expectedVersion: number;
      enabled: boolean;
      provider: FinanceAiModelChoice['provider'] | null;
      model: string | null;
      where?: FinanceAiModelWhere | null;
    };
    if (a.version !== b.expectedVersion) return stale(a);
    // As the box does: switching on carries the place the owner was shown, refused when the model goes elsewhere now.
    const now = FIXTURE_AI_MODELS.find((m) => m.provider === b.provider && m.model === b.model)?.where;
    if (b.enabled && now && !sameAiRoute(b.where, now))
      return json(
        {
          error: {
            code: 'conflict',
            message: 'This model now sends documents somewhere else.',
            details: { code: 'ai_route_changed', where: now },
          },
        },
        409,
      );
    // As the box does: switching on agrees to where the model runs now; off keeps the pick (or the one picked while off).
    const saved = a.aiReading;
    const pick =
      b.provider && b.model
        ? { provider: b.provider, model: b.model }
        : { provider: saved?.provider ?? null, model: saved?.model ?? null };
    const listed = FIXTURE_AI_MODELS.find((m) => m.provider === pick.provider && m.model === pick.model);
    const same = pick.provider === saved?.provider && pick.model === saved?.model;
    a.aiReading = b.enabled
      ? { enabled: true, ...pick, where: listed?.where ?? null }
      : { enabled: false, ...pick, where: same ? (saved?.where ?? null) : null };
    a.version += 1;
    a.updatedAt = new Date().toISOString();
    return json({ administration: a });
  }
  if (epId === f.receiptDropEarly.id) return json({ dropped: true });
  if (epId === f.dossiersReadWithAi.id) {
    const d = dossiers.find((x) => x.id === params.dossierId);
    if (!d) return notFound();
    const a = admins.find((x) => x.id === d.administrationId);
    const setting = a?.aiReading;
    if (!setting?.enabled || !setting.provider || !setting.model) {
      return json(
        { error: { code: 'conflict', message: 'AI reading is off.', details: { code: 'not_ready' } } },
        409,
      );
    }
    const model =
      FIXTURE_AI_MODELS.find((m) => m.provider === setting.provider && m.model === setting.model) ??
      FIXTURE_AI_MODELS[0];
    const applied = applyFinanceAiReport({
      existingFields: d.fields,
      existingEvidence: d.evidence,
      isReceipt: d.kind === 'receipt',
      baseCurrency: a?.baseCurrency ?? 'EUR',
      report:
        d.kind === 'receipt'
          ? {
              fields: { currency: 'EUR' },
              receipt: {
                shop: 'Tankstation Voorbeeld',
                date: '2026-09-21',
                total: 6050,
                vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
                bought: 'fuel',
                shopAddress: true,
                abroad: false,
              },
            }
          : {
              fields: {
                documentType: 'invoice',
                invoiceNumber: 'SCAN-2026-014',
                issueDate: '2026-09-21',
                currency: 'EUR',
                supplier: { name: 'Voorbeeld Drukkerij B.V.', vatId: 'NL000099998B57' },
                totalNet: 10000,
                totalVat: 2100,
                totalGross: 12100,
              },
            },
    });
    // Suggestions only, as the box keeps them: the fields stay as they are until the owner confirms.
    d.aiRead = {
      status: 'done',
      provider: setting.provider,
      model: setting.model,
      modelLabel: model?.label ?? setting.model,
      where: model?.where ?? { kind: 'cloud', label: 'Anthropic', host: null },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      problem: applied.unreadable ? 'unreadable' : null,
      totalsCheck: applied.unreadable ? null : applied.totalsCheck,
      receipt: applied.receipt,
      unconfirmedFields: applied.unconfirmedFields,
      suggested: applied.suggested,
      suggestedVat: applied.suggestedVat,
      coverage: null,
    };
    d.version += 1;
    d.updatedAt = new Date().toISOString();
    return json({ dossier: d, started: true });
  }
  return null;
}

/**
 * As the box settles what AI suggested: a fields save made with them in view (`fields`), or the owner's yes on the page
 * that shows them (`ready`), which takes them in as the owner's. A receipt's is settled only by typing the receipt: its
 * yes is refused (the answer to send back).
 */
export function settleFixtureAi(
  d: FinanceDossier,
  how: 'fields' | 'ready' | null,
  json: (body: unknown, status?: number) => Response,
): Response | null {
  const ai = d.aiRead;
  if (!how || !ai || !hasUnconfirmedAiFields(d)) return null;
  if (how === 'fields') {
    d.aiRead = { ...ai, suggested: [], suggestedVat: [], unconfirmedFields: [] };
    return null;
  }
  if (d.kind === 'receipt' && ai.receipt && !d.receipt)
    return json(
      {
        error: {
          code: 'conflict',
          message: 'Type the receipt first: it shows what AI read.',
          details: { code: 'not_ready' },
        },
      },
      409,
    );
  const applied = applyAiSuggestions(d.fields, d.evidence, ai, 'person', null);
  d.fields = applied.fields;
  d.evidence = applied.evidence;
  d.aiRead = withoutAiSuggestions(ai);
  return null;
}
