/**
 * The House page's later parts on the web: the alarm card, scene tiles and rows, what needs a look, People, your own
 * sharing, and camera stills in a room. Each piece is self-contained so the page and its sheets only place it.
 */

import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import {
  formatHouseTime,
  type HouseAlertLine,
  houseAlarmTileDoor,
  houseAlarmWords,
  houseAlertLines,
  houseMySharingStatus,
  housePeopleAvailable,
  housePeopleInOrder,
  housePeopleWords,
  housePersonLine,
  housePersonName,
  houseRoomScenesInOrder,
  houseSceneLine,
  houseSceneName,
  houseScenesWords,
  houseTileRefKey,
} from '@whombat/client/house';
import {
  type HouseSceneRunner,
  useHouseAlarmCardView,
  useHouseScenesList,
} from '@whombat/client/house/react';
import {
  houseCameraDataUrl,
  useHouseCameraImage,
  useHousePresence,
  useSessionProtocol,
} from '@whombat/client/react';
import type {
  HouseDoorActionKind,
  HouseDoorSummary,
  HouseOverview,
  HousePersonPresence,
  HouseRoomSceneSummary,
  HouseTile,
  HouseTileRef,
  ProjectedHouseDevice,
} from '@whombat/core';
import type { LucideIcon } from 'lucide-react';
import { Camera, Moon, Power, ShieldCheck, Sparkles, Sun } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { CloseGlyph, DoorGlyph, GearGlyph } from './HouseIcons';
import later from './HouseLater.module.css';
import { useDialogFocus } from './useDialogFocus';

const SCENE_ICONS: Record<string, LucideIcon> = { sun: Sun, moon: Moon, power: Power };

/** A scene's icon: the sun and moon of the reference, a power button for All off, else a sparkle. */
export function SceneGlyph({ icon, size = 18 }: { icon?: string | null; size?: number }) {
  const Icon = (icon ? SCENE_ICONS[icon] : undefined) ?? Sparkles;
  return <Icon size={size} strokeWidth={1.8} aria-hidden="true" />;
}

/** A scene on a For you row: its icon, name, what it sets, and Run in the corner. */
export function HouseSceneTile({
  tile,
  locale,
  editing,
  stale,
  busy,
  onRun,
  onRemove,
}: {
  tile: Extract<HouseTile, { kind: 'scene' }>;
  locale: string;
  editing: boolean;
  stale: boolean;
  busy: boolean;
  onRun: () => void;
  onRemove: () => void;
}) {
  const { t } = useWebI18n();
  const w = houseScenesWords(locale);
  const name = houseSceneName(tile, locale);
  return (
    <div className={cx(styles.tile, (tile.stale || stale) && styles.stale)}>
      {editing ? (
        <button
          type="button"
          className={styles.tileRm}
          aria-label={t('house.forYouRemoveTile', { name })}
          onClick={onRemove}
        >
          <CloseGlyph size={16} strokeWidth={1.8} />
        </button>
      ) : null}
      <div className={styles.tileTop}>
        <span className={styles.tileIc}>
          <SceneGlyph icon={tile.icon} />
        </span>
        <span className={styles.tileNm}>{name}</span>
      </div>
      <span className={styles.tileLn}>{houseSceneLine(tile, locale)}</span>
      {!editing ? (
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm, styles.tileRun)}
          disabled={busy || stale || tile.stale || !tile.canAct}
          aria-label={w.runNamed.replace('{name}', name)}
          onClick={onRun}
        >
          {w.run}
        </button>
      ) : null}
    </div>
  );
}

/** The house's alerts as the reference shows the warm freezer: what, since when, and Show. */
export function HouseAlertList({
  overview,
  locale,
  timeZone,
  onShow,
}: {
  overview: Pick<HouseOverview, 'alerts'>;
  locale: string;
  timeZone?: string | undefined;
  onShow: (line: HouseAlertLine) => void;
}) {
  const lines = houseAlertLines(overview.alerts, locale, timeZone ? { timeZone } : undefined);
  if (lines.length === 0) return null;
  const w = housePeopleWords(locale).alerts;
  return (
    <div className={later.alerts}>
      {lines.map((line) => (
        <div
          key={line.id}
          className={cx(styles.alert, line.urgent ? later.alertBad : later.alertWarn)}
          role={line.urgent ? 'alert' : 'status'}
        >
          <div className={styles.alertBody}>
            <b>{line.title}</b>
            <p>{line.detail}</p>
          </div>
          {line.roomId ? (
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm, styles.alertEnd)}
              aria-label={`${w.show}: ${line.title}`}
              onClick={() => onShow(line)}
            >
              {w.show}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** People: who is home, the viewer first, and a way to their own sharing. */
export function HousePeopleSection({
  people,
  meId,
  locale,
  onOpenMine,
}: {
  people: readonly HousePersonPresence[] | undefined;
  meId: string | null | undefined;
  locale: string;
  onOpenMine: () => void;
}) {
  if (!people || people.length === 0) return null;
  const w = housePeopleWords(locale);
  const ordered = housePeopleInOrder(people, meId);
  return (
    <section aria-labelledby="house-people-heading">
      <div className={styles.sh}>
        <h2 id="house-people-heading">{w.people}</h2>
        <button type="button" className={styles.shLink} onClick={onOpenMine}>
          {w.yourSharing}
        </button>
      </div>
      <div className={later.people}>
        {ordered.map((person) => {
          const name = housePersonName(person);
          const off = person.status !== 'home' && person.status !== 'away';
          return (
            <div key={person.principalId} className={cx(later.person, off && later.personOff)}>
              <HumanAvatar initials={initialsFor(name)} tone={toneFor(person.principalId)} size={34} />
              <span>
                <b>{name}</b>
                <small>{housePersonLine(person, locale)}</small>
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** The alarm on the House page: its state with a live countdown, what set it off, and the buttons it offers now. */
export function HouseAlarmCard({
  burrow,
  door,
  locale,
  busy,
  canChangeSettings,
  onCommand,
  onSettings,
}: {
  burrow: string;
  door: HouseDoorSummary;
  locale: string;
  busy: boolean;
  canChangeSettings: boolean;
  onCommand: (command: HouseDoorActionKind, asksFirst: boolean) => void;
  onSettings: () => void;
}) {
  const waiting = door.alarmState === 'arming' || door.alarmState === 'pending';
  const view = useHouseAlarmCardView(door, locale, burrow);
  const w = houseAlarmWords(locale);
  return (
    <div
      className={cx(
        styles.door,
        later.alarm,
        view.tone === 'warn' && later.alarmWarn,
        view.tone === 'bad' && later.alarmBad,
        (door.stale || !door.available) && styles.stale,
      )}
      role={view.tone === 'bad' ? 'alert' : undefined}
      aria-live={waiting ? 'off' : 'polite'}
    >
      <span className={styles.doorIc}>
        <ShieldCheck size={18} strokeWidth={1.8} aria-hidden="true" />
      </span>
      <div className={styles.doorTx}>
        <b>{door.name}</b>
        <small className={cx(view.tone !== 'calm' && later.alarmNote)}>{view.line}</small>
        {view.notes.map((note) => (
          <small key={note} className={later.alarmNote}>
            {note}
          </small>
        ))}
      </div>
      <div className={cx(styles.doorActions, later.doorActionsWrap)}>
        {view.actions.map((action) => (
          <button
            key={action.kind}
            type="button"
            className={cx(
              styles.btn,
              styles.btnSm,
              action.kind === 'disarm' && view.tone !== 'calm' && styles.btnPrimary,
            )}
            disabled={view.disabled || busy}
            onClick={() => onCommand(action.kind, action.asksFirst)}
          >
            {action.label}
          </button>
        ))}
        {canChangeSettings ? (
          <button
            type="button"
            className={cx(styles.btn, styles.btnSq)}
            aria-label={w.card.settings}
            title={w.card.settings}
            onClick={onSettings}
          >
            <GearGlyph size={16} strokeWidth={1.8} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * An alarm pinned to For you: the card's state line and its first button, by the card's rules. So it never offers to
 * arm an alarm that is armed, counting down or going off, and Disarm asks first.
 */
export function HouseAlarmTile({
  burrow,
  tile,
  doors,
  locale,
  editing,
  busy,
  onCommand,
  onRemove,
}: {
  burrow: string;
  tile: Extract<HouseTile, { kind: 'door' }>;
  doors: readonly HouseDoorSummary[];
  locale: string;
  editing: boolean;
  busy: boolean;
  onCommand: (command: HouseDoorActionKind, asksFirst: boolean) => void;
  onRemove: () => void;
}) {
  const { t } = useWebI18n();
  const door = houseAlarmTileDoor(tile, doors);
  const view = useHouseAlarmCardView(door, locale, burrow);
  const action = view.actions[0];
  return (
    <div className={cx(styles.tile, (door.stale || !door.available) && styles.stale)}>
      {editing ? (
        <button
          type="button"
          className={styles.tileRm}
          aria-label={t('house.forYouRemoveTile', { name: tile.name })}
          onClick={onRemove}
        >
          <CloseGlyph size={16} strokeWidth={1.8} />
        </button>
      ) : null}
      <div className={styles.tileTop}>
        <span className={styles.tileIc}>
          <DoorGlyph doorKind={tile.doorKind} size={18} />
        </span>
        <span className={styles.tileNm}>{tile.name}</span>
      </div>
      <span className={cx(styles.tileLn, view.tone !== 'calm' && later.alarmNote)}>{view.line}</span>
      {!editing && action ? (
        <button
          type="button"
          className={cx(
            styles.btn,
            styles.btnSm,
            styles.tileRun,
            action.kind === 'disarm' && view.tone !== 'calm' && styles.btnPrimary,
          )}
          disabled={view.disabled || busy}
          onClick={() => onCommand(action.kind, action.asksFirst)}
        >
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

/** The viewer’s own sharing: how it stands now, and where it is turned on (the phone app). */
export function HouseMySharingSheet({ burrow, onClose }: { burrow: string; onClose: () => void }) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = housePeopleWords(locale);
  const presence = useHousePresence({ params: { burrow } });
  const sheetRef = useRef<HTMLDivElement>(null);
  useDialogFocus(true, sheetRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const me = presence.data?.me ?? null;
  const sharing = me ? houseMySharingStatus(me, locale) : null;

  return (
    <>
      <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
      <div
        ref={sheetRef}
        tabIndex={-1}
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label={w.me.title}
      >
        <div className={styles.shd}>
          <div>
            <h2>{w.me.title}</h2>
            <small>{w.me.subtitle}</small>
          </div>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSq, styles.shdEnd)}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <CloseGlyph size={18} strokeWidth={1.8} />
          </button>
        </div>
        <div className={styles.sbd}>
          {!me ? (
            <p className={styles.hint}>{presence.error ? w.errors.failed : t('common.loading')}</p>
          ) : (
            <>
              {/* The phone app reports Home or Away; a computer can't, so it says where to turn it on. */}
              <div className={styles.ctl}>
                <div className={styles.ctlTx}>
                  <b>{sharing?.status}</b>
                  {sharing?.why ? <small>{sharing.why}</small> : null}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** A room's scenes in its sheet: its own first, its All off last, each with Run. */
export function HouseRoomScenes({
  scenes,
  locale,
  disabled,
  runner,
}: {
  scenes: readonly HouseRoomSceneSummary[] | undefined;
  locale: string;
  disabled: boolean;
  runner: HouseSceneRunner;
}) {
  if (!runner.available || !scenes || scenes.length === 0) return null;
  const w = houseScenesWords(locale);
  return (
    <>
      <h3>{w.title}</h3>
      {houseRoomScenesInOrder(scenes).map((scene) => {
        const name = houseSceneName(scene, locale);
        return (
          <div key={scene.id} className={styles.ctl}>
            <div className={cx(styles.ctlTx, later.sceneTx)}>
              <b>{name}</b>
              <small>{houseSceneLine(scene, locale, { inRoom: true })}</small>
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={disabled || scene.stale || !scene.canAct || runner.busy(scene.id)}
                aria-label={w.runNamed.replace('{name}', name)}
                onClick={() => void runner.run(scene.id, name)}
              >
                {w.run}
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}

/** One camera's still: fetched when the room opens, with when it was taken and a way to get a new one. */
function CameraStill({
  burrow,
  capabilityId,
  name,
  locale,
}: {
  burrow: string;
  capabilityId: string;
  name: string;
  locale: string;
}) {
  const w = housePeopleWords(locale).still;
  const image = useHouseCameraImage({ params: { burrow, capabilityId }, query: { size: 640 } });
  return (
    <div className={later.stillBox}>
      {image.data ? (
        <img
          className={later.still}
          src={houseCameraDataUrl(image.data)}
          alt={w.alt.replace('{name}', name)}
        />
      ) : (
        <div className={cx(later.still, later.stillMeta)} role="status">
          <span className={styles.hint}>{image.error ? w.failed : w.loading}</span>
        </div>
      )}
      <div className={later.stillMeta}>
        <Camera size={14} strokeWidth={1.8} aria-hidden="true" />
        <span>
          {image.data?.takenAt
            ? w.takenAt.replace('{when}', formatHouseTime(image.data.takenAt, { locale }))
            : name}
        </span>
        <button
          type="button"
          className={cx(styles.btn, styles.btnSm)}
          disabled={image.isFetching}
          onClick={() => void image.refetch()}
        >
          {w.refresh}
        </button>
      </div>
    </div>
  );
}

/** The stills of a room's cameras, when the box knows camera stills and the room has any. */
export function HouseRoomStills({
  burrow,
  devices,
  locale,
}: {
  burrow: string;
  devices: readonly ProjectedHouseDevice[];
  locale: string;
}) {
  const protocol = useSessionProtocol();
  if (!housePeopleAvailable(protocol)) return null;
  const cameras = devices.flatMap((device) =>
    device.capabilities.filter((c) => c.kind === 'camera' && c.available).map((cap) => ({ device, cap })),
  );
  if (cameras.length === 0) return null;
  return (
    <>
      <h3>{housePeopleWords(locale).still.title}</h3>
      {cameras.map(({ device, cap }) => (
        <CameraStill key={cap.id} burrow={burrow} capabilityId={cap.id} name={device.name} locale={locale} />
      ))}
    </>
  );
}

/** Scenes the owner can pin to a For you row, in the Add to For you sheet. */
export function HousePickScenes({
  burrow,
  overview,
  query,
  atLimit,
  onPin,
}: {
  burrow: string;
  overview: Pick<HouseOverview, 'forYou'>;
  query: string;
  atLimit: boolean;
  onPin: (ref: HouseTileRef) => void;
}) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const list = useHouseScenesList(burrow);
  const pinned = new Set(
    overview.forYou.map((tile) =>
      tile.kind === 'scene' ? houseTileRefKey({ kind: 'scene', sceneId: tile.sceneId }) : '',
    ),
  );
  const q = query.trim().toLowerCase();
  const kind = houseScenesWords(locale).kind;
  const options = list.scenes.filter((scene) => {
    if (pinned.has(houseTileRefKey({ kind: 'scene', sceneId: scene.id }))) return false;
    return !q || houseSceneName(scene, locale).toLowerCase().includes(q);
  });
  if (options.length === 0) return null;
  return (
    <>
      {options.map((scene) => (
        <div key={scene.id} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{houseSceneName(scene, locale)}</b>
            <small>{[kind, scene.roomName].filter(Boolean).join(' · ')}</small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              disabled={atLimit}
              onClick={() => onPin({ kind: 'scene', sceneId: scene.id })}
            >
              {t('house.pickPin')}
            </button>
          </div>
        </div>
      ))}
    </>
  );
}
