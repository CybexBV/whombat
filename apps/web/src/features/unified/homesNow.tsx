/**
 * Your homes in a Whombat's Inbox, for one Whombat and for All Whombats alike (docs/decisions/product-apps.md): each
 * home this browser is on, read over the person's own sealed session to it while the Inbox shows (`homeGlance.ts`),
 * with the ways into Home's own pages for the next step. Nothing shows for a person without a home, nothing counts in a
 * badge (Home sends the household's alerts), and a door is only an address of the home's page: it carries no reading.
 */

import { WhombatLogo } from '@whombat/brand/logo';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import { allWhombatsWords } from '@whombat/client/unified';
import { formatClock } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { Activity, LayoutGrid, type LucideIcon, MessageCircle, Plus, Zap } from 'lucide-react';
import { type MouseEvent, useEffect, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import home from '../home/Home.module.css';
import { useHomeBoxEntries, useHomeHub, useOpenHomeBox } from '../homeBoxApp/homeHubContext';
import { homeBoxUrl } from '../homeBoxApp/homeOnlyPath';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import { ensureHomeBoxHubReady, getReadyHomeBoxHub, homeBoxDisplayName } from '../homeBoxApp/lazyHub';
import styles from '../needsYou/NeedsYouScreen.module.css';
import issues from './allHomesIssues.module.css';
import {
  type HomeDoorKey,
  type HomeGlanceConnection,
  type HomeGlanceRead,
  type HomeGlanceView,
  type HomeGlanceWords,
  homeDoorPath,
  homeDoors,
  homeGlanceView,
  homeRoomPath,
  watchHomeGlance,
} from './homeGlance';
import own from './homesNow.module.css';

/** A home the Inbox can read: one the person is on, with a way to reach it from here. */
function readable(entry: HomeBoxEntry): boolean {
  return entry.state === 'ready' && entry.reach.length > 0;
}

/** The homes Your homes shows, so the At home card (the passkey's) leaves them out. */
export function useHomesNowBoxes(): readonly string[] {
  const entries = useHomeBoxEntries(useHomeHub());
  const key = entries
    .filter(readable)
    .map((e) => e.box)
    .join('\n');
  return useMemo(() => (key ? key.split('\n') : []), [key]);
}

const DOOR_ICONS: Record<HomeDoorKey, LucideIcon> = {
  rooms: LayoutGrid,
  energy: Zap,
  devices: Activity,
  routine: Plus,
  ask: MessageCircle,
};

/** Each home's read and the Home API its session speaks, while the Inbox shows. */
interface HomeNow {
  read: HomeGlanceRead;
  api: { major: number; minor: number } | null;
}

const WAITING: HomeNow = { read: { kind: 'waiting' }, api: null };

/**
 * Reads each readable home while the page that calls it shows: its session (the one the app keeps for it), once it is
 * open and again when the home says something changed. Stops when the page goes; nothing it read stays.
 */
function useHomesNow(hub: HomeBoxHub, homes: readonly HomeBoxEntry[]): ReadonlyMap<string, HomeNow> {
  const [now, setNow] = useState<ReadonlyMap<string, HomeNow>>(new Map());
  const boxes = homes.map((e) => e.box).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the watches follow which homes there are (`boxes`), not each new entry object.
  useEffect(() => {
    let live = true;
    const watches: { stop(): void }[] = [];
    const attach = (target: HomeBoxHub) => {
      if (!live) return;
      for (const entry of homes) {
        const connection = target.connection(entry.box);
        if (!connection) continue;
        watches.push(
          watchHomeGlance(connection as HomeGlanceConnection, (read) => {
            const state = connection.state();
            const api = state.phase === 'open' ? { major: state.api.major, minor: state.api.minor } : null;
            setNow((cur) => {
              const next = new Map(cur);
              next.set(entry.box, { read, api: api ?? cur.get(entry.box)?.api ?? null });
              return next;
            });
          }),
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
      setNow(new Map());
    };
  }, [hub, boxes]);
  return now;
}

/** Your homes: one card with each home the browser is on; nothing without one. */
export function HomesNow() {
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const homes = useMemo(() => entries.filter(readable), [entries]);
  if (!hub || homes.length === 0) return null;
  return <HomesNowLive hub={hub} homes={homes} />;
}

/** The card while there are homes to read: their sessions are watched only while it shows. */
function HomesNowLive({ hub, homes }: { hub: HomeBoxHub; homes: readonly HomeBoxEntry[] }) {
  const now = useHomesNow(hub, homes);
  const open = useOpenHomeBox();
  return (
    <HomesNowView
      homes={homes.map((e) => ({ box: e.box, name: homeBoxDisplayName(e), now: now.get(e.box) ?? WAITING }))}
      onOpen={open}
    />
  );
}

/** What the card draws for one home. */
export interface YourHome {
  box: string;
  name: string;
  now: HomeNow;
}

/** The card itself, apart from where its homes come from (tests give their own). */
export function HomesNowView({
  homes,
  onOpen,
  timeZone,
}: {
  homes: readonly YourHome[];
  onOpen: (box: string, rest?: string) => void;
  /** The clock the read times are given in; the browser's own by default. */
  timeZone?: string;
}) {
  const { t, tp, tag: locale } = useWebI18n();
  const id = `your-homes-${useId().replace(/:/g, '')}`;
  const words = useMemo(
    (): HomeGlanceWords => ({
      calm: t('homeDoors.calm'),
      using: t('homeDoors.using'),
      fromSun: (power) => t('homeDoors.fromSun', { power }),
      lights: t('homeDoors.lights'),
      lightsOn: (n) => t('homeDoors.lightsOn', { n }),
      lightsIn: (rooms) => tp('homeDoors.lightsIn', rooms),
      lightsOff: t('homeDoors.lightsOff'),
      open: t('homeDoors.open'),
      openNone: t('homeDoors.openNone'),
    }),
    [t, tp],
  );
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (homes.length === 0) return null;
  return (
    <section className={cx(home.card, styles.group)} aria-labelledby={id} data-your-homes="">
      <header className={styles.head}>
        <h2 id={id}>{t('homeDoors.title')}</h2>
      </header>
      <p className={issues.line}>{t('homeDoors.line')}</p>
      <div className={styles.rows}>
        {homes.map((h) => (
          <HomeCard
            key={h.box}
            home={h}
            view={h.now.read.kind === 'read' ? homeGlanceView(h.now.read.overview, words, locale) : null}
            readAt={h.now.read.kind === 'read' ? formatClock(new Date(h.now.read.at), zone) : null}
            onOpen={onOpen}
          />
        ))}
      </div>
    </section>
  );
}

/** Opens a home's page in this tab the app's way; a modified click keeps the browser's (a new tab). */
function opener(onOpen: (box: string, rest?: string) => void, box: string, rest: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onOpen(box, rest);
  };
}

/** One home: its house and name, how it is, its readings and rooms, and the doors into its pages. */
function HomeCard({
  home: h,
  view,
  readAt,
  onOpen,
}: {
  home: YourHome;
  view: HomeGlanceView | null;
  readAt: string | null;
  onOpen: (box: string, rest?: string) => void;
}) {
  const { t, tp, tag: locale } = useWebI18n();
  const headId = `your-home-${h.box}`;
  const on = (label: string) => interpolate(allWhombatsWords(locale).homes.rowOn, { label, home: h.name });
  const read = h.now.read;
  const state =
    read.kind === 'waiting' ? t('homeDoors.waiting') : read.kind === 'failed' ? t('homeDoors.failed') : null;
  return (
    <article
      className={cx(styles.row, own.home)}
      aria-labelledby={headId}
      data-your-home={h.box}
      data-state={read.kind}
      data-tone={view?.tone}
    >
      <div className={cx(styles.tile, issues.houseTile)} aria-hidden="true">
        <WhombatLogo product="home" height={16} />
      </div>
      <div className={cx(styles.text, own.text)}>
        <h3 id={headId} className={styles.title}>
          <a href={homeBoxUrl(h.box, '')} onClick={opener(onOpen, h.box, '')} className={styles.titleLink}>
            {h.name}
          </a>
        </h3>
        <p className={own.state} role="status">
          {view ? (
            <>
              <span className={own.dot} data-tone={view.tone} aria-hidden="true" />
              {view.statePath !== null ? (
                <a
                  href={homeBoxUrl(h.box, view.statePath)}
                  onClick={opener(onOpen, h.box, view.statePath)}
                  className={own.stateLink}
                  aria-label={on(view.state)}
                >
                  {view.state}
                </a>
              ) : (
                <span>{view.state}</span>
              )}
              {readAt ? <span className={own.readAt}>{t('homeDoors.readAt', { time: readAt })}</span> : null}
            </>
          ) : (
            state
          )}
        </p>

        {view ? (
          <>
            <dl className={own.tiles} data-home-tiles="">
              {view.tiles.map((tile) => (
                <div key={tile.key} className={own.tileBox} data-home-tile={tile.key}>
                  <dt className={own.tileLabel}>{tile.label}</dt>
                  <dd className={own.tileValue}>
                    {tile.value}
                    {tile.sub ? <span className={own.tileSub}>{tile.sub}</span> : null}
                  </dd>
                </div>
              ))}
            </dl>
            {view.rooms.length > 0 ? (
              <ul className={own.rooms} aria-label={on(t('homeDoors.rooms'))}>
                {view.rooms.map((room) => (
                  <li key={room.id}>
                    <a
                      href={homeBoxUrl(h.box, homeRoomPath(room.id))}
                      onClick={opener(onOpen, h.box, homeRoomPath(room.id))}
                      className={own.room}
                      data-home-room={room.id}
                    >
                      <span className={own.roomName}>{room.name}</span>
                      {room.temperature ? <span className={own.roomTemp}>{room.temperature}</span> : null}
                    </a>
                  </li>
                ))}
                {view.moreRooms > 0 ? (
                  <li>
                    <a
                      href={homeBoxUrl(h.box, homeDoorPath('rooms'))}
                      onClick={opener(onOpen, h.box, homeDoorPath('rooms'))}
                      className={cx(own.room, own.roomMore)}
                      aria-label={on(t('homeDoors.door.rooms'))}
                    >
                      {tp('homeDoors.moreRooms', view.moreRooms)}
                    </a>
                  </li>
                ) : null}
              </ul>
            ) : null}
          </>
        ) : null}

        <nav className={own.doors} aria-label={on(t('homeDoors.title'))} data-home-doors="">
          {homeDoors(h.now.api).map((key) => {
            const label = t(`homeDoors.door.${key}`);
            return (
              <a
                key={key}
                href={homeBoxUrl(h.box, homeDoorPath(key))}
                onClick={opener(onOpen, h.box, homeDoorPath(key))}
                className={cx(styles.btn, own.door)}
                aria-label={on(label)}
                title={t('homeDoors.opens', { page: label })}
                data-home-door={key}
              >
                <Icon icon={DOOR_ICONS[key]} size={16} />
                {label}
              </a>
            );
          })}
        </nav>
      </div>
    </article>
  );
}
