/**
 * Quick everyday access on a shared Home box at Home API 2.8 (docs/decisions/home.md): the person's favourites at the
 * top of Home as tiles that act in one tap and show what the device reports, an edit mode to add, remove and move
 * them, and “All lights off” for the home (asked once first), a floor or a room, saying how it went. The wall screen
 * uses the same tiles and button, larger.
 */

import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { DeviceRow, HomeSceneRow } from '@whombat/client/home-box';
import { homeBoxQueryKey } from '@whombat/client/home-box/react';
import {
  everydayReach,
  everydayStamp,
  type FavouriteChoice,
  type FavouriteIcon,
  type FavouriteTileView,
  favouriteChoices,
  favouriteRefsOf,
  favouriteTile,
  fillQuick,
  type HomeAppApi,
  homeQuickAccessSpoken,
  homeQuickWords,
  type LightsWhere,
  lightsOffErrorText,
  lightsOffText,
  movedFavourite,
  withFavourite,
  withoutFavourite,
} from '@whombat/client/home-box-app';
import {
  type HomeFavouritePress,
  lightsWhereKey,
  useHomeFavouriteAct,
  useHomeFavourites,
  useHomeFavouritesSave,
  useHomeLightsOff,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import {
  ArrowLeft,
  ArrowRight,
  Blinds,
  Check,
  Gauge,
  Lightbulb,
  LightbulbOff,
  type LucideIcon,
  Plug,
  Plus,
  Search,
  Sparkle,
  Star,
  Thermometer,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useLocaleWords } from '../../i18n/localeWords';
import { useWebI18n } from '../../i18n/provider';
import { useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import c from './HomeControls.module.css';
import q from './HomeQuick.module.css';
import {
  SceneAskDialog,
  SceneMediaMark,
  ScenePartlyNote,
  scenePartlyShort,
  useHomeScenePressOptions,
  useSceneMediaNames,
  useSceneMediaRows,
} from './HomeSceneMedia';
import styles from './HomeSection.module.css';
import { useHomeControls } from './homeControls';

const ICONS: Record<FavouriteIcon, LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  power: Plug,
  scene: Sparkle,
  sensor: Gauge,
};

/** The open Home box's calls when it speaks 2.8, else null: nothing here shows below it. */
export function useHomeQuickHere(): { app: HomeAppApi; base: string } | null {
  const here = useHomeBoxHere();
  if (!here || !homeQuickAccessSpoken(here.version)) return null;
  return { app: here.app, base: here.base };
}

/* A tile ------------------------------------------------------------------------------------------------------- */

export function FavouriteTile({
  tile,
  press,
  off,
  base,
  wall = false,
  onAct,
  edit,
  scene,
}: {
  tile: FavouriteTileView;
  press: HomeFavouritePress | null;
  /** Control is paused or the Home box is away: taps that set something wait. */
  off: boolean;
  base: string;
  /** On the wall screen: larger, and a tile that would open a page only shows its value. */
  wall?: boolean;
  onAct: (tile: FavouriteTileView) => void;
  /** While editing: what moving and removing it does. */
  edit?:
    | { earlier: (() => void) | null; later: (() => void) | null; remove: (() => void) | null }
    | undefined;
  /** From 2.40, a scene's row: its mark says it plays on players and screens, and whether it asks first. */
  scene?: Pick<HomeSceneRow, 'media'> | null | undefined;
}) {
  const w = useLocaleWords(homeQuickWords).favourites;
  const { tag } = useWebI18n();
  const markId = useId();
  const marked = !edit && !!scene?.media;
  const mine = press?.key === tile.key ? press : null;
  const busy = mine?.state === 'sending';
  const state =
    mine?.state === 'sending'
      ? w.sending
      : mine?.state === 'applied'
        ? w.applied
        : mine?.state === 'partly'
          ? scenePartlyShort(mine, { locale: tag })
          : mine?.state === 'paused'
            ? w.paused
            : mine?.state === 'failed'
              ? w.failed
              : tile.state;
  const warn = mine?.state === 'paused' || mine?.state === 'failed' || mine?.state === 'partly';
  const inner = (
    <>
      <span className={cx(styles.ic, tile.on && styles.lit, q.tileIcon)} aria-hidden="true">
        <Icon icon={ICONS[tile.icon]} size={wall ? 26 : 18} />
      </span>
      <span className={q.tileText}>
        <b className={q.tileTitle}>{tile.title}</b>
        <small className={q.tilePlace}>{tile.place}</small>
      </span>
      <span className={cx(q.tileState, tile.on && q.tileStateOn, warn && q.tileStateWarn)}>
        {busy ? <i className={c.spin} aria-hidden="true" /> : null}
        {mine?.state === 'applied' ? <Icon icon={Check} size={14} /> : null}
        {warn ? <Icon icon={TriangleAlert} size={14} /> : null}
        {marked && !warn ? <SceneMediaMark id={markId} row={scene} o={{ locale: tag }} /> : null}
        {state}
      </span>
    </>
  );
  const className = cx(q.tile, wall && q.wallTile, tile.on && q.tileOn, edit && q.tileEditing);
  if (edit)
    return (
      <div className={className} data-home-favourite={tile.key}>
        {inner}
        <span className={q.editActs}>
          <button
            type="button"
            className={q.editBtn}
            aria-label={fillQuick(w.earlier, { name: tile.title })}
            disabled={!edit.earlier}
            onClick={edit.earlier ?? undefined}
          >
            <Icon icon={ArrowLeft} size={16} />
          </button>
          <button
            type="button"
            className={q.editBtn}
            aria-label={fillQuick(w.later, { name: tile.title })}
            disabled={!edit.later}
            onClick={edit.later ?? undefined}
          >
            <Icon icon={ArrowRight} size={16} />
          </button>
          <button
            type="button"
            className={cx(q.editBtn, q.editRemove)}
            aria-label={fillQuick(w.remove, { name: tile.title })}
            disabled={!edit.remove}
            onClick={edit.remove ?? undefined}
          >
            <Icon icon={X} size={16} />
          </button>
        </span>
      </div>
    );
  if (tile.action.kind === 'open') {
    if (wall)
      return (
        <div className={className} data-home-favourite={tile.key}>
          {inner}
        </div>
      );
    return (
      <Link
        to={`${base}/devices/${encodeURIComponent(tile.action.device)}` as never}
        className={className}
        aria-label={`${tile.label}, ${tile.state}`}
        data-home-favourite={tile.key}
      >
        {inner}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-label={`${tile.label}, ${tile.state}`}
      aria-describedby={marked && !warn ? markId : undefined}
      aria-busy={busy || undefined}
      disabled={off}
      onClick={() => {
        if (!busy) onAct(tile);
      }}
      data-home-favourite={tile.key}
    >
      {inner}
    </button>
  );
}

/* Favourites ----------------------------------------------------------------------------------------------------- */

/**
 * The person's favourites at the top of Home; nothing below Home API 2.8. From 2.40 a scene's tile whose player steps
 * ask the person asks first, and one whose steps didn't all go says which under the tiles.
 */
export function FavouritesCard({ roomNames }: { roomNames: ReadonlyMap<string, string> }) {
  const here = useHomeQuickHere();
  const w = useLocaleWords(homeQuickWords).favourites;
  const { tag } = useWebI18n();
  const app = here?.app ?? null;
  const favourites = useHomeFavourites(app, !!here);
  const phase = useHomeBoxHere()?.state.phase ?? 'closed';
  const save = useHomeFavouritesSave(app);
  const { press, act, ask, answer } = useHomeFavouriteAct(app, useHomeScenePressOptions());
  const names = useSceneMediaNames(ask !== null);
  const { ctx } = useHomeControls();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const rows = favourites.data?.items;
  const tiles = useMemo(() => (rows ?? []).map((r) => favouriteTile(r, tag)), [rows, tag]);
  const sceneRow = useSceneMediaRows(
    app,
    tiles.some((t) => t.action.kind === 'scene'),
  );
  if (!here) return null;
  const refs = favouriteRefsOf(rows ?? []);
  const off = ctx.paused || !ctx.reachable;
  const empty = rows !== undefined && rows.length === 0;
  const full = refs.length >= 24;
  // While the app can't reach the home, the tiles are the copy it read last: say from when.
  const stamp = everydayStamp(
    everydayReach(phase, rows !== undefined),
    favourites.dataUpdatedAt > 1 ? favourites.dataUpdatedAt : null,
    { locale: tag },
  );

  return (
    <section className={styles.card} data-home-favourites={empty ? 'empty' : editing ? 'editing' : 'shown'}>
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Star} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{w.title}</h3>
          {stamp ? <small data-home-everyday-stamp="">{stamp.text}</small> : null}
        </div>
        <div className={q.headEnd}>
          <LightsOffButton where={{ home: true }} ask />
          {rows && rows.length > 0 ? (
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              aria-pressed={editing}
              onClick={() => setEditing((e) => !e)}
            >
              {editing ? w.done : w.edit}
            </button>
          ) : null}
        </div>
      </div>
      <div className={styles.pad}>
        {favourites.isError ? (
          <div className={styles.notice}>
            <span role="alert">{w.loadError}</span>
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              onClick={() => void favourites.refetch()}
            >
              {w.retry}
            </button>
          </div>
        ) : empty ? (
          <div className={q.empty}>
            <b>{w.emptyTitle}</b>
            <p>{w.emptyLine}</p>
            <button type="button" className={cx(styles.btn, q.addFirst)} onClick={() => setAdding(true)}>
              <Icon icon={Plus} size={16} />
              {w.addFirst}
            </button>
          </div>
        ) : rows ? (
          <div className={q.grid}>
            {tiles.map((tile, i) => (
              <FavouriteTile
                key={tile.key}
                tile={tile}
                press={press}
                off={off}
                base={here.base}
                onAct={(t) => void act({ ...t, name: t.title })}
                scene={tile.action.kind === 'scene' ? sceneRow(tile.action.scene) : null}
                edit={
                  editing
                    ? {
                        earlier:
                          !save.isPending && i > 0
                            ? () => save.mutate(movedFavourite(refs, tile.key, -1))
                            : null,
                        later:
                          !save.isPending && i < tiles.length - 1
                            ? () => save.mutate(movedFavourite(refs, tile.key, 1))
                            : null,
                        remove: !save.isPending ? () => save.mutate(withoutFavourite(refs, tile.key)) : null,
                      }
                    : undefined
                }
              />
            ))}
            {editing && !full ? (
              <button type="button" className={cx(q.tile, q.addTile)} onClick={() => setAdding(true)}>
                <Icon icon={Plus} size={20} />
                <span>{w.add}</span>
              </button>
            ) : null}
          </div>
        ) : null}
        <ScenePartlyNote
          name={tiles.find((t) => t.key === press?.key)?.title ?? ''}
          partly={press?.state === 'partly' ? press : null}
          o={{ locale: tag }}
        />
        <div aria-live="polite">
          {save.isError ? <p className={q.line}>{w.saveError}</p> : null}
          {editing && full ? <p className={q.line}>{w.full}</p> : null}
        </div>
      </div>
      <SceneAskDialog ask={ask} answer={answer} names={names} o={{ locale: tag }} />
      <AddFavourite
        open={adding}
        onClose={() => setAdding(false)}
        app={app}
        roomNames={roomNames}
        chosen={refs}
        onAdd={(choice) => {
          if (!save.isPending) save.mutate(withFavourite(refs, choice.ref));
        }}
      />
    </section>
  );
}

/** Every device the Home box reads (the automations' read, shared). */
function useHomeDevicesAll(enabled: boolean) {
  const homeBox = useHomeApi();
  return useQuery({
    queryKey: homeBoxQueryKey('devices', { all: true }),
    queryFn: async () => {
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let page = 0; page < 8; page++) {
        const out = await homeBox.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...out.rows);
        if (!out.next) break;
        after = out.next;
      }
      return { rows };
    },
    enabled,
  });
}

/** Adding a favourite: the scenes and the devices, found by name or room. */
function AddFavourite({
  open,
  onClose,
  app,
  roomNames,
  chosen,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  app: HomeAppApi | null;
  roomNames: ReadonlyMap<string, string>;
  chosen: ReturnType<typeof favouriteRefsOf>;
  onAdd: (choice: FavouriteChoice) => void;
}) {
  const w = useLocaleWords(homeQuickWords).favourites;
  const { tag } = useWebI18n();
  const [find, setFind] = useState('');
  const devices = useHomeDevicesAll(open);
  const scenes = useHomeScenes(app, undefined, open);
  const choices = useMemo(
    () => favouriteChoices(devices.data?.rows ?? [], scenes.data ?? [], roomNames, chosen, find, tag),
    [devices.data, scenes.data, roomNames, chosen, find, tag],
  );
  const full = chosen.length >= 24;
  const loading = !devices.data;
  const nothing = !loading && choices.scenes.length === 0 && choices.devices.length === 0;
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} width="md" padded={false} className={q.pick}>
      <div className={q.pickHead}>
        <ModalTitle className={q.pickTitle}>{w.pick.title}</ModalTitle>
        <button
          type="button"
          className={cx(styles.btn, styles.iconBtn)}
          aria-label={w.pick.close}
          onClick={onClose}
        >
          <Icon icon={X} size={18} />
        </button>
      </div>
      <label className={cx(styles.searchbox, q.pickFind)}>
        <Icon icon={Search} size={16} />
        <input
          type="search"
          value={find}
          placeholder={w.pick.find}
          aria-label={w.pick.find}
          onChange={(e) => setFind(e.target.value)}
        />
      </label>
      <div className={q.pickList}>
        {loading ? <p className={q.line}>{w.pick.loading}</p> : null}
        {nothing ? <p className={q.line}>{fillQuick(w.pick.none, { find })}</p> : null}
        {full ? <p className={q.line}>{w.full}</p> : null}
        {choices.scenes.length ? (
          <ChoiceGroup title={w.pick.scenes} list={choices.scenes} full={full} onAdd={onAdd} />
        ) : null}
        {choices.devices.length ? (
          <ChoiceGroup title={w.pick.devices} list={choices.devices} full={full} onAdd={onAdd} />
        ) : null}
      </div>
    </Modal>
  );
}

function ChoiceGroup({
  title,
  list,
  full,
  onAdd,
}: {
  title: string;
  list: readonly FavouriteChoice[];
  full: boolean;
  onAdd: (choice: FavouriteChoice) => void;
}) {
  const w = useLocaleWords(homeQuickWords).favourites;
  return (
    <section className={q.pickGroup}>
      <h4>{title}</h4>
      {list.map((choice) => (
        <div key={choice.key} className={q.pickRow} data-home-favourite-choice={choice.key}>
          <span className={styles.ic} aria-hidden="true">
            <Icon icon={ICONS[choice.icon]} size={18} />
          </span>
          <span className={q.tileText}>
            <b className={q.tileTitle}>{choice.title}</b>
            <small className={q.tilePlace}>{choice.sub}</small>
          </span>
          {choice.added ? (
            <span className={q.added}>
              <Icon icon={Check} size={15} />
              {w.pick.added}
            </span>
          ) : (
            <button
              type="button"
              className={cx(styles.btn, styles.small)}
              disabled={full}
              aria-label={`${w.add}: ${choice.title}, ${choice.sub}`}
              onClick={() => onAdd(choice)}
            >
              {w.add}
            </button>
          )}
        </div>
      ))}
    </section>
  );
}

/* All lights off ------------------------------------------------------------------------------------------------- */

/** How long a line that says all went well stays. */
const DONE_MS = 6000;

/**
 * “All lights off” for the home (asked once first), a floor or a room; the line after it says what went off and what
 * didn't answer, or why nothing did. Nothing below Home API 2.8.
 */
export function LightsOffButton({
  where,
  ask = false,
  label,
  wall = false,
  confirm,
  disabled = false,
  className,
}: {
  where: LightsWhere;
  /** Ask once before it acts: the whole home. */
  ask?: boolean;
  /** Ask once in these words instead (a room's card: “Switch off all the lights in Kitchen?”). */
  disabled?: boolean;
  confirm?: { title: string; line: string | null; yes: string; cancel: string };
  /** The button's own look, where a card draws it its way (a room's Lights card). */
  className?: string;
  /** What the button says to a screen reader, when it differs from what it shows (a floor's, a room's). */
  label?: string;
  wall?: boolean;
}) {
  const here = useHomeQuickHere();
  const words = useLocaleWords(homeQuickWords).lightsOff;
  const { tag } = useWebI18n();
  const { last, run, clear } = useHomeLightsOff(here?.app ?? null);
  const [asking, setAsking] = useState(false);
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const key = lightsWhereKey(where);
  const mine = last?.key === key ? last : null;
  const fine = mine?.state === 'done' && mine.output.failed.length === 0;
  useEffect(() => {
    if (!fine) return;
    const timer = setTimeout(() => clearRef.current(), DONE_MS);
    return () => clearTimeout(timer);
  }, [fine]);
  if (!here) return null;
  const busy = mine?.state === 'sending';
  const line =
    mine?.state === 'sending'
      ? words.sending
      : mine?.state === 'done'
        ? lightsOffText(mine.output, tag)
        : mine?.state === 'failed'
          ? lightsOffErrorText(mine.error, tag)
          : null;
  const warn = mine?.state === 'failed' || (mine?.state === 'done' && mine.output.failed.length > 0);
  const failedNames = mine?.state === 'done' ? mine.output.failed.map((f) => f.name).join(', ') : '';
  const go = () => {
    if (!busy && !disabled) void run(where);
  };
  return (
    <span className={cx(q.off, wall && q.wallOff)} data-home-lights-off={key}>
      <button
        type="button"
        className={className ?? cx(styles.btn, !wall && styles.small, wall && q.wallButton)}
        aria-label={label}
        aria-busy={busy || undefined}
        disabled={disabled || busy}
        onClick={() => (ask || confirm ? setAsking(true) : go())}
      >
        {busy ? (
          <i className={c.spin} aria-hidden="true" />
        ) : (
          <Icon icon={LightbulbOff} size={wall ? 22 : 16} />
        )}
        {'home' in where ? words.home : words.short}
      </button>
      <span className={cx(q.offLine, warn && q.offWarn)} role="status" title={failedNames || undefined}>
        {line}
      </span>
      {ask || confirm ? (
        <Modal open={asking} onOpenChange={(o) => !o && setAsking(false)}>
          <ModalTitle className={c.askTitle}>{confirm ? confirm.title : words.askTitle}</ModalTitle>
          {confirm ? (
            confirm.line ? (
              <p className={c.askText}>{confirm.line}</p>
            ) : null
          ) : (
            <p className={c.askText}>{words.askLine}</p>
          )}
          <div className={c.askActs}>
            <button type="button" className={styles.btn} onClick={() => setAsking(false)}>
              {confirm ? confirm.cancel : words.cancel}
            </button>
            <button
              type="button"
              className={cx(styles.btn, q.askYes)}
              disabled={disabled || busy}
              onClick={() => {
                setAsking(false);
                go();
              }}
            >
              {confirm ? confirm.yes : words.askYes}
            </button>
          </div>
        </Modal>
      ) : null}
    </span>
  );
}

/** A floor's or a room's “All off”, named in full for a screen reader. */
export function PlaceLightsOff({
  where,
  name,
}: {
  where: { floor: string } | { room: string };
  name: string;
}) {
  const words = useLocaleWords(homeQuickWords).lightsOff;
  const label =
    'floor' in where ? fillQuick(words.floor, { floor: name }) : fillQuick(words.room, { room: name });
  return <LightsOffButton where={where} label={label} />;
}
