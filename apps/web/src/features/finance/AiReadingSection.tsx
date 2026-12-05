/**
 * Settings → Finance section: per-business opt-in switch for AI reading of receipt photos and unreadable PDFs,
 * letting the owner pick any of the box's models and showing plainly which model runs and where a document goes (own
 * network, an internet address, the cloud, an AI gateway). The owner agrees to the place they see: switching on sends
 * it along, and another model picked while reading is on is only saved once they press *Send there* under its place.
 * The owner's pick stays theirs: a saved model that isn't listed any more shows as unavailable, and switching off keeps
 * it.
 */
import { useFinanceAiReadingModels, useFinanceChange } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type { FinanceAdministration, FinanceAiModelChoice, FinanceAiWaitingCounts } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_AI_SHARED_MAIL_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { ChevronDown, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Toggle } from '../../components/Toggle';
import css from './AiReadingSection.module.css';
import {
  type AiModelPick,
  aiModelKey,
  aiModelSourceKey,
  aiRouteNeedsAgreeing,
  formatBusinessList,
  parseAiModelKey,
  pickOf,
  selectedAiModel,
  waitingBreakdownSpecs,
  whereLineSpec,
} from './aiReadingModel';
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
  const { t, tp } = fmt;
  const protocol = useSessionProtocol();
  const sharedAiOn = protocolAtLeast(protocol, FINANCE_AI_SHARED_MAIL_MINOR);
  const modelsQuery = useFinanceAiReadingModels({ params: { burrow } });
  const readWaiting = useFinanceChange(burrow, f.aiReadingReadWaiting);
  const [toggleWaiting, setToggleWaiting] = useState<{
    counts: FinanceAiWaitingCounts;
    at: number;
  } | null>(null);
  const [lastStarted, setLastStarted] = useState<{ started: number; remaining: number } | null>(null);
  const models = modelsQuery.data?.models ?? [];
  const defaultProvider = modelsQuery.data?.defaultProvider ?? null;
  const defaultModel = modelsQuery.data?.defaultModel ?? null;
  const unlisted = modelsQuery.data?.unlisted ?? [];
  const waitsForUpdate = modelsQuery.data?.waitsForUpdate === true;
  // Use the freshest waiting counts: `aiReadingSet` answers immediately on toggle, then `aiReadingModels` keeps it live.
  const waiting = sharedAiOn
    ? toggleWaiting && toggleWaiting.at > modelsQuery.dataUpdatedAt
      ? toggleWaiting.counts
      : (modelsQuery.data?.waiting ?? null)
    : null;
  const sharedBlocked = sharedAiOn ? (modelsQuery.data?.sharedBlocked ?? []) : [];
  const breakdown = waiting ? waitingBreakdownSpecs(waiting) : [];

  return (
    <div className={fin.sgroup} data-finance-ai-reading="">
      <h2>{t('fin.ai.title')}</h2>
      <p>{t('fin.ai.line')}</p>
      {waitsForUpdate ? (
        <div className={css.notYet} data-ai-reading-not-yet="">
          {t('fin.ai.notYet')}
        </div>
      ) : null}
      <section className={fin.card}>
        {admins.map((a, i) => (
          <AiReadingRow
            key={a.id}
            burrow={burrow}
            admin={a}
            first={i === 0}
            models={models}
            unlisted={unlisted}
            defaultProvider={defaultProvider}
            defaultModel={defaultModel}
            loading={modelsQuery.isLoading}
            onSaved={(nextWaiting) => {
              setLastStarted(null);
              if (nextWaiting) setToggleWaiting({ counts: nextWaiting, at: Date.now() });
            }}
            fmt={fmt}
          />
        ))}
        {sharedBlocked.map((group) => (
          <div
            key={`${group.reason}:${group.administrationIds.join(',')}`}
            className={cx(fin.row, css.row)}
            data-ai-reading-shared-blocked={group.reason}
          >
            <span className={css.sharedNote}>
              {tp(group.reason === 'off' ? 'fin.ai.sharedOff' : 'fin.ai.sharedDiffers', group.count, {
                businesses: formatBusinessList(
                  group.reason === 'off' ? group.offAdministrationIds : group.administrationIds,
                  admins,
                  fmt.locale,
                ),
              })}
            </span>
          </div>
        ))}
        {sharedAiOn && !waitsForUpdate && waiting && waiting.total > 0 ? (
          <div className={cx(fin.row, css.row)} data-ai-reading-waiting={waiting.total}>
            <div className={css.waitingRow}>
              <div className={css.waitingText}>
                {breakdown.length > 0 ? (
                  <span className={css.waitingCounts}>
                    {breakdown.map((part) => tp(part.key, part.count)).join(' · ')}
                  </span>
                ) : null}
                <span className={css.waitingExplain}>{t('fin.ai.readWaitingExplain')}</span>
              </div>
              <button
                type="button"
                className={cx(fin.btn, fin.primary, css.waitingBtn)}
                disabled={readWaiting.isPending}
                data-ai-reading-read-waiting=""
                onClick={() => {
                  setToggleWaiting(null);
                  readWaiting.mutate(
                    { body: {} },
                    {
                      onSuccess: (res) => setLastStarted({ started: res.started, remaining: res.remaining }),
                    },
                  );
                }}
              >
                {readWaiting.isPending
                  ? t('fin.ai.readWaitingBusy')
                  : tp('fin.ai.readWaitingBtn', waiting.total)}
              </button>
            </div>
            {readWaiting.error ? <Refusal error={readWaiting.error} /> : null}
          </div>
        ) : null}
        {sharedAiOn && lastStarted ? (
          <div className={cx(fin.row, css.row)} data-ai-reading-started={lastStarted.started}>
            <span className={css.startedNote}>
              {lastStarted.started === 0
                ? t('fin.ai.readWaitingNone')
                : lastStarted.remaining > 0
                  ? tp('fin.ai.readWaitingRemaining', lastStarted.remaining, {
                      started: fmt.count(lastStarted.started),
                    })
                  : tp('fin.ai.readWaitingStarted', lastStarted.started)}
            </span>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function AiReadingRow({
  burrow,
  admin,
  first,
  models,
  unlisted,
  defaultProvider,
  defaultModel,
  loading,
  onSaved,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  first: boolean;
  models: readonly FinanceAiModelChoice[];
  unlisted: readonly FinanceAiModelChoice['provider'][];
  defaultProvider: FinanceAiModelChoice['provider'] | null;
  defaultModel: string | null;
  loading: boolean;
  onSaved: (waiting?: FinanceAiWaitingCounts) => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const tr = (key: string, values?: Record<string, string>) => t(key as never, values);
  const save = useFinanceChange(burrow, f.aiReadingSet);
  const enabled = admin.aiReading?.enabled === true;
  const saved = selectedAiModel(admin, models, defaultProvider, defaultModel);
  // Another model picked while reading is on waits here, its place shown, until the owner agrees to it.
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const pending = enabled && pendingKey ? pickOf(pendingKey, models) : null;
  const pick = pending ?? saved;
  const choice = pick?.choice ?? null;
  const agreeAgain = !pending && aiRouteNeedsAgreeing(admin, saved);
  // A model can be switched on only where Whombat can reach it now: that place is what the owner agrees to.
  const canSwitchOn = !!choice?.where;

  const commit = (nextEnabled: boolean, to: AiModelPick | null) => {
    save.mutate(
      {
        params: { administrationId: admin.id },
        body: {
          expectedVersion: admin.version,
          enabled: nextEnabled,
          provider: to?.provider ?? null,
          model: to?.model ?? null,
          // The place the owner was shown: the box refuses it when the model goes somewhere else by now.
          ...(nextEnabled ? { where: to?.choice?.where ?? null } : {}),
        },
      },
      {
        onSuccess: (res) => {
          setPendingKey(null);
          onSaved(res.waiting);
        },
      },
    );
  };

  const sourceName = (m: Parameters<typeof aiModelSourceKey>[0]) => tr(aiModelSourceKey(m));
  const providerName = (p: FinanceAiModelChoice['provider']) => tr(`fin.ai.provider.${p}`);
  const whereSpec = choice ? whereLineSpec(pick?.label ?? choice.label, choice.where) : null;
  const gone = !!pick?.saved && !choice && !loading;
  const showSelect = models.length > 0 || !!pick?.saved;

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
            <small className={css.where} data-ai-reading-where={choice?.where?.kind ?? 'unreachable'}>
              {tr(whereSpec.key, whereSpec.values)}
            </small>
          ) : null}
          {pending && choice ? (
            <small className={css.warn} data-ai-reading-pending={admin.id}>
              {t('fin.ai.pickAgree', { model: choice.label })}{' '}
              <span className={css.acts}>
                <button
                  type="button"
                  className={fin.linkish}
                  disabled={save.isPending || !choice.where}
                  data-ai-reading-agree={admin.id}
                  onClick={() => commit(true, pending)}
                >
                  {t('fin.ai.routeAgree')}
                </button>
                <button
                  type="button"
                  className={fin.linkish}
                  disabled={save.isPending}
                  data-ai-reading-pick-cancel={admin.id}
                  onClick={() => setPendingKey(null)}
                >
                  {t('fin.ai.pickCancel')}
                </button>
              </span>
            </small>
          ) : null}
          {gone && pick ? (
            <small className={css.warn} data-ai-reading-unavailable="">
              {t('fin.ai.unavailable', { model: pick.label })}
            </small>
          ) : null}
          {enabled && choice && !choice.ready ? (
            <small className={css.warn} data-ai-reading-not-ready="">
              {t('fin.ai.notReady', { model: choice.label })}
            </small>
          ) : null}
          {agreeAgain && choice ? (
            <small className={css.warn} data-ai-reading-route-changed="">
              {t('fin.ai.routeChanged', { model: choice.label })}{' '}
              <button
                type="button"
                className={fin.linkish}
                disabled={save.isPending}
                data-ai-reading-agree={admin.id}
                onClick={() => commit(true, saved)}
              >
                {t('fin.ai.routeAgree')}
              </button>
            </small>
          ) : null}
          {!loading && models.length === 0 ? (
            <small>
              {unlisted.length > 0
                ? t('fin.ai.unlisted', { providers: unlisted.map(providerName).join(', ') })
                : t('fin.ai.noModels')}
            </small>
          ) : null}
        </div>
        <div className={css.controls}>
          {showSelect ? (
            <span className={fin.selectWrap}>
              <select
                aria-label={t('fin.ai.modelLabel', { business: admin.legalName })}
                value={pick ? aiModelKey(pick.provider, pick.model) : ''}
                disabled={save.isPending}
                data-ai-reading-model={admin.id}
                onChange={(e) => {
                  const key = e.target.value;
                  const picked = parseAiModelKey(key);
                  if (!picked) return;
                  // While on, nothing is saved yet: the owner sees where it goes and agrees first.
                  if (enabled) {
                    setPendingKey(saved && key === aiModelKey(saved.provider, saved.model) ? null : key);
                    return;
                  }
                  commit(false, pickOf(key, models));
                }}
              >
                {pick && !choice ? (
                  <option value={aiModelKey(pick.provider, pick.model)}>
                    {t('fin.ai.optionUnavailable', {
                      label: `${sourceName({ provider: pick.provider, where: null })} · ${pick.label}`,
                    })}
                  </option>
                ) : null}
                {models.map((m) => {
                  const label = `${sourceName(m)} · ${m.label}`;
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
            disabled={save.isPending || (!enabled && !canSwitchOn)}
            aria-label={t('fin.ai.toggle', { business: admin.legalName })}
            data-ai-reading-toggle={admin.id}
            onCheckedChange={(on) => {
              if (on && !canSwitchOn) return;
              // Off keeps the owner's saved pick: it is sent as it is, never the box's default or a pick not agreed to.
              commit(on, on ? pick : saved);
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
