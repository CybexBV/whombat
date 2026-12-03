// i18n-ignore-file: Finance fixture model names and test data
/**
 * Fixture handlers for Finance AI reading (`finance.aiReadingModels`, `finance.aiReadingSet`,
 * `finance.dossiersReadWithAi`), kept in a separate file so `financeFixtures.ts` stays under the line cap.
 */
import type { FinanceAdministration, FinanceAiModelChoice, FinanceDossier } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { applyFinanceAiReport } from '@whombat/core/finance';

const f = api.finance;

export const FIXTURE_AI_MODELS: readonly FinanceAiModelChoice[] = [
  {
    provider: 'local',
    model: 'qwen2.5-vl-7b',
    label: 'Qwen 2.5 VL 7B',
    description: 'Local vision model on your network',
    isDefault: true,
    ready: true,
    where: { kind: 'local', label: 'Studio Ollama', host: '10.100.0.12:11434' },
  },
  {
    provider: 'claude',
    model: 'sonnet',
    label: 'Sonnet',
    description: 'Anthropic Claude Sonnet',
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
    ready: true,
    where: { kind: 'gateway', label: 'Cloudflare AI Gateway', host: 'OpenAI' },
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
    };
    if (a.version !== b.expectedVersion) return stale(a);
    a.aiReading = { enabled: b.enabled, provider: b.provider, model: b.model };
    a.version += 1;
    a.updatedAt = new Date().toISOString();
    return json({ administration: a });
  }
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
      existingKind: d.kind,
      existingFields: d.fields,
      existingEvidence: d.evidence,
      isReceipt: d.kind === 'receipt',
      baseCurrency: a?.baseCurrency ?? 'EUR',
      documentId: d.documents[0]?.document.id ?? 'fdc_fx000001',
      report:
        d.kind === 'receipt'
          ? {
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
              kind: 'purchase_invoice',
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
    d.kind = applied.kind;
    d.fields = applied.fields;
    d.evidence = applied.evidence;
    d.status = 'needs_review';
    d.problem = null;
    d.aiRead = {
      status: 'done',
      provider: setting.provider,
      model: setting.model,
      modelLabel: model?.label ?? setting.model,
      where: model?.where ?? { kind: 'cloud', label: 'Anthropic', host: null },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      problem: null,
      totalsCheck: applied.totalsCheck,
      receipt: applied.receipt,
      unconfirmedFields: applied.unconfirmedFields,
    };
    d.version += 1;
    d.updatedAt = new Date().toISOString();
    return json({ dossier: d, started: true });
  }
  return null;
}
