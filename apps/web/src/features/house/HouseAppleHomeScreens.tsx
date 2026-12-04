/**
 * House settings → Apple Home (docs/decisions/house-homekit-bridge.md): on or off, the bridge's status, the setup code
 * shown only when asked, what Apple Home shows (everyday devices and doors, with a door's own “may also open” and its
 * plain warning), starting from what Home Assistant showed, the 149-device limit, and a reset asked before it is sent.
 */
import {
  APPLE_HOME_FILTERS,
  appleHomeDoorAllowed,
  appleHomeDoorCanAct,
  appleHomeFromHaIds,
  appleHomeOverLimit,
  appleHomePickCount,
  appleHomeWithFromHa,
  formatAppleHomeDeviceKind,
  formatAppleHomeError,
  formatAppleHomeRow,
  formatAppleHomeStatus,
  formatHouseError,
  houseAppleHomeWords,
  houseRefusal,
  sameAppleHomePicks,
  setAppleHomeDoor,
  setAppleHomeDoorAllow,
  setAppleHomeDoorDefault,
  setAppleHomeEveryday,
} from '@whombat/client/house';
import {
  useHouseAppleHome,
  useHouseAppleHomeCode,
  useHouseAppleHomeDevices,
  useHouseAppleHomeFromHa,
  useHouseAppleHomeReset,
  useHouseAppleHomeSet,
} from '@whombat/client/house/react';
import type { HouseAppleHomePairing, HouseAppleHomePicks } from '@whombat/core';
import type { HouseAppleHomeDevicesFilter } from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { Fragment, type MutableRefObject, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { QrCode } from '../../components/QrCode';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { useUnsavedChanges } from './settingsGuard';
import { useDialogFocus } from './useDialogFocus';

/** What the settings sheet's Back and Escape ask Apple Home first: true when it closed its own question. */
export type AppleHomeBack = MutableRefObject<(() => boolean) | null>;

/** A refusal in the owner's words: Apple Home's own first, else House's. */
function refusalWords(err: unknown, locale: string | undefined): string {
  const code = houseRefusal(err)?.code;
  return formatAppleHomeError(code, locale) ?? formatHouseError(code, locale);
}

/** The Apple Home row in House settings. */
export function AppleHomeSettingsRow({ burrow, onOpen }: { burrow: string; onOpen: () => void }) {
  const { tag: locale } = useWebI18n();
  const w = houseAppleHomeWords(locale);
  const page = useHouseAppleHome(burrow).data;
  return (
    <>
      <h3>{w.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{w.switch.label}</b>
          <small>{page ? formatAppleHomeRow(page.enabled, page.picks, locale) : w.row.off}</small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            aria-label={`${page?.enabled ? w.row.change : w.row.set}: ${w.title}`}
            onClick={onOpen}
          >
            {page?.enabled ? w.row.change : w.row.set}
          </button>
        </div>
      </div>
    </>
  );
}

export function HouseAppleHomeSubView({
  burrow,
  rooms,
  backRef,
  onToast,
}: {
  burrow: string;
  rooms: readonly { id: string; name: string }[];
  backRef: AppleHomeBack;
  onToast: (message: string) => void;
}) {
  const { t, tag: locale } = useWebI18n();
  const w = houseAppleHomeWords(locale);
  const pageQuery = useHouseAppleHome(burrow, { poll: true });
  const page = pageQuery.data;
  const set = useHouseAppleHomeSet(burrow);
  const code = useHouseAppleHomeCode(burrow);
  const fromHa = useHouseAppleHomeFromHa(burrow, { enabled: Boolean(page?.available) }).data;
  const [draft, setDraft] = useState<HouseAppleHomePicks | null>(null);
  const [filter, setFilter] = useState<HouseAppleHomeDevicesFilter>('all');
  const [query, setQuery] = useState('');
  const devices = useHouseAppleHomeDevices(burrow, filter, query, { enabled: Boolean(page?.available) });
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  backRef.current = () => {
    if (asking) {
      setAsking(false);
      return true;
    }
    return false;
  };
  useEffect(
    () => () => {
      backRef.current = null;
    },
    [backRef],
  );
  useUnsavedChanges(Boolean(page && draft !== null && !sameAppleHomePicks(draft, page.picks)));

  if (pageQuery.isLoading) return <p className={styles.hint}>{t('common.loading')}</p>;
  if (!page) {
    return (
      <p className={styles.errorNote} role="alert">
        {pageQuery.error ? refusalWords(pageQuery.error, locale) : formatHouseError(null, locale)}
      </p>
    );
  }
  if (!page.available) return <p className={styles.hint}>{w.unavailable}</p>;

  const picks = draft ?? page.picks;
  const changed = draft !== null && !sameAppleHomePicks(draft, page.picks);
  const over = appleHomeOverLimit(picks, page.maxBridged);
  const status = formatAppleHomeStatus(page.bridge, locale);
  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name ?? null;
  const edit = (next: (p: HouseAppleHomePicks) => HouseAppleHomePicks) => setDraft(next(picks));
  const fromHaIds = fromHa?.available ? appleHomeFromHaIds(fromHa) : [];
  const fromHaNew = fromHaIds.filter(
    (id) => !picks.exposedDeviceIds.includes(id) && !picks.doors.exposedDeviceIds.includes(id),
  ).length;

  const turn = async (enabled: boolean) => {
    setError(null);
    try {
      await set.mutateAsync({ enabled });
      if (!enabled) code.hide();
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };
  const save = async () => {
    setError(null);
    try {
      await set.mutateAsync({ picks });
      setDraft(null);
      onToast(w.picks.saved);
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };

  return (
    <>
      {error ? (
        <p className={styles.errorNote} role="alert">
          {error}
        </p>
      ) : null}
      <h3>{w.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{w.switch.label}</b>
          <small>{w.switch.hint}</small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            role="switch"
            aria-checked={page.enabled}
            aria-label={w.switch.label}
            className={styles.sw}
            disabled={set.isPending}
            onClick={() => void turn(!page.enabled)}
          />
        </div>
      </div>
      {page.enabled ? (
        <>
          <div className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{status.title}</b>
              {status.line ? <small>{status.line}</small> : null}
            </div>
          </div>
          <div className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{w.code.title}</b>
              <small>{page.bridge.state === 'running' ? w.code.hint : w.code.none}</small>
            </div>
            <div className={styles.ctlEnd}>
              {code.pairing ? (
                <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={code.hide}>
                  {w.code.hide}
                </button>
              ) : (
                <button
                  type="button"
                  className={cx(styles.btn, styles.btnSm)}
                  disabled={code.isPending || page.bridge.state !== 'running'}
                  onClick={() => void code.show()}
                >
                  {w.code.show}
                </button>
              )}
            </div>
          </div>
          {code.pairing ? (
            <div className={cx(styles.ctl, styles.ctlPad)}>
              <QrCode value={code.pairing.setupUri} size={144} label={w.code.qr} />
              <div className={styles.ctlTx}>
                <b className={styles.nativeCode}>{code.pairing.setupCode}</b>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      <h3>
        {w.picks.title} ·{' '}
        {interpolate(w.picks.count, { count: appleHomePickCount(picks), max: page.maxBridged })}
      </h3>
      {over > 0 ? (
        <p className={styles.errorNote} role="alert">
          {interpolate(w.picks.tooMany, { max: page.maxBridged, count: appleHomePickCount(picks) })}
        </p>
      ) : null}
      {fromHa?.available && fromHaNew > 0 ? (
        <div className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{w.fromHa.title}</b>
            <small>
              {w.fromHa.line(fromHaIds.length)}
              {fromHa.skippedCount > 0 ? ` ${w.fromHa.skipped(fromHa.skippedCount)}` : ''}
            </small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              onClick={() => {
                edit((p) => appleHomeWithFromHa(p, fromHa));
                onToast(w.fromHa.used);
              }}
            >
              {w.fromHa.use}
            </button>
          </div>
        </div>
      ) : null}

      <div className={styles.fieldRow}>
        <fieldset className={styles.pick} aria-label={w.picks.title} style={{ border: 0, margin: 0 }}>
          {APPLE_HOME_FILTERS.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {w.picks.filter[f]}
            </button>
          ))}
        </fieldset>
      </div>
      <input
        type="search"
        className={styles.input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={w.picks.search}
        aria-label={w.picks.search}
      />
      {devices.devices.length === 0 && !devices.isFetching ? (
        <p className={styles.hint}>
          {query.trim()
            ? interpolate(w.picks.noMatch, { query: query.trim() })
            : filter === 'picked'
              ? w.picks.none
              : w.picks.empty}
        </p>
      ) : null}
      {devices.devices.map((d) => {
        const everyday = picks.exposedDeviceIds.includes(d.id);
        const door = picks.doors.exposedDeviceIds.includes(d.id);
        const allowed = appleHomeDoorAllowed(picks, d.id);
        // A device that is both everyday and a door has two switches, each with its own word beside it.
        const both = d.everyday && d.door !== null;
        return (
          <Fragment key={d.id}>
            <div className={styles.ctl}>
              <div className={styles.ctlTx}>
                <b>{d.name}</b>
                <small>
                  {[roomName(d.roomId), formatAppleHomeDeviceKind(d, locale)].filter(Boolean).join(' · ')}
                  {door && !appleHomeDoorCanAct(d) ? ` · ${w.doors.onlyShown}` : ''}
                </small>
              </div>
              <div className={styles.ctlEnd}>
                {d.everyday && both ? (
                  <small className={styles.swLabel} aria-hidden="true">
                    {w.picks.everyday}
                  </small>
                ) : null}
                {d.everyday ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={everyday}
                    aria-label={interpolate(w.picks.everydayLabel, { name: d.name })}
                    className={styles.sw}
                    onClick={() => edit((p) => setAppleHomeEveryday(p, d.id, !everyday))}
                  />
                ) : null}
                {d.door && both ? (
                  <small className={styles.swLabel} aria-hidden="true">
                    {w.picks.door}
                  </small>
                ) : null}
                {d.door ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={door}
                    aria-label={interpolate(w.picks.doorLabel, { name: d.name })}
                    className={styles.sw}
                    onClick={() => edit((p) => setAppleHomeDoor(p, d.id, !door))}
                  />
                ) : null}
              </div>
            </div>
            {door && appleHomeDoorCanAct(d) ? (
              <div className={cx(styles.ctl, styles.ctlSub)}>
                <div className={styles.ctlTx}>
                  <b>{w.doors.allow}</b>
                  <small>{w.doors.allowWarn}</small>
                </div>
                <div className={styles.ctlEnd}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={allowed}
                    aria-label={interpolate(w.doors.allowLabel, { name: d.name })}
                    className={styles.sw}
                    onClick={() => edit((p) => setAppleHomeDoorAllow(p, d.id, !allowed))}
                  />
                </div>
              </div>
            ) : null}
          </Fragment>
        );
      })}
      {devices.hasMore ? (
        <div className={styles.fieldRow}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={devices.isFetching}
            onClick={devices.more}
          >
            {w.picks.more}
          </button>
        </div>
      ) : null}

      <h3>{w.doors.title}</h3>
      <div className={styles.fieldRow}>
        <fieldset className={styles.pick} aria-label={w.doors.title} style={{ border: 0, margin: 0 }}>
          {(['read_only', 'safe_only'] as const).map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={picks.doors.actionPolicy === p}
              onClick={() => edit((cur) => setAppleHomeDoorDefault(cur, p))}
            >
              {w.doors[p].label}
            </button>
          ))}
        </fieldset>
      </div>
      <p className={styles.hint}>{w.doors[picks.doors.actionPolicy].hint}</p>

      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={!changed || over > 0 || set.isPending}
          onClick={() => void save()}
        >
          {w.picks.save}
        </button>
      </div>

      <h3>{w.reset.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{w.reset.title}</b>
          <small>{w.reset.hint}</small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
            onClick={() => setAsking(true)}
          >
            {w.reset.button}
          </button>
        </div>
      </div>
      {asking ? (
        <ResetDialog
          burrow={burrow}
          onClose={() => setAsking(false)}
          onDone={(pairing) => {
            setAsking(false);
            code.set(pairing);
            // While Apple Home is off there is no code yet: it shows once Apple Home is on.
            onToast(page.enabled ? w.reset.done : w.reset.doneOff);
          }}
          onRefused={(err) => {
            setAsking(false);
            setError(refusalWords(err, locale));
          }}
        />
      ) : null}
    </>
  );
}

/** The question before a reset; a reset is never sent again by itself. */
function ResetDialog({
  burrow,
  onClose,
  onDone,
  onRefused,
}: {
  burrow: string;
  onClose: () => void;
  onDone: (pairing: HouseAppleHomePairing | null) => void;
  onRefused: (err: unknown) => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseAppleHomeWords(locale).reset;
  const reset = useHouseAppleHomeReset(burrow);
  const [lost, setLost] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(true, ref);
  const confirm = async () => {
    setLost(false);
    let pairing: HouseAppleHomePairing | null = null;
    try {
      await reset.mutateAsync({
        onPairing: (p) => {
          pairing = p;
        },
      });
      onDone(pairing);
    } catch (err) {
      if (houseRefusal(err)) onRefused(err);
      else setLost(true);
    }
  };
  return (
    <>
      <div className={cx(styles.scrim, styles.scrimTop)} onClick={onClose} aria-hidden="true" />
      <div
        ref={ref}
        tabIndex={-1}
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={w.ask}
      >
        <h2>{w.ask}</h2>
        <p>{w.body}</p>
        {lost ? (
          <p className={styles.errorNote} role="alert">
            {w.lost}
          </p>
        ) : null}
        <div className={cx(styles.rowEnd, styles.fieldRow)}>
          <button type="button" className={styles.btn} onClick={onClose}>
            {w.cancel}
          </button>
          <button
            type="button"
            className={cx(styles.btn, styles.btnDanger)}
            disabled={reset.isPending || lost}
            onClick={() => void confirm()}
          >
            {w.confirm}
          </button>
        </div>
      </div>
    </>
  );
}
