/**
 * The person's homes in All Whombats' Inbox (docs/decisions/multi-box.md): while the Inbox shows, each home this browser
 * is on is read over the person's own sealed session to it, and its problems become at most one row per kind, drawn
 * in the Inbox's row look with the home's house and name first on its line. A row opens the home's page for it.
 */

import { WhombatLogo } from '@whombat/brand/logo';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import {
  type HomeHealthRead,
  type HomeInboxRow,
  homeInboxCount,
  homeInboxRows,
  watchHomeHealth,
} from '@whombat/client/unified';
import { HardDrive, Pause, TriangleAlert, UserPlus } from 'lucide-react';
import { type MouseEvent, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useHomeBoxEntries, useHomeHub } from '../homeBoxApp/homeHubContext';
import { homeBoxUrl } from '../homeBoxApp/homeOnlyPath';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import { ensureHomeBoxHubReady, getReadyHomeBoxHub, homeBoxDisplayName } from '../homeBoxApp/lazyHub';
import styles from '../needsYou/NeedsYouScreen.module.css';
import own from './allHomes.module.css';
import unifiedStyles from './unified.module.css';

/** A home the Inbox can read: one the person is on, with a way to reach it from here. */
function readable(entry: HomeBoxEntry): boolean {
  return entry.state === 'ready' && entry.reach.length > 0;
}

/**
 * What the homes add to All Whombats' Inbox count while the Inbox shows, for the sidebar's badge beside it (nothing is
 * read while it doesn't show, so it counts nothing then).
 */
const counted = (() => {
  let count = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => count,
    set(next: number) {
      if (next === count) return;
      count = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
})();

/**
 * The homes All Whombats' Inbox reads over the browser's own sessions to them: their rows come from there, so the
 * passkey's At home card leaves them out.
 */
export function useAllHomeRowBoxes(): readonly string[] {
  const entries = useHomeBoxEntries(useHomeHub());
  const key = entries
    .filter(readable)
    .map((e) => e.box)
    .join('\n');
  return useMemo(() => (key ? key.split('\n') : []), [key]);
}

/** What the homes' rows add to All Whombats' Inbox count now. */
export function useAllHomeInboxCount(): number {
  return useSyncExternalStore(counted.subscribe, counted.get, counted.get);
}

/**
 * The homes' rows for All Whombats' Inbox, read while the page that calls it shows: each readable home's session (the
 * one the app keeps for it), read once it is open and again when the home says something changed.
 */
export function useAllHomeRows(): readonly HomeInboxRow[] {
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const { tag: locale } = useWebI18n();
  const homes = useMemo(() => entries.filter(readable), [entries]);
  const boxes = homes.map((e) => e.box).join('\n');
  const [health, setHealth] = useState<ReadonlyMap<string, HomeHealthRead>>(new Map());

  // biome-ignore lint/correctness/useExhaustiveDependencies: the watches follow which homes there are (`boxes`), not each new entry object.
  useEffect(() => {
    if (!hub || homes.length === 0) return;
    let live = true;
    const watches: { stop(): void }[] = [];
    const attach = (target: HomeBoxHub) => {
      if (!live) return;
      for (const entry of homes) {
        const connection = target.connection(entry.box);
        if (!connection) continue;
        watches.push(
          watchHomeHealth(connection, (read) =>
            setHealth((cur) => {
              if (cur.get(entry.box) === read) return cur;
              const next = new Map(cur);
              next.set(entry.box, read);
              return next;
            }),
          ),
        );
      }
    };
    const ready = getReadyHomeBoxHub(hub);
    if (ready) {
      attach(ready);
    } else {
      void ensureHomeBoxHubReady(hub).then(
        (resolved) => {
          if (resolved) attach(resolved);
        },
        () => {},
      );
    }
    return () => {
      live = false;
      for (const w of watches) w.stop();
    };
  }, [hub, boxes]);

  const rows = useMemo(
    () =>
      homes.flatMap((entry) =>
        homeInboxRows({ box: entry.box, name: homeBoxDisplayName(entry) }, health.get(entry.box) ?? null, {
          now: new Date(),
          locale,
        }),
      ),
    [homes, health, locale],
  );

  const count = homeInboxCount(rows);
  useEffect(() => counted.set(count), [count]);
  useEffect(() => () => counted.set(0), []);
  return rows;
}

const KIND_ICONS = { devices: TriangleAlert, joins: UserPlus, backup: HardDrive, paused: Pause } as const;

/** A home's row in the Inbox's look: its tile, its words, the home first on its line; its title opens the home's page. */
export function HomeInboxRowView({ row }: { row: HomeInboxRow }) {
  const hub = useHomeHub();
  const path =
    row.kind === 'backup'
      ? '/settings?section=updates'
      : row.kind === 'paused'
        ? '/settings?section=control'
        : row.path;
  const href = homeBoxUrl(row.box, path);
  const headId = `need-${row.key}`;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!hub || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    hub.open(row.box, path);
  };
  return (
    <article
      className={cx(styles.row, own.row)}
      aria-labelledby={headId}
      data-home-inbox-row={row.kind}
      data-homebox={row.box}
      data-tone={row.tone === 'warn' ? 'warn' : undefined}
    >
      <div className={cx(styles.tile, row.tone === 'warn' && own.warnTile)} aria-hidden="true">
        <Icon icon={KIND_ICONS[row.kind]} size={16} />
      </div>
      <div className={styles.text}>
        <h3 id={headId} className={styles.title}>
          <a href={href} className={styles.titleLink} aria-label={row.label} title={row.hint} onClick={open}>
            {row.title}
          </a>
        </h3>
        {row.body ? <p className={styles.body}>{row.body}</p> : null}
        <p className={styles.meta}>
          <HomeTag name={row.home} />
        </p>
      </div>
    </article>
  );
}

/** The home a row belongs to: its house and its name, where a Whombat's dot and name sit. */
export function HomeTag({ name }: { name: string }) {
  return (
    <span className={unifiedStyles.tag} data-home-tag="">
      <WhombatLogo product="home" height={10} />
      {name}
    </span>
  );
}
