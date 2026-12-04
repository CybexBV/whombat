/**
 * House settings → the Home Assistant source: what still needs Home Assistant (counted per reading and control, with
 * what to do about each), pausing it, and removing it once nothing needs it; and the row of devices kept from a
 * Home Assistant that was removed.
 */
import { formatHouseError, formatHouseTime, houseRefusal } from '@whombat/client/house';
import { useDecideHouseInventory, useRefreshHouseInventory } from '@whombat/client/house-inventory/react';
import {
  formatHaBlockers,
  formatHaNeedLine,
  formatHaSwitchOffError,
  groupHaNeeds,
  haNeedsTotalsRows,
  haRemovalRefusal,
  houseSwitchOffWords,
} from '@whombat/client/house-switch-off';
import { useHouseHaNeeds, usePauseHouseHa, useRemoveHouseHa } from '@whombat/client/house-switch-off/react';
import type { HouseHaNeedItem, HouseSourceSummary } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { useDialogFocus } from './useDialogFocus';

/** What can be left behind from the list itself (the rest is changed where it lives). */
const LEAVABLE = new Set(['drop', 'decide', 'move']);

/** The words of a refusal: the switch-off's own, else House's general ones. */
function useRefusalWords() {
  const { tag: locale } = useWebI18n();
  return (err: unknown): string => {
    const named = haRemovalRefusal(err);
    if (named) return formatHaBlockers(named.blockers, named.count, locale);
    const ref = houseRefusal(err);
    return formatHaSwitchOffError(ref?.code, locale) ?? formatHouseError(ref?.code, locale);
  };
}

/** The Home Assistant source's row: how much still needs it, and the way in. */
export function HaNeedsSourceRow({
  burrow,
  sourceId,
  onOpen,
}: {
  burrow: string;
  sourceId: string;
  onOpen: () => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseSwitchOffWords(locale);
  const needs = useHouseHaNeeds(burrow, { sourceId });
  const first = needs.data?.pages[0];
  const line = !first
    ? ''
    : first.ready
      ? w.ready
      : !first.readAt
        ? w.neverRead
        : w.still(first.totals.needed);
  return (
    <div className={styles.ctl}>
      <div className={styles.ctlTx}>
        <b>{w.title}</b>
        {line ? <small>{line}</small> : null}
      </div>
      <div className={styles.ctlEnd}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          onClick={onOpen}
          aria-label={`${w.open}: ${w.title}`}
        >
          {w.open}
        </button>
      </div>
    </div>
  );
}

/** The source keeping the devices of a removed Home Assistant: how many, and removing them on the owner's word. */
export function KeptHaSourceRow({
  burrow,
  source,
  onToast,
  onError,
}: {
  burrow: string;
  source: HouseSourceSummary;
  onToast: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseSwitchOffWords(locale);
  const remove = useRemoveHouseHa(burrow);
  const refusal = useRefusalWords();
  const [asking, setAsking] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(asking, ref);
  return (
    <>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{w.kept}</b>
          <small>{w.keptSource.line(source.deviceCount)}</small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
            aria-label={`${w.keptSource.remove}: ${w.kept}`}
            onClick={() => setAsking(true)}
          >
            {w.keptSource.remove}
          </button>
        </div>
      </div>
      {asking ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => setAsking(false)}
            aria-hidden="true"
          />
          <div
            ref={ref}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={w.keptSource.confirmTitle}
          >
            <h2>{w.keptSource.confirmTitle}</h2>
            <p>{w.keptSource.confirmBody}</p>
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button type="button" className={styles.btn} onClick={() => setAsking(false)}>
                {w.remove.cancel}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={remove.isPending}
                onClick={async () => {
                  try {
                    await remove.mutateAsync({ sourceId: source.id });
                    setAsking(false);
                    onToast(w.remove.done);
                  } catch (err) {
                    setAsking(false);
                    onError(refusal(err));
                  }
                }}
              >
                {w.remove.confirm}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

/** The page: totals, every item with what to do, Pause, and Remove. */
export function HouseHaNeedsSubView({
  burrow,
  sourceId,
  onToast,
  onRemoved,
}: {
  burrow: string;
  sourceId: string;
  onToast: (message: string) => void;
  onRemoved: () => void;
}) {
  const { t, tag: locale } = useWebI18n();
  const w = houseSwitchOffWords(locale);
  const needs = useHouseHaNeeds(burrow, { sourceId });
  const pause = usePauseHouseHa(burrow);
  const remove = useRemoveHouseHa(burrow);
  const decide = useDecideHouseInventory(burrow);
  const refresh = useRefreshHouseInventory(burrow);
  const refusal = useRefusalWords();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(asking, ref);

  const pages = needs.data?.pages ?? [];
  const head = pages[0];
  const items = pages.flatMap((p) => p.items);

  if (needs.isLoading) return <p className={styles.hint}>{t('common.loading')}</p>;
  if (!head) {
    return (
      <>
        <p className={styles.hint}>{w.failed}</p>
        <button type="button" className={styles.btn} onClick={() => void needs.refetch()}>
          {w.tryAgain}
        </button>
      </>
    );
  }

  const leaveBehind = async (item: HouseHaNeedItem) => {
    if (!item.decide) return;
    setError(null);
    try {
      await decide.mutateAsync({ sourceId, ...item.decide, decision: 'drop' });
      await needs.refetch();
    } catch (err) {
      setError(refusal(err));
    }
  };

  const setPaused = async (paused: boolean) => {
    setError(null);
    try {
      await pause.mutateAsync({ sourceId, paused });
    } catch (err) {
      setError(refusal(err));
    }
  };

  // Reads Home Assistant again first (a paused one isn't asked), then counts from that read.
  const checkAgain = async () => {
    setError(null);
    try {
      if (!head.paused) await refresh.mutateAsync({ sourceId });
    } catch (err) {
      setError(refusal(err));
    }
    await needs.refetch();
  };
  const checking = refresh.isPending || needs.isFetching;

  return (
    <>
      {error ? (
        <p className={styles.errorNote} role="alert">
          {error}
        </p>
      ) : null}
      <h3>{w.title}</h3>
      <p className={styles.hint}>{head.ready ? w.ready : w.intro}</p>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{head.name}</b>
          <small>
            {head.readAt
              ? interpolate(w.lastRead, { when: formatHouseTime(head.readAt, { locale }) })
              : w.neverRead}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={checking}
            onClick={() => void checkAgain()}
          >
            {checking ? w.checking : w.check}
          </button>
        </div>
      </div>
      {haNeedsTotalsRows(head.totals, locale).map((row) => (
        <div key={row.key} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{row.label}</b>
            <small>{row.value}</small>
          </div>
        </div>
      ))}

      {groupHaNeeds(items).map((group) => (
        <section key={group.kind} aria-label={w.kinds[group.kind]}>
          <h3>{w.kinds[group.kind]}</h3>
          {group.items.map((item) => {
            const line = formatHaNeedLine(item, locale);
            return (
              <div key={`${item.kind}:${item.key}`} className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{item.name}</b>
                  <small>
                    {line.why} · {line.todo}
                  </small>
                </div>
                {item.decide && LEAVABLE.has(item.todo) ? (
                  <div className={styles.ctlEnd}>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.btnSm)}
                      disabled={decide.isPending}
                      aria-label={`${w.leaveBehind}: ${item.name}`}
                      onClick={() => void leaveBehind(item)}
                    >
                      {w.leaveBehind}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      ))}
      {needs.hasNextPage ? (
        <button
          type="button"
          className={styles.btn}
          disabled={needs.isFetchingNextPage}
          onClick={() => void needs.fetchNextPage()}
        >
          {w.showMore}
        </button>
      ) : null}

      <h3>{w.pause.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{head.paused ? w.paused : w.pause.title}</b>
          <small>
            {head.paused && head.pausedAt
              ? interpolate(w.pause.since, { when: formatHouseTime(head.pausedAt, { locale }) })
              : w.pause.hint}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            role="switch"
            aria-checked={head.paused}
            aria-label={w.pause.title}
            className={styles.sw}
            disabled={pause.isPending}
            onClick={() => void setPaused(!head.paused)}
          />
        </div>
      </div>

      <h3>{w.remove.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{w.remove.title}</b>
          <small>
            {head.ready
              ? w.remove.hint
              : head.readAt
                ? `${w.still(head.totals.needed)}. ${w.remove.blocked}`
                : w.neverRead}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
            disabled={!head.ready || remove.isPending}
            onClick={() => setAsking(true)}
          >
            {w.remove.confirm}
          </button>
        </div>
      </div>

      {asking ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => setAsking(false)}
            aria-hidden="true"
          />
          <div
            ref={ref}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={w.remove.confirmTitle}
          >
            <h2>{w.remove.confirmTitle}</h2>
            <p>{w.remove.confirmBody}</p>
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button type="button" className={styles.btn} onClick={() => setAsking(false)}>
                {w.remove.cancel}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={remove.isPending}
                onClick={async () => {
                  setError(null);
                  try {
                    await remove.mutateAsync({ sourceId });
                    setAsking(false);
                    onToast(w.remove.done);
                    onRemoved();
                  } catch (err) {
                    setAsking(false);
                    setError(refusal(err));
                    void needs.refetch();
                  }
                }}
              >
                {remove.isPending ? w.remove.removing : w.remove.confirm}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
