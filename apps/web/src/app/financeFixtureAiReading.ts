// i18n-ignore-file: Finance fixture model names and test data
/**
 * Fixture handlers for Finance AI reading (`finance.aiReadingModels`, `finance.aiReadingSet`,
 * `finance.dossiersReadWithAi`), kept in a separate file so `financeFixtures.ts` stays under the line cap.
 */
import {
  FINANCE_AI_READ_WAITING_MAX,
  type FinanceAdministration,
  type FinanceAiModelChoice,
  type FinanceAiModelWhere,
  type FinanceAiSharedBlocked,
  type FinanceAiWaitingCounts,
  type FinanceDossier,
  type FinanceDossierAiConsent,
  type FinanceMailSource,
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

function fixtureGoverningAdminIds(d: FinanceDossier, mail: readonly FinanceMailSource[]): string[] {
  if (d.administrationId) return [d.administrationId];
  const hasMail = d.documents.some((entry) => entry.document.source === 'mail');
  if (!hasMail) return [];
  const ids = new Set<string>();
  for (const m of mail) for (const id of m.administrationIds) ids.add(id);
  return [...ids].sort();
}

function evaluateFixtureConsent(
  adminIds: readonly string[],
  admins: readonly FinanceAdministration[],
):
  | {
      status: 'consented';
      adminIds: string[];
      setting: NonNullable<FinanceAdministration['aiReading']>;
      baseCurrency: string;
    }
  | {
      status: 'off';
      adminIds: string[];
      offAdminIds: string[];
      onAdminIds: string[];
    }
  | {
      status: 'differs';
      adminIds: string[];
    }
  | null {
  if (adminIds.length === 0) return null;
  const sorted = [...adminIds].sort();
  const byId = new Map(admins.map((a) => [a.id, a]));
  const offAdminIds: string[] = [];
  const onAdmins: Array<{
    id: string;
    setting: NonNullable<FinanceAdministration['aiReading']>;
    baseCurrency: string;
  }> = [];
  for (const id of sorted) {
    const a = byId.get(id);
    const s = a?.aiReading;
    if (a && s?.enabled && s.provider && s.model && s.where) {
      onAdmins.push({ id, setting: s, baseCurrency: a.baseCurrency });
    } else {
      offAdminIds.push(id);
    }
  }
  if (offAdminIds.length > 0) {
    return {
      status: 'off',
      adminIds: sorted,
      offAdminIds,
      onAdminIds: onAdmins.map((x) => x.id),
    };
  }
  const first = onAdmins[0];
  if (!first) return null;
  for (let i = 1; i < onAdmins.length; i++) {
    const cur = onAdmins[i];
    if (
      !cur ||
      cur.setting.provider !== first.setting.provider ||
      cur.setting.model !== first.setting.model ||
      !sameAiRoute(cur.setting.where, first.setting.where)
    ) {
      return { status: 'differs', adminIds: sorted };
    }
  }
  return {
    status: 'consented',
    adminIds: sorted,
    setting: first.setting,
    baseCurrency: first.baseCurrency,
  };
}

/** Shared-source AI consent for an unrouted fixture dossier (`null` once routed or when no shared source governs). */
export function fixtureDossierAiConsent(
  d: FinanceDossier,
  admins: readonly FinanceAdministration[],
  mail: readonly FinanceMailSource[],
): FinanceDossierAiConsent | null {
  if (d.administrationId !== null) return null;
  const adminIds = fixtureGoverningAdminIds(d, mail);
  const res = evaluateFixtureConsent(adminIds, admins);
  if (!res) return null;
  if (res.status === 'off') {
    return {
      status: 'off',
      administrationIds: res.adminIds,
      offAdministrationIds: res.offAdminIds,
    };
  }
  return { status: res.status, administrationIds: res.adminIds };
}

function hasReadableFixtureDoc(d: FinanceDossier): boolean {
  const isXml = (m: string, name: string) =>
    m === 'application/xml' || m === 'text/xml' || name.toLowerCase().endsWith('.xml');
  if (d.documents.some((e) => isXml(e.document.mediaType, e.document.name))) return false;
  return d.documents.some(
    (e) => e.document.mediaType === 'application/pdf' || e.document.mediaType.startsWith('image/'),
  );
}

type WaitingCategory = 'unreadable' | 'noSupplier' | 'missingFields';

function fixtureWaitingCategory(d: FinanceDossier): WaitingCategory | null {
  if (d.status !== 'new' && d.status !== 'needs_review') return null;
  if (d.setAside || d.proposalId !== null || d.receipt) return null;
  if (d.aiRead?.status === 'done' || d.aiRead?.status === 'reading') return null;
  if (Object.values(d.evidence).some((e) => e.source === 'person')) return null;
  if (!hasReadableFixtureDoc(d)) return null;
  if (d.problem === 'no_text') return 'unreadable';
  if (d.problem !== null) return null;
  if (!d.fields.supplier.name) return 'noSupplier';
  if (!d.fields.invoiceNumber || !d.fields.issueDate || d.fields.totalGross === null || !d.fields.currency) {
    return 'missingFields';
  }
  return null;
}

/** Counts waiting documents and shared-source blocks across the fixture world, matching the server's rules. */
export function fixtureWaitingInfo(
  admins: readonly FinanceAdministration[],
  dossiers: readonly FinanceDossier[],
  mail: readonly FinanceMailSource[],
): {
  waiting: FinanceAiWaitingCounts;
  sharedBlocked: FinanceAiSharedBlocked[];
  eligible: Array<{
    dossier: FinanceDossier;
    setting: NonNullable<FinanceAdministration['aiReading']>;
    baseCurrency: string;
  }>;
} {
  const waiting: FinanceAiWaitingCounts = { total: 0, unreadable: 0, noSupplier: 0, missingFields: 0 };
  const blockedByKey = new Map<string, FinanceAiSharedBlocked>();
  const eligible: Array<{
    dossier: FinanceDossier;
    setting: NonNullable<FinanceAdministration['aiReading']>;
    baseCurrency: string;
  }> = [];
  const ordered = [...dossiers].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  for (const d of ordered) {
    const category = fixtureWaitingCategory(d);
    if (!category) continue;
    const adminIds = fixtureGoverningAdminIds(d, mail);
    const consent = evaluateFixtureConsent(adminIds, admins);
    if (!consent) continue;
    if (consent.status === 'consented') {
      const model = FIXTURE_AI_MODELS.find(
        (m) => m.provider === consent.setting.provider && m.model === consent.setting.model,
      );
      if (!model?.ready || !sameAiRoute(consent.setting.where, model.where)) continue;
      waiting.total += 1;
      waiting[category] += 1;
      eligible.push({ dossier: d, setting: consent.setting, baseCurrency: consent.baseCurrency });
    } else if (d.administrationId === null && adminIds.length >= 2) {
      if (consent.status === 'off' && consent.onAdminIds.length === 0) continue;
      const offIds = consent.status === 'off' ? consent.offAdminIds : [];
      const key = `${consent.adminIds.join(',')}|${consent.status}|${offIds.join(',')}`;
      const existing = blockedByKey.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        blockedByKey.set(key, {
          administrationIds: consent.adminIds,
          reason: consent.status,
          offAdministrationIds: offIds,
          count: 1,
        });
      }
    }
  }
  return { waiting, sharedBlocked: [...blockedByKey.values()], eligible };
}

function applyFixtureAiRead(
  d: FinanceDossier,
  setting: NonNullable<FinanceAdministration['aiReading']>,
  baseCurrency: string,
) {
  if (!setting.provider || !setting.model) return;
  const model =
    FIXTURE_AI_MODELS.find((m) => m.provider === setting.provider && m.model === setting.model) ??
    FIXTURE_AI_MODELS[0];
  const applied = applyFinanceAiReport({
    existingFields: d.fields,
    existingEvidence: d.evidence,
    isReceipt: d.kind === 'receipt',
    baseCurrency,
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
}

export async function handleFixtureAiReading(args: {
  epId: string;
  params: Record<string, string>;
  req: Request;
  admins: FinanceAdministration[];
  dossiers: FinanceDossier[];
  mail: FinanceMailSource[];
  json: (body: unknown, status?: number) => Response;
  notFound: () => Response;
  stale: (current: unknown) => Response;
}): Promise<Response | null> {
  const { epId, params, req, admins, dossiers, mail, json, notFound, stale } = args;
  if (epId === f.aiReadingModels.id) {
    const { waiting, sharedBlocked } = fixtureWaitingInfo(admins, dossiers, mail);
    return json({
      models: FIXTURE_AI_MODELS,
      defaultProvider: 'claude',
      defaultModel: 'sonnet',
      waiting,
      sharedBlocked,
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
    const { waiting } = fixtureWaitingInfo(admins, dossiers, mail);
    return json({ administration: a, waiting });
  }
  if (epId === f.aiReadingReadWaiting.id) {
    const { eligible } = fixtureWaitingInfo(admins, dossiers, mail);
    const batch = eligible.slice(0, FINANCE_AI_READ_WAITING_MAX);
    for (const item of batch) applyFixtureAiRead(item.dossier, item.setting, item.baseCurrency);
    return json({
      started: batch.length,
      remaining: Math.max(0, eligible.length - batch.length),
      dossierIds: batch.map((x) => x.dossier.id),
    });
  }
  if (epId === f.receiptDropEarly.id) return json({ dropped: true });
  if (epId === f.dossiersReadWithAi.id) {
    const d = dossiers.find((x) => x.id === params.dossierId);
    if (!d) return notFound();
    const adminIds = fixtureGoverningAdminIds(d, mail);
    const consent = evaluateFixtureConsent(adminIds, admins);
    if (consent?.status !== 'consented') {
      return json(
        { error: { code: 'conflict', message: 'AI reading is off.', details: { code: 'not_ready' } } },
        409,
      );
    }
    applyFixtureAiRead(d, consent.setting, consent.baseCurrency);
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
