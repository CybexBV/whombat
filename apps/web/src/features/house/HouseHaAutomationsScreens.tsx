/**
 * Bringing Home Assistant's automations, scripts, scenes and helpers over, in House settings: the list in three groups
 * (can come over, comes over with changes, stays in Home Assistant), and one item's page with what it does, what
 * changes, why it stays, Whombat's copy, switching Home Assistant's own one off, and placing or marking the device
 * an automation waits for right where the reason shows.
 */

import { useQueryClient } from '@tanstack/react-query';
import { BrandMark } from '@whombat/brand/react';
import { formatHouseError, formatHouseTime, houseRefusal } from '@whombat/client/house';
import { useHouseDevicesSet } from '@whombat/client/house/react';
import {
  HOUSE_HA_GROUP_ORDER,
  houseHaAutomationsText,
  houseHaFix,
  invalidateHouseHaAutomations,
} from '@whombat/client/house-ha-automations';
import {
  type HouseHaAutomationTarget,
  useHouseHaAutomationDetail,
  useHouseHaAutomations,
  useHouseHaAutomationsInfinite,
  useImportHouseHaAutomations,
  useRefreshHouseHaAutomations,
  useRemoveHouseHaAutomation,
  useSetHouseHaAutomationEnabled,
  useSwitchOffHaAutomation,
} from '@whombat/client/house-ha-automations/react';
import { useSetHouseInventoryToken } from '@whombat/client/house-inventory/react';
import type {
  HouseHaKindFilter,
  HouseHaProposalItemSummary,
  HouseHaProposalStatus,
  HouseHaReason,
  HouseSettingsResponse,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import type { NativeEscape } from './HouseNativeScreens';
import { HouseMarkPick, type HousePlacement, HousePlaceSelect } from './HousePlaceMark';
import { useDialogFocus } from './useDialogFocus';

type Words = ReturnType<typeof houseHaAutomationsText>;

function useLocale(): string {
  const { tag } = useWebI18n();
  return tag ?? 'en';
}

function Row({ title, line, end }: { title: ReactNode; line?: ReactNode; end?: ReactNode }) {
  return (
    <div className={styles.ctl}>
      <div className={styles.ctlTx}>
        <b>{title}</b>
        {line ? <small>{line}</small> : null}
      </div>
      {end ? <div className={styles.ctlEnd}>{end}</div> : null}
    </div>
  );
}

function Head({ title, sub }: { title: string; sub?: string | null }) {
  return (
    <div className={styles.nativeHead}>
      <span className={styles.nativeMark}>
        <BrandMark mark="homeassistant" size={22} />
      </span>
      <div className={styles.ctlTx}>
        <h3 className={styles.nativeTitle}>{title}</h3>
        {sub ? <small>{sub}</small> : null}
      </div>
    </div>
  );
}

/** One row's second line: its kind, then what the owner most wants to know about it. */
function itemLine(w: Words, item: HouseHaProposalItemSummary): string {
  const parts: string[] = [w.kind[item.kind]];
  if (item.imported) parts.push(item.imported.enabled ? w.broughtOverOn : w.broughtOverOff);
  else if (item.status === 'stays_in_ha' && item.topReasonCode) {
    parts.push(w.reasonText({ code: item.topReasonCode, allowlistCode: item.topAllowlistCode ?? undefined }));
  } else if (item.status === 'can_move_with_changes') parts.push(w.changeCount(item.changeCount));
  if (item.haEnabled === false && !item.imported) parts.push(w.haOff);
  return parts.join(' · ');
}

function HaGroup({
  burrow,
  sourceId,
  status,
  kind,
  q,
  onOpen,
}: {
  burrow: string;
  sourceId: string | null;
  status: HouseHaProposalStatus;
  kind: HouseHaKindFilter;
  q: string;
  onOpen: (target: HouseHaAutomationTarget) => void;
}) {
  const locale = useLocale();
  const w = houseHaAutomationsText(locale);
  const list = useHouseHaAutomationsInfinite(burrow, {
    ...(sourceId ? { sourceId } : {}),
    status,
    kind,
    ...(q.trim() ? { q: q.trim() } : {}),
    limit: 25,
  });
  const items = (list.data?.pages ?? []).flatMap((p) => p.items);
  const total = list.data?.pages[0]?.total ?? 0;
  if (!list.isSuccess || items.length === 0) return null;
  return (
    <>
      <h3>{`${w.groups[status]} · ${total}`}</h3>
      {items.map((item) => (
        <button
          key={`${item.kind}:${item.haEntityId}`}
          type="button"
          className={cx(styles.ctl, styles.ctlRowBtn)}
          onClick={() =>
            onOpen({ kind: item.kind, haEntityId: item.haEntityId, ...(sourceId ? { sourceId } : {}) })
          }
        >
          <div className={styles.ctlTx}>
            <b>{item.name}</b>
            <small>{itemLine(w, item)}</small>
          </div>
        </button>
      ))}
      {list.hasNextPage ? (
        <div className={styles.fieldRow}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {w.showMore}
          </button>
        </div>
      ) : null}
    </>
  );
}

/** House settings → Moving from Home Assistant → Automations: what can come over, in three groups. */
export function HouseHaAutomationsPage({
  burrow,
  sourceId,
  onOpen,
}: {
  burrow: string;
  sourceId: string | null;
  onOpen: (target: HouseHaAutomationTarget) => void;
}) {
  const locale = useLocale();
  const w = houseHaAutomationsText(locale);
  const head = useHouseHaAutomations(burrow, { ...(sourceId ? { sourceId } : {}), limit: 1 });
  const refresh = useRefreshHouseHaAutomations(burrow);
  const setToken = useSetHouseInventoryToken(burrow);
  const [kind, setKind] = useState<HouseHaKindFilter>('all');
  const [q, setQ] = useState('');
  const [token, setTokenText] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const info = head.data;
  const source = info?.sources.find((s) => s.sourceId === (sourceId ?? info.sourceId)) ?? null;
  const needsToken = Boolean(info && !info.readWithAdminToken && !info.hasAdminToken);

  const read = async () => {
    setFailure(null);
    try {
      await refresh.mutateAsync(sourceId ? { sourceId } : {});
    } catch (err) {
      setFailure(w.refusalText(err));
    }
  };

  const sendToken = async () => {
    setFailure(null);
    try {
      await setToken.mutateAsync({ ...(sourceId ? { sourceId } : {}), token: token.trim() });
      setTokenText('');
      await read();
    } catch (err) {
      setFailure(w.refusalText(err));
    }
  };

  const kinds: readonly HouseHaKindFilter[] = ['all', 'automation', 'script', 'scene', 'helper'];
  return (
    <section aria-label={w.title}>
      <Head title={w.title} sub={source?.name ?? null} />
      <p className={styles.nativeLead}>{w.intro}</p>

      {head.isPending ? (
        <p className={styles.hint} role="status">
          {w.reading}
        </p>
      ) : head.isError ? (
        <p className={styles.errorNote} role="alert">
          {w.refusalText(head.error)}
        </p>
      ) : (
        <Row
          title={
            info?.hasRead && info.readAt ? w.readAt(formatHouseTime(info.readAt, { locale })) : w.neverRead
          }
          line={info && info.missingParts.length > 0 ? w.missingParts : null}
          end={
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              disabled={refresh.isPending}
              onClick={() => void read()}
            >
              {refresh.isPending ? w.reading : info?.hasRead ? w.readAgain : w.read}
            </button>
          }
        />
      )}

      {needsToken ? (
        <div className={styles.fieldCol}>
          <p className={styles.hint}>{w.needsToken}</p>
          <label className={styles.fieldLabel} htmlFor="house-ha-token">
            {w.token.label}
          </label>
          <div className={styles.fieldRow}>
            <input
              id="house-ha-token"
              type="password"
              autoComplete="off"
              className={styles.input}
              value={token}
              onChange={(e) => setTokenText(e.target.value)}
            />
            <button
              type="button"
              className={cx(styles.btn, styles.btnPrimary)}
              disabled={!token.trim() || setToken.isPending || refresh.isPending}
              onClick={() => void sendToken()}
            >
              {w.token.use}
            </button>
          </div>
          <small className={styles.nativeFieldHint}>{w.token.line}</small>
        </div>
      ) : null}

      {failure ? (
        <p className={styles.errorNote} role="alert">
          {failure}
        </p>
      ) : null}

      {info?.hasRead ? (
        <>
          <div className={cx(styles.fieldRow, styles.moveFilters)}>
            <input
              type="search"
              className={styles.input}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={w.search}
              aria-label={w.search}
            />
          </div>
          <fieldset
            className={cx(styles.pick, styles.moveFilters)}
            aria-label={w.title}
            style={{ border: 0 }}
          >
            {kinds.map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                {w.kinds[k]}
              </button>
            ))}
          </fieldset>
          {HOUSE_HA_GROUP_ORDER.map((status) => (
            <HaGroup
              key={status}
              burrow={burrow}
              sourceId={sourceId}
              status={status}
              kind={kind}
              q={q}
              onOpen={onOpen}
            />
          ))}
          {info.total === 0 ? <p className={styles.hint}>{w.empty}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/** A reason that stays only because of how a device is set up: place or mark it right here, then look again. */
function ReasonFix({
  reason,
  rooms,
  busy,
  w,
  onFix,
}: {
  reason: HouseHaReason;
  rooms: HouseSettingsResponse['rooms'];
  busy: boolean;
  w: Words;
  onFix: (
    input: { deviceId: string } & (HousePlacement | { deviceClass: 'everyday' | 'door' | 'owner' }),
  ) => void;
}) {
  const fix = houseHaFix(reason);
  if (!fix) return null;
  const name = fix.name || reason.entityId || '';
  return (
    <div className={styles.fieldCol}>
      {fix.kind === 'place_or_mark' ? (
        <>
          <small className={styles.nativeFieldHint}>{interpolate(w.fix.place, { name })}</small>
          <HousePlaceSelect
            label={`${w.fix.room}: ${name}`}
            rooms={rooms}
            value=""
            busy={busy}
            technical={false}
            onPlace={(place) => onFix({ deviceId: fix.deviceId, ...place })}
          />
        </>
      ) : null}
      <small className={styles.nativeFieldHint}>{interpolate(w.fix.mark, { name })}</small>
      <HouseMarkPick
        label={name}
        current={null}
        busy={busy}
        onMark={(deviceClass) => onFix({ deviceId: fix.deviceId, deviceClass })}
      />
    </div>
  );
}

/** One Home Assistant automation, script, scene or helper: what it does, what changes, and Whombat's copy. */
export function HouseHaAutomationPage({
  burrow,
  target,
  rooms,
  escapeRef,
}: {
  burrow: string;
  target: HouseHaAutomationTarget;
  rooms: HouseSettingsResponse['rooms'];
  escapeRef?: NativeEscape;
}) {
  const { t } = useWebI18n();
  const locale = useLocale();
  const w = houseHaAutomationsText(locale);
  const qc = useQueryClient();
  const detail = useHouseHaAutomationDetail(burrow, target);
  const bring = useImportHouseHaAutomations(burrow);
  const setEnabled = useSetHouseHaAutomationEnabled(burrow);
  const switchOff = useSwitchOffHaAutomation(burrow);
  const remove = useRemoveHouseHaAutomation(burrow);
  const devicesSet = useHouseDevicesSet(burrow);
  const [failure, setFailure] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [nothingRunsIt, setNothingRunsIt] = useState(false);
  const [fixState, setFixState] = useState<'idle' | 'looking' | 'moves' | 'stays'>('idle');
  const [askRemove, setAskRemove] = useState(false);
  const removeDialog = useRef<HTMLDivElement>(null);
  useDialogFocus(askRemove, removeDialog);
  const busy =
    bring.isPending ||
    setEnabled.isPending ||
    switchOff.isPending ||
    remove.isPending ||
    devicesSet.isPending ||
    fixState === 'looking';

  useEffect(() => {
    if (!escapeRef) return;
    escapeRef.current = () => {
      if (askRemove) {
        if (!remove.isPending) setAskRemove(false);
        return true;
      }
      return false;
    };
    return () => {
      escapeRef.current = null;
    };
  }, [escapeRef, askRemove, remove.isPending]);

  const item = detail.data?.item;
  if (!item) {
    return detail.isError ? (
      <p className={styles.errorNote} role="alert">
        {w.refusalText(detail.error)}
      </p>
    ) : (
      <p className={styles.hint} role="status">
        {w.reading}
      </p>
    );
  }

  const rec = item.imported;
  const haWritable = detail.data?.haWritable ?? false;
  const summary = w.describeSummary(item.summary);
  const lines = [...summary.triggers, ...summary.conditions, ...summary.steps];
  const neededNow = item.dependencies.filter((d) => !d.imported && d.status !== 'stays_in_ha');

  const act = async (fn: () => Promise<void>) => {
    setFailure(null);
    setSaid(null);
    try {
      await fn();
    } catch (err) {
      setFailure(w.refusalText(err));
    }
  };

  const fixDevice = async (input: Parameters<typeof devicesSet.mutateAsync>[0]) => {
    setFailure(null);
    setFixState('looking');
    try {
      await devicesSet.mutateAsync(input);
      invalidateHouseHaAutomations(qc);
      const again = await detail.refetch();
      setFixState(again.data?.item.status === 'stays_in_ha' ? 'stays' : 'moves');
    } catch (err) {
      const ref = houseRefusal(err);
      setFailure(formatHouseError(ref?.code, locale, { reason: ref?.reason }));
      setFixState('idle');
    }
  };

  return (
    <section aria-label={item.name}>
      <Head title={item.name} sub={`${w.kind[item.kind]} · ${w.status[item.status]}`} />
      {item.haEnabled === false && !rec ? <p className={styles.hint}>{w.haOff}</p> : null}

      {rec ? (
        <>
          <h3>{w.whombatCopy}</h3>
          <Row
            title={w.whombatCopy}
            line={rec.enabled ? w.onInWhombat : w.startsOff}
            end={
              <button
                type="button"
                role="switch"
                className={styles.sw}
                aria-checked={rec.enabled}
                aria-label={w.whombatCopy}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const res = await setEnabled.mutateAsync({
                      whombatId: rec.whombatId,
                      enabled: !rec.enabled,
                    });
                    setNothingRunsIt(res.nothingRunsIt);
                  })
                }
              />
            }
          />
          {item.kind === 'automation' ? (
            <Row
              title={w.haName(item.name)}
              line={
                rec.haStillEnabled
                  ? w.haStillOn
                  : rec.haSwitchedOffAt
                    ? interpolate(w.haOffSince, { time: formatHouseTime(rec.haSwitchedOffAt, { locale }) })
                    : w.haOff
              }
              end={
                rec.haStillEnabled && rec.enabled ? (
                  haWritable ? (
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          const res = await switchOff.mutateAsync({
                            whombatId: rec.whombatId,
                            confirmManual: false,
                          });
                          setSaid(w.switchOutcomeText(res.outcome));
                          setNothingRunsIt(res.nothingRunsIt);
                        })
                      }
                    >
                      {switchOff.isPending ? w.switching : w.switchOff}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          const res = await switchOff.mutateAsync({
                            whombatId: rec.whombatId,
                            confirmManual: true,
                          });
                          setSaid(w.switchOutcomeText(res.outcome));
                        })
                      }
                    >
                      {w.switchedByHand}
                    </button>
                  )
                ) : null
              }
            />
          ) : null}
          {rec.haStillEnabled && rec.enabled && !haWritable ? (
            <p className={styles.hint}>{w.haLookOnly}</p>
          ) : null}
          {rec.bothOn ? (
            <div className={styles.nativeProblemBox} role="status">
              <p className={styles.nativeProblem}>{w.bothOn}</p>
              {rec.bothOnSince ? (
                <p className={styles.hint}>{w.bothOnSince(formatHouseTime(rec.bothOnSince, { locale }))}</p>
              ) : null}
            </div>
          ) : null}
          {nothingRunsIt ? (
            <div className={styles.nativeProblemBox} role="status">
              <p className={styles.nativeProblem}>{w.nothingRunsIt}</p>
            </div>
          ) : null}
          {item.scenePendingRuntimeWiring ? <p className={styles.hint}>{w.scenePending}</p> : null}
        </>
      ) : item.status !== 'stays_in_ha' ? (
        <>
          <p className={styles.nativeLead}>{w.startsOff}</p>
          {neededNow.length > 0 ? (
            <p className={styles.hint}>{w.alsoNeeds(neededNow.map((d) => d.name))}</p>
          ) : null}
          <div className={cx(styles.rowEnd, styles.nativeActions)}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnPrimary)}
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await bring.mutateAsync({
                    ...(target.sourceId ? { sourceId: target.sourceId } : {}),
                    items: [{ kind: item.kind, haEntityId: item.haEntityId }],
                    includeDependencies: true,
                  });
                  await detail.refetch();
                })
              }
            >
              {bring.isPending ? w.bringingOver : w.bringOver}
            </button>
          </div>
        </>
      ) : null}

      {failure ? (
        <p className={styles.errorNote} role="alert">
          {failure}
        </p>
      ) : null}
      {said ? (
        <p className={styles.hint} role="status">
          {said}
        </p>
      ) : null}

      {item.reasons.length > 0 ? (
        <>
          <h3>{w.whyItStays}</h3>
          {item.reasons.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a reason has no id of its own
            <div key={`${r.code}-${i}`} className={styles.nativeProblemBox}>
              <p className={styles.nativeProblem}>{w.reasonText(r)}</p>
              {r.targetName ? <p className={styles.hint}>{r.targetName}</p> : null}
              <ReasonFix
                reason={r}
                rooms={rooms}
                busy={busy}
                w={w}
                onFix={(input) => void fixDevice(input)}
              />
            </div>
          ))}
        </>
      ) : null}
      {fixState !== 'idle' ? (
        <p className={styles.hint} role="status">
          {fixState === 'looking' ? w.fix.looking : fixState === 'moves' ? w.fix.nowMoves : w.fix.stillStays}
        </p>
      ) : null}

      {lines.length > 0 || summary.helperNow ? (
        <>
          <h3>{w.whatItDoes}</h3>
          <ul className={styles.moveLines}>
            {lines.map((line, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two steps may read the same
              <li key={`${line}-${i}`}>{line}</li>
            ))}
            {summary.helperNow ? <li>{summary.helperNow}</li> : null}
          </ul>
        </>
      ) : null}

      {item.changes.length > 0 ? (
        <>
          <h3>{w.whatChanges}</h3>
          <ul className={styles.moveLines}>
            {item.changes.map((c, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a change has no id of its own
              <li key={`${c.code}-${i}`}>{w.changeText(c)}</li>
            ))}
          </ul>
        </>
      ) : null}

      {item.dependencies.length > 0 ? (
        <>
          <h3>{w.needs}</h3>
          {item.dependencies.map((d) => (
            <Row
              key={`${d.kind}:${d.haEntityId}`}
              title={d.name}
              line={`${w.kind[d.kind]} · ${d.imported ? w.broughtOver : w.status[d.status]}`}
            />
          ))}
        </>
      ) : null}

      {rec && !rec.enabled ? (
        <div className={cx(styles.rowEnd, styles.nativeActions)}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnDanger)}
            disabled={busy}
            onClick={() => setAskRemove(true)}
          >
            {w.remove}
          </button>
        </div>
      ) : null}

      {askRemove && rec ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => (remove.isPending ? undefined : setAskRemove(false))}
            aria-hidden="true"
          />
          <div
            ref={removeDialog}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={w.removeConfirm(item.name)}
          >
            <p>{w.removeConfirm(item.name)}</p>
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button
                type="button"
                className={styles.btn}
                disabled={remove.isPending}
                onClick={() => setAskRemove(false)}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={remove.isPending}
                onClick={() =>
                  void act(async () => {
                    await remove.mutateAsync({ whombatId: rec.whombatId });
                    setAskRemove(false);
                    await detail.refetch();
                  })
                }
              >
                {w.remove}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
