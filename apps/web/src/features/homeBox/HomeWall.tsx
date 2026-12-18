/**
 * The wall screen (docs/decisions/home.md): a shared Home box's Home full screen for a tablet on the wall, at
 * `/homebox/<key>/wall` in the Home box's own frame without its menu. Calm and dark: the time, the home mode when the
 * Home box speaks it, the person's favourites, the scenes and “All lights off”, in big targets. It keeps the screen awake
 * where the browser allows, and has no settings or people pages; it opens with the person's normal way in on that
 * tablet. Below Home API 2.8 it goes to Home. From 2.13 it shows only its own shared view (`HouseholdWall.tsx`).
 */
import { Link, Navigate } from '@tanstack/react-router';
import { homeBoxWords, type PairedBox } from '@whombat/client/home-box';
import { useHomeBoxStatus, useHomeOverview } from '@whombat/client/home-box/react';
import { favouriteTile, homeBoxName, homeQuickWords, householdSpoken } from '@whombat/client/home-box-app';
import {
  useHomeFavouriteAct,
  useHomeFavourites,
  useHomeModeRead,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import { X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useLocaleWords } from '../../i18n/localeWords';
import { useWebI18n } from '../../i18n/provider';
import { useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import { useWakeLock } from '../screens/wakeLock';
import { FavouriteTile, LightsOffButton, useHomeQuickHere } from './HomeQuick';
import q from './HomeQuick.module.css';
import styles from './HomeWall.module.css';
import { HouseholdWall } from './HouseholdWall';
import { HomeControlsProvider, useHomeControls } from './homeControls';

/** The time now, moved on each minute. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function HomeWallScreen() {
  const here = useHomeBoxHere();
  // From Home API 2.13 the wall shows only its own shared view of the lights and blinds.
  if (here && householdSpoken(here.version?.major === 2 ? here.version.minor : null))
    return <HouseholdWall here={here} />;
  return <FavouritesWall />;
}

/** The wall below Home API 2.13: the favourites, the scenes and “All lights off”. */
function FavouritesWall() {
  const here = useHomeBoxHere();
  const quick = useHomeQuickHere();
  const homeBox = useHomeApi();
  const status = useHomeBoxStatus(homeBox);
  const overview = useHomeOverview(homeBox);
  useWakeLock(quick !== null);
  // Until a session has said which Home API it speaks, wait; below 2.8 there is no wall screen.
  if (!here || here.version === null) return null;
  if (!quick) return <Navigate to={here.base as never} replace />;
  const box = status.data?.paired ? (status.data as PairedBox) : null;
  const me = here.state.phase === 'open' ? (here.state.you?.name ?? null) : null;
  const pause = box?.mode === 'switching' ? overview.data?.pause : null;
  const page = <Wall name={homeBoxName(here.entry)} />;
  return (
    <div className={styles.wall} data-theme="dark" data-home-wall="">
      {box ? (
        <HomeControlsProvider box={box} pause={pause} me={me}>
          {page}
        </HomeControlsProvider>
      ) : (
        page
      )}
    </div>
  );
}

function Wall({ name }: { name: string }) {
  const quick = useHomeQuickHere();
  const w = useLocaleWords(homeQuickWords);
  const hw = useLocaleWords(homeBoxWords);
  const { tag } = useWebI18n();
  const now = useNow();
  const app = quick?.app ?? null;
  const homeBox = useHomeApi();
  const overview = useHomeOverview(homeBox);
  const mode = useHomeModeRead(app);
  const favourites = useHomeFavourites(app);
  const scenes = useHomeScenes(app, undefined);
  // A wall is shared by whoever passes: its taps never ask about a scene's player steps and never say yes for anyone,
  // so the press gets no options. A step that asks first then stays undone, and its tile says so.
  const { press, act } = useHomeFavouriteAct(app);
  const { ctx } = useHomeControls();
  const roomNames = useMemo(
    () => new Map((overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => [r.id, r.name] as const))),
    [overview.data],
  );
  const tiles = useMemo(
    () => (favourites.data?.items ?? []).map((r) => favouriteTile(r, tag)),
    [favourites.data, tag],
  );
  const sceneTiles = useMemo(
    () =>
      (scenes.data ?? []).map((s) =>
        favouriteTile(
          {
            kind: 'scene',
            scene: s.scene,
            name: s.name,
            room: s.room,
            roomName: s.room ? (roomNames.get(s.room) ?? null) : null,
          },
          tag,
        ),
      ),
    [scenes.data, roomNames, tag],
  );
  if (!quick) return null;
  const off = ctx.paused || !ctx.reachable;
  const time = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' }).format(now);
  const day = new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  const state = mode.data as { mode: keyof typeof w.wall.modes; guests: boolean } | undefined;

  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <div className={styles.when}>
          <time className={styles.time} dateTime={now.toISOString()}>
            {time}
          </time>
          <span className={styles.day}>{day}</span>
        </div>
        <div className={styles.where}>
          <b className={styles.name}>{name}</b>
          {state ? (
            <span className={styles.mode} data-home-wall-mode={state.mode}>
              {w.wall.modes[state.mode] ?? state.mode}
              {state.guests ? <span className={styles.guests}> · {w.wall.guests}</span> : null}
            </span>
          ) : null}
        </div>
        <Link
          to={quick.base as never}
          className={styles.leave}
          aria-label={w.wall.leave}
          title={w.wall.leave}
        >
          <Icon icon={X} size={22} />
        </Link>
      </header>

      <div className={styles.actions}>
        <LightsOffButton where={{ home: true }} ask wall />
      </div>

      {ctx.paused ? <p className={styles.note}>{w.favourites.paused}</p> : null}

      <section aria-label={w.wall.favourites}>
        <h2 className={styles.heading}>{w.wall.favourites}</h2>
        {favourites.data && tiles.length === 0 ? (
          <p className={styles.note}>{w.wall.noFavourites}</p>
        ) : (
          <div className={cx(q.grid, styles.grid)}>
            {tiles.map((tile) => (
              <FavouriteTile
                key={tile.key}
                tile={tile}
                press={press}
                off={off}
                base={quick.base}
                wall
                onAct={(t) => void act(t)}
              />
            ))}
          </div>
        )}
      </section>

      {sceneTiles.length ? (
        <section aria-label={w.wall.scenes}>
          <h2 className={styles.heading}>{w.wall.scenes}</h2>
          <div className={cx(q.grid, styles.grid)}>
            {sceneTiles.map((tile) => (
              <FavouriteTile
                key={tile.key}
                tile={tile}
                press={press}
                off={off}
                base={quick.base}
                wall
                onAct={(t) => void act(t)}
              />
            ))}
          </div>
        </section>
      ) : null}
      {overview.isError ? <p className={styles.note}>{hw.page.loadError}</p> : null}
    </div>
  );
}
