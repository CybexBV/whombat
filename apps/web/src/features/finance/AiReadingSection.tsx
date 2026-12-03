/**
 * Settings → Finance section: per-business opt-in switch for AI reading of receipt photos and unreadable PDFs,
 * letting the owner pick any of the box's models and showing plainly which model runs and where (local network vs
 * cloud / AI gateway).
 */
import { useFinanceAiReadingModels, useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceAdministration, FinanceAiModelChoice } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { ChevronDown, Sparkles } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Toggle } from '../../components/Toggle';
import css from './AiReadingSection.module.css';
import { aiModelKey, parseAiModelKey, selectedAiModel, whereLineSpec } from './aiReadingModel';
import type { FinanceFormat } from './format';
import { fin, Refusal } from './parts';

const f = api.finance;

export function AiReadingSection({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const modelsQuery = useFinanceAiReadingModels({ params: { burrow } });
  const models = modelsQuery.data?.models ?? [];
  const defaultProvider = modelsQuery.data?.defaultProvider ?? null;
  const defaultModel = modelsQuery.data?.defaultModel ?? null;

  return (
    <div className={fin.sgroup} data-finance-ai-reading="">
      <h2>{t('fin.ai.title')}</h2>
      <p>{t('fin.ai.line')}</p>
      <section className={fin.card}>
        {admins.map((a, i) => (
          <AiReadingRow
            key={a.id}
            burrow={burrow}
            admin={a}
            first={i === 0}
            models={models}
            defaultProvider={defaultProvider}
            defaultModel={defaultModel}
            loading={modelsQuery.isLoading}
            fmt={fmt}
          />
        ))}
      </section>
    </div>
  );
}

function AiReadingRow({
  burrow,
  admin,
  first,
  models,
  defaultProvider,
  defaultModel,
  loading,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  first: boolean;
  models: readonly FinanceAiModelChoice[];
  defaultProvider: FinanceAiModelChoice['provider'] | null;
  defaultModel: string | null;
  loading: boolean;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const tr = (key: string, values?: Record<string, string>) => t(key as never, values);
  const save = useFinanceChange(burrow, f.aiReadingSet);
  const enabled = admin.aiReading?.enabled === true;
  const current = selectedAiModel(admin, models, defaultProvider, defaultModel);

  const commit = (
    nextEnabled: boolean,
    pick: { provider: FinanceAiModelChoice['provider']; model: string } | null,
  ) => {
    save.mutate({
      params: { administrationId: admin.id },
      body: {
        expectedVersion: admin.version,
        enabled: nextEnabled,
        provider: pick?.provider ?? null,
        model: pick?.model ?? null,
      },
    });
  };

  const whereSpec = current ? whereLineSpec(current.label, current.where) : null;
  const savedNotInList =
    enabled &&
    admin.aiReading?.provider &&
    admin.aiReading.model &&
    !models.some((m) => m.provider === admin.aiReading?.provider && m.model === admin.aiReading?.model);

  return (
    <div className={cx(fin.row, css.row, first && fin.first)} data-ai-reading-admin={admin.id}>
      <div className={css.main}>
        <span className={fin.ic}>
          <Icon icon={Sparkles} size={17} />
        </span>
        <div className={fin.tx}>
          <b>{admin.legalName}</b>
          {!enabled ? <small>{t('fin.ai.off')}</small> : null}
          {whereSpec ? (
            <small className={css.where} data-ai-reading-where={current?.where.kind}>
              {tr(whereSpec.key, whereSpec.values)}
            </small>
          ) : null}
          {enabled && current && !current.ready ? (
            <small className={css.warn} data-ai-reading-not-ready="">
              {t('fin.ai.notReady', { model: current.label })}
            </small>
          ) : null}
          {!loading && models.length === 0 ? <small>{t('fin.ai.noModels')}</small> : null}
        </div>
        <div className={css.controls}>
          {models.length > 0 ? (
            <span className={fin.selectWrap}>
              <select
                aria-label={t('fin.ai.modelLabel', { business: admin.legalName })}
                value={
                  current
                    ? aiModelKey(current.provider, current.model)
                    : admin.aiReading?.provider && admin.aiReading.model
                      ? aiModelKey(admin.aiReading.provider, admin.aiReading.model)
                      : ''
                }
                disabled={save.isPending}
                data-ai-reading-model={admin.id}
                onChange={(e) => {
                  const picked = parseAiModelKey(e.target.value);
                  if (!picked) return;
                  commit(enabled, picked);
                }}
              >
                {savedNotInList && admin.aiReading?.provider && admin.aiReading.model ? (
                  <option value={aiModelKey(admin.aiReading.provider, admin.aiReading.model)}>
                    {admin.aiReading.model}
                  </option>
                ) : null}
                {models.map((m) => {
                  const providerName = tr(`fin.ai.provider.${m.provider}`);
                  const label = `${providerName} · ${m.label}`;
                  return (
                    <option key={aiModelKey(m.provider, m.model)} value={aiModelKey(m.provider, m.model)}>
                      {m.ready ? label : t('fin.ai.optionNotReady', { label })}
                    </option>
                  );
                })}
              </select>
              <Icon icon={ChevronDown} size={16} />
            </span>
          ) : null}
          <Toggle
            checked={enabled}
            disabled={save.isPending || (!enabled && !current)}
            aria-label={t('fin.ai.toggle', { business: admin.legalName })}
            data-ai-reading-toggle={admin.id}
            onCheckedChange={(on) => {
              const pick = current
                ? { provider: current.provider, model: current.model }
                : admin.aiReading?.provider && admin.aiReading.model
                  ? { provider: admin.aiReading.provider, model: admin.aiReading.model }
                  : null;
              if (on && !pick) return;
              commit(on, pick);
            }}
          />
        </div>
      </div>
      {save.error ? (
        <div className={css.error}>
          <Refusal error={save.error} />
        </div>
      ) : null}
    </div>
  );
}
