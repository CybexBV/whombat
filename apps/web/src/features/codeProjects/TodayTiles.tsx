/**
 * Today's numbers (Whombat docs/decisions/projects-place.md): Landed (and how many by pull request), Fixes, New
 * features, Issues solved, Reached Beta where it counts, Threads settled, each with this week's total under it. A tile
 * opens its own list below the tiles (`codeProjects.tile`), today's or this week's: each change with its kind and where
 * the kind came from.
 */
import { codeTileCount, codeTilesShown } from '@whombat/client';
import { useCodeTile } from '@whombat/client/react';
import type { CodeTile, CodeToday } from '@whombat/core';
import type { CodeTileResponse } from '@whombat/core/contracts';
import type { MessageVars } from '@whombat/core/i18n';
import { type CSSProperties, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { SkeletonRows } from '../../components/ListState';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useWebI18n, type WebMessageKey } from '../../i18n/provider';
import { useNow } from '../messaging/useRoom';
import { whenOf } from './model';
import place from './Place.module.css';
import { usePlaceWords } from './parts';
import styles from './TodayTiles.module.css';

/** How many rows a list shows before Show all. */
const LIST_FIRST = 8;

type Range = 'today' | 'week';

export function TodayTiles({
  burrow,
  today,
  codeProjectId = null,
  wide = false,
}: {
  burrow: string;
  today: CodeToday;
  /** One project's numbers; null: every project's. */
  codeProjectId?: string | null;
  /** All tiles on one row where the page is wide enough (All projects). */
  wide?: boolean;
}) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState<CodeTile | null>(null);
  const listId = useId();
  const tiles = codeTilesShown(today);
  return (
    <>
      <div
        className={cx(styles.stats, wide && styles.wide)}
        style={wide ? ({ '--tiles': tiles.length } as CSSProperties) : undefined}
      >
        {tiles.map((tile) => {
          const n = codeTileCount(today, tile);
          const label = t(`cp.tile.${tile}`);
          const isOpen = open === tile;
          return (
            <button
              key={tile}
              type="button"
              className={cx(styles.st, isOpen && styles.stOpen)}
              aria-expanded={isOpen}
              aria-controls={isOpen ? listId : undefined}
              aria-label={t(isOpen ? 'cp.tile.hideSpoken' : 'cp.tile.spoken', {
                label,
                today: n.today,
                week: n.week,
              })}
              onClick={() => setOpen(isOpen ? null : tile)}
              data-tile={tile}
            >
              <span className={styles.l}>{label}</span>
              <span className={styles.v}>{n.today}</span>
              {tile === 'landed' ? (
                <span className={styles.sub}>{t('cp.tile.byPr', { n: today.landed.byPr })}</span>
              ) : tile === 'beta' ? (
                <span className={styles.sub}>{t('cp.tile.inBeta')}</span>
              ) : null}
              <span className={styles.wk}>{t('cp.tile.week', { n: n.week })}</span>
            </button>
          );
        })}
      </div>
      {open ? (
        <TileList
          id={listId}
          burrow={burrow}
          tile={open}
          today={today}
          codeProjectId={codeProjectId}
          onHide={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function TileList({
  id,
  burrow,
  tile,
  today,
  codeProjectId,
  onHide,
}: {
  id: string;
  burrow: string;
  tile: CodeTile;
  today: CodeToday;
  codeProjectId: string | null;
  onHide: () => void;
}) {
  const { t, tp, locale } = usePlaceWords(burrow);
  const [range, setRange] = useState<Range>('today');
  const [all, setAll] = useState(false);
  const list = useCodeTile(burrow, tile, { codeProjectId, range });
  const now = useNow(60_000);
  const rows = useMemo(
    () =>
      list.data
        ? tileRows(list.data, {
            t,
            when: (iso) => whenOf(iso, today.timeZone, locale, now),
          })
        : [],
    [list.data, t, today.timeZone, locale, now],
  );
  const shown = all ? rows : rows.slice(0, LIST_FIRST);
  const kinds = tile === 'fixes' || tile === 'features' || tile === 'landed';
  return (
    <section id={id} className={styles.list} aria-label={t(`cp.tile.${tile}`)} data-tile-list={tile}>
      <div className={styles.listHead}>
        <SegmentedControl
          size="sm"
          label={t('cp.list.range')}
          value={range}
          onChange={(v) => {
            setRange(v);
            setAll(false);
          }}
          options={[
            { value: 'today', label: t('cp.list.today') },
            { value: 'week', label: t('cp.list.week') },
          ]}
        />
        <span className={styles.spacer} />
        <button type="button" className={cx(place.link, place.linkButton)} onClick={onHide}>
          {t('cp.list.hide')}
        </button>
      </div>
      {list.isLoading ? (
        <SkeletonRows count={3} />
      ) : list.error ? (
        <p className={place.note}>{t('cp.list.failed')}</p>
      ) : rows.length === 0 ? (
        <p className={place.note}>{t('cp.list.empty')}</p>
      ) : (
        <ul className={styles.rows}>
          {shown.map((row) => (
            <TileRow key={row.key} row={row} when={whenOf(row.at, today.timeZone, locale, now)} />
          ))}
          {rows.length > shown.length ? (
            <li className={styles.more}>
              <button type="button" className={cx(place.link, place.linkButton)} onClick={() => setAll(true)}>
                {t('cp.list.showAll', { n: rows.length })}
              </button>
            </li>
          ) : null}
        </ul>
      )}
      {kinds && today.pending > 0 ? (
        <p className={cx(place.note, styles.foot)}>
          {tp('cp.list.pending', today.pending, { n: today.pending })}
        </p>
      ) : null}
      {tile !== 'settled' && today.asOf ? (
        <p className={cx(place.note, styles.foot)}>
          {t('cp.list.asOf', { time: whenOf(today.asOf, today.timeZone, locale, now) })}
        </p>
      ) : null}
    </section>
  );
}

/** One row of a tile's list, whatever the tile: its time, its title, the line under it, its kind. */
interface Row {
  key: string;
  at: string;
  title: string;
  url: string | null;
  under: Array<{ text: string; url?: string | null }>;
  kind: 'fix' | 'feature' | 'other' | 'unread' | null;
}

interface RowWords {
  t: (key: WebMessageKey, vars?: MessageVars) => string;
  when: (iso: string) => string;
}

function tileRows(data: CodeTileResponse, tr: RowWords): Row[] {
  if (data.changes)
    return data.changes.map((c) => ({
      key: c.sha,
      at: c.at,
      title: c.title,
      url: c.url,
      under: [
        ...(c.kindFrom ? [{ text: tr.t(`cp.kindFrom.${c.kindFrom}`) }] : []),
        ...(c.pullRequest
          ? [{ text: tr.t('cp.list.pr', { n: c.pullRequest.number }), url: c.pullRequest.url }]
          : []),
      ],
      kind: c.kind ?? 'unread',
    }));
  if (data.issues)
    return data.issues.map((i) => ({
      key: `${i.repo}#${i.number}`,
      at: i.closedAt,
      title: i.title,
      url: i.url,
      under: [{ text: `${i.repo} #${i.number}` }],
      kind: null,
    }));
  if (data.beta)
    return data.beta.map((b) => ({
      key: b.sha,
      at: b.betaAt,
      title: b.title,
      url: b.url,
      under: [
        { text: tr.t('cp.list.betaAt', { landed: tr.when(b.landedAt), beta: tr.when(b.betaAt) }) },
        ...(b.version ? [{ text: tr.t('cp.list.version', { version: b.version }) }] : []),
      ],
      kind: null,
    }));
  return (data.settled ?? []).map((s) => ({
    key: s.threadId,
    at: s.at,
    title: s.title,
    url: null,
    under: [{ text: tr.t(`cp.why.${s.why}`) }],
    kind: null,
  }));
}

function TileRow({ row, when }: { row: Row; when: string }) {
  const { t } = useWebI18n();
  return (
    <li className={styles.row}>
      <span className={styles.time}>{when}</span>
      <div className={styles.body}>
        <div className={styles.title}>
          {row.url ? (
            <a href={row.url} target="_blank" rel="noreferrer" className={styles.titleLink}>
              {row.title}
            </a>
          ) : (
            row.title
          )}
        </div>
        {row.under.length ? (
          <div className={styles.why}>
            {row.under.map((u, i) => (
              <span key={u.text}>
                {i > 0 ? ' · ' : null}
                {u.url ? (
                  <a href={u.url} target="_blank" rel="noreferrer" className={styles.whyLink}>
                    {u.text}
                  </a>
                ) : (
                  u.text
                )}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {row.kind ? (
        <span className={cx(styles.kind, row.kind !== 'other' && row.kind !== 'unread' && styles.kindOwn)}>
          {t(`cp.kind.${row.kind}`)}
        </span>
      ) : null}
    </li>
  );
}
