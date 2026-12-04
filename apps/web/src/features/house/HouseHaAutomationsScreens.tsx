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
  useHouseHaAlarmPanelSupported,
  useHouseHaAutomationDetail,
  useHouseHaAutomations,
  useHouseHaAutomationsInfinite,
  useImportHouseHaAutomations,
  useRefreshHouseHaAutomations,
  useRemoveHouseHaAutomation,
  useSetHouseHaAlarmPanel,
  useSetHouseHaAutomationEnabled,
  useSwitchOffHaAutomation,
} from '@whombat/client/house-ha-automations/react';
import { houseOutcomeUnknown } from '@whombat/client/house-inventory';
import { useSetHouseInventoryToken } from '@whombat/client/house-inventory/react';
import { invalidateHouseMoves } from '@whombat/client/house-moving';
import type {
  HouseHaAlarmPanel,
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

/** What went wrong; when the answer was lost it may have happened, so the owner looks again before trying again. */
function Failure({
  failure,
  lookAgain,
  onLookAgain,
}: {
  failure: { text: string; unsure: boolean };
  lookAgain: string;
  onLookAgain: () => void;
}) {
  return (
    <div className={styles.fieldRow} role="alert">
      <p className={styles.errorNote}>{failure.text}</p>
      {failure.unsure ? (
        <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={onLookAgain}>
          {lookAgain}
        </button>
      ) : null}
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

/** The page's header line: once it is brought over, whether Whombat's copy is on or added, not whether it can move. */
function headLine(w: Words, item: HouseHaProposalItemSummary): string {
  const rec = item.imported;
  if (!rec) return `${w.kind[item.kind]} · ${w.status[item.status]}`;
  const state =
    item.kind === 'automation'
      ? rec.enabled
        ? w.broughtOverOn
        : w.broughtOverOff
      : rec.enabled
        ? w.inWhombat
        : w.broughtOverNotAdded;
  return `${w.kind[item.kind]} · ${state}`;
}

/**
 * One row's second line: its kind, then what the owner most wants to know about it. For one brought over, what runs it
 * now comes from its record: still on in Home Assistant (twice, when Whombat's is on too), nothing at all, or whether
 * a brought-over scene, script or helper has been added to Whombat.
 */
function itemLine(w: Words, item: HouseHaProposalItemSummary): string {
  const parts: string[] = [w.kind[item.kind]];
  const rec = item.imported;
  if (rec) {
    if (rec.itemKind === 'automation') {
      parts.push(rec.enabled ? w.broughtOverOn : w.broughtOverOff);
      if (rec.haStillEnabled) parts.push(w.haStillOn);
      else if (!rec.enabled) parts.push(w.nothingRunsItShort);
    } else {
      parts.push(rec.enabled ? w.inWhombat : w.broughtOverNotAdded);
    }
  } else if (item.status === 'stays_in_ha' && item.topReasonCode) {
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
  const qc = useQueryClient();
  const setEnabled = useSetHouseHaAutomationEnabled(burrow);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ text: string; unsure: boolean } | null>(null);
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

  const adopt = async (whombatId: string) => {
    if (adoptingId !== null) return;
    setAdoptingId(whombatId);
    setFailure(null);
    try {
      await setEnabled.mutateAsync({ whombatId, enabled: true });
    } catch (err) {
      if (houseOutcomeUnknown(err)) {
        setFailure({ text: w.notSure, unsure: true });
        invalidateHouseHaAutomations(qc);
      } else setFailure({ text: w.refusalText(err), unsure: false });
    } finally {
      setAdoptingId(null);
    }
  };

  return (
    <>
      <h3>{`${w.groups[status]} · ${total}`}</h3>
      {failure ? (
        <Failure failure={failure} lookAgain={w.lookAgain} onLookAgain={() => void list.refetch()} />
      ) : null}
      {items.map((item) => {
        const rec = item.imported;
        const canAdopt = Boolean(rec && item.kind !== 'automation' && !rec.enabled);
        if (canAdopt && rec) {
          return (
            <div key={`${item.kind}:${item.haEntityId}`} className={styles.ctl}>
              <button
                type="button"
                className={cx(styles.ctlTx, styles.ctlTxBtn)}
                onClick={() =>
                  onOpen({ kind: item.kind, haEntityId: item.haEntityId, ...(sourceId ? { sourceId } : {}) })
                }
              >
                <b>{item.name}</b>
                <small>{itemLine(w, item)}</small>
              </button>
              <div className={styles.ctlEnd}>
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                  disabled={adoptingId !== null}
                  onClick={() => void adopt(rec.whombatId)}
                >
                  {adoptingId === rec.whombatId ? w.adopting : w.adopt}
                </button>
              </div>
            </div>
          );
        }
        return (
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
        );
      })}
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
/**
 * Home Assistant's alarm panels on this source, each with a switch that makes Whombat's alarm stand in for it in what
 * is brought over. Off while Whombat's alarm is off: there is nothing to stand in yet.
 */
function AlarmPanels({
  burrow,
  sourceId,
  panels,
  alarmOn,
  w,
  onFailure,
}: {
  burrow: string;
  sourceId: string | null;
  panels: readonly HouseHaAlarmPanel[];
  alarmOn: boolean;
  w: Words;
  onFailure: (err: unknown) => void;
}) {
  const setPanel = useSetHouseHaAlarmPanel(burrow);
  if (panels.length === 0) return null;
  return (
    <>
      {panels.map((panel) => (
        <Row
          key={panel.entityId}
          title={panel.name}
          line={
            !alarmOn && !panel.usesWhombatAlarm
              ? w.alarmPanel.alarmOff
              : panel.usesWhombatAlarm
                ? w.alarmPanel.on
                : w.alarmPanel.off
          }
          end={
            <button
              type="button"
              role="switch"
              className={styles.sw}
              aria-checked={panel.usesWhombatAlarm}
              aria-label={w.alarmPanelLabel(panel.name)}
              disabled={setPanel.isPending || (!alarmOn && !panel.usesWhombatAlarm)}
              onClick={() =>
                void setPanel
                  .mutateAsync({
                    ...(sourceId ? { sourceId } : {}),
                    entityId: panel.entityId,
                    usesWhombatAlarm: !panel.usesWhombatAlarm,
                  })
                  .catch(onFailure)
              }
            />
          }
        />
      ))}
    </>
  );
}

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
  const [failure, setFailure] = useState<{ text: string; unsure: boolean } | null>(null);
  const info = head.data;
  const source = info?.sources.find((s) => s.sourceId === (sourceId ?? info.sourceId)) ?? null;
  const needsToken = Boolean(info && !info.readWithAdminToken && !info.hasAdminToken);
  const panelsSupported = useHouseHaAlarmPanelSupported();

  // A lost answer may have gone through: say so and read the list again, never claim it failed.
  const failed = (err: unknown) => {
    if (houseOutcomeUnknown(err)) {
      setFailure({ text: w.notSure, unsure: true });
      void head.refetch();
    } else setFailure({ text: w.refusalText(err), unsure: false });
  };

  const read = async () => {
    setFailure(null);
    try {
      await refresh.mutateAsync(sourceId ? { sourceId } : {});
    } catch (err) {
      failed(err);
    }
  };

  const sendToken = async () => {
    setFailure(null);
    try {
      await setToken.mutateAsync({ ...(sourceId ? { sourceId } : {}), token: token.trim() });
      setTokenText('');
      await read();
    } catch (err) {
      failed(err);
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

      {info?.alarmPanels && panelsSupported ? (
        <AlarmPanels
          burrow={burrow}
          sourceId={sourceId}
          panels={info.alarmPanels}
          alarmOn={info.whombatAlarmOn === true}
          w={w}
          onFailure={(err) => {
            setFailure(null);
            failed(err);
          }}
        />
      ) : null}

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
        <Failure failure={failure} lookAgain={w.lookAgain} onLookAgain={() => void head.refetch()} />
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
  const [failure, setFailure] = useState<{ text: string; unsure: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // One change at a time: a second click while one is on its way never sends it again.
  const inFlight = useRef(false);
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
  // A branch's or loop's steps sit one step in under its “If:” or “Repeat”, so it shows which step is whose.
  const lines = [
    ...[...summary.triggers, ...summary.conditions].map((text) => ({ text, depth: 0 })),
    ...summary.stepLines,
  ];
  const neededNow = item.dependencies.filter((d) => !d.imported && d.status !== 'stays_in_ha');

  // Nothing runs it when Whombat's copy is off and Home Assistant's is off too.
  const nothingRunsIt = Boolean(rec && item.kind === 'automation' && !rec.enabled && !rec.haStillEnabled);

  const lookAgain = () => {
    invalidateHouseHaAutomations(qc);
    invalidateHouseMoves(qc);
    void detail.refetch();
  };

  // A lost answer may have gone through: say so and read it again, never claim it failed or send it again.
  const act = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setFailure(null);
    setSaid(null);
    try {
      await fn();
    } catch (err) {
      if (houseOutcomeUnknown(err)) {
        setFailure({ text: w.notSure, unsure: true });
        lookAgain();
      } else setFailure({ text: w.refusalText(err), unsure: false });
    } finally {
      inFlight.current = false;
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
      setFailure(
        houseOutcomeUnknown(err)
          ? { text: w.notSure, unsure: true }
          : { text: formatHouseError(ref?.code, locale, { reason: ref?.reason }), unsure: false },
      );
      if (houseOutcomeUnknown(err)) lookAgain();
      setFixState('idle');
    }
  };

  return (
    <section aria-label={item.name}>
      <Head title={item.name} sub={headLine(w, item)} />
      {item.haEnabled === false && !rec ? <p className={styles.hint}>{w.haOff}</p> : null}

      {rec ? (
        <>
          <h3>{w.broughtOver}</h3>
          {item.kind === 'automation' ? (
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
                      await setEnabled.mutateAsync({ whombatId: rec.whombatId, enabled: !rec.enabled });
                    })
                  }
                />
              }
            />
          ) : (
            <Row
              title={w.whombatCopy}
              line={rec.enabled ? w.adoptedLine[item.kind] : w.adoptLine[item.kind]}
              end={
                !rec.enabled ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.btnSm, styles.btnPrimary)}
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await setEnabled.mutateAsync({ whombatId: rec.whombatId, enabled: true });
                        await detail.refetch();
                      })
                    }
                  >
                    {setEnabled.isPending ? w.adopting : w.adopt}
                  </button>
                ) : null
              }
            />
          )}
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
            />
          ) : null}
          {/* While Home Assistant's is still on next to Whombat's, the owner can always say it's off there. */}
          {item.kind === 'automation' && rec.haStillEnabled && rec.enabled ? (
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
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
              {haWritable ? (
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
                    })
                  }
                >
                  {switchOff.isPending ? w.switching : w.switchOff}
                </button>
              ) : null}
            </div>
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
          <p className={styles.nativeLead}>{item.kind === 'automation' ? w.startsOff : w.bringOverNote}</p>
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

      {failure ? <Failure failure={failure} lookAgain={w.lookAgain} onLookAgain={lookAgain} /> : null}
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
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: two steps may read the same
                key={`${line.text}-${i}`}
                className={line.depth > 0 ? styles.moveLineInner : undefined}
                style={
                  line.depth > 0 ? { marginInlineStart: `${Math.min(line.depth, 4) * 18}px` } : undefined
                }
              >
                {line.text}
              </li>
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

      {rec && (item.kind !== 'automation' || !rec.enabled) ? (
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
                onClick={async () => {
                  await act(async () => {
                    await remove.mutateAsync({ whombatId: rec.whombatId });
                    await detail.refetch();
                  });
                  setAskRemove(false);
                }}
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
