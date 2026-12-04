/**
 * Room screens in House settings: the rows (each screen, what it shows, Change; Add a room screen while another fits)
 * and the page that adds one with the six letters the tablet shows, or changes its name, room, camera still, the doors
 * and whole-house scenes it shows and its calendar, and removes it. Owner only, as all of House settings; hidden when
 * the box has no room screens.
 */
import {
  formatRoomScreenLine,
  HOUSE_ROOM_SCREENS_MAX,
  houseRoomScreenPicksAvailable,
  houseRoomScreensWords,
  roomScreenErrorText,
  roomScreenLettersComplete,
  roomScreenLettersInput,
  roomScreenLettersProblem,
  roomScreenName,
  roomScreenRemoveBody,
} from '@whombat/client/house-room-screens';
import {
  useHouseRoomScreenActions,
  useHouseRoomScreenCalendars,
  useHouseRoomScreens,
} from '@whombat/client/house-room-screens/react';
import { useSessionProtocol } from '@whombat/client/react';
import {
  HOUSE_ROOM_SCREEN_DOORS_MAX,
  HOUSE_ROOM_SCREEN_SCENES_MAX,
  type HouseRoomScreen,
  type HouseRoomScreenCalendarAccount,
  type HouseRoomScreenDoorOption,
  type HouseRoomScreenSceneOption,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import styles from './House.module.css';
import { sameDraft, useUnsavedChanges } from './settingsGuard';
import { useDialogFocus } from './useDialogFocus';

/** Which room screen page is open: a new one, or the screen with this id. */
export type RoomScreenPage = { kind: 'add' } | { kind: 'change'; screenId: string };

export function HouseRoomScreensSection({
  burrow,
  locale,
  onOpen,
}: {
  burrow: string;
  locale: string;
  onOpen: (page: RoomScreenPage) => void;
}) {
  const w = houseRoomScreensWords(locale);
  const list = useHouseRoomScreens(burrow);
  if (!list.supported) return null;
  if (list.isError) {
    return (
      <>
        <h3>{w.title}</h3>
        <p className={styles.hint}>{w.loadFailed}</p>
      </>
    );
  }
  if (!list.data) return null;
  const { screens, canAdd } = list.data;
  return (
    <>
      <h3>{w.title}</h3>
      {screens.map((screen) => (
        <div key={screen.id} className={styles.ctl} data-room-screen={screen.id}>
          <div className={styles.ctlTx}>
            <b>{screen.name}</b>
            <small>{formatRoomScreenLine(screen, locale)}</small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              aria-label={`${w.change}: ${screen.name}`}
              onClick={() => onOpen({ kind: 'change', screenId: screen.id })}
            >
              {w.change}
            </button>
          </div>
        </div>
      ))}
      {canAdd ? (
        <div className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{w.addRow}</b>
            <small>{w.addRowLine}</small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              aria-label={w.addRow}
              onClick={() => onOpen({ kind: 'add' })}
            >
              {w.add}
            </button>
          </div>
        </div>
      ) : (
        <p className={styles.hint}>{w.full(HOUSE_ROOM_SCREENS_MAX, { count: HOUSE_ROOM_SCREENS_MAX })}</p>
      )}
    </>
  );
}

export function HouseRoomScreenPage({
  burrow,
  locale,
  page,
  rooms,
  onDone,
  onToast,
}: {
  burrow: string;
  locale: string;
  page: RoomScreenPage;
  rooms: readonly { id: string; name: string }[];
  /** Back to House settings, after a change or a Cancel. */
  onDone: () => void;
  onToast: (message: string) => void;
}) {
  const w = houseRoomScreensWords(locale).edit;
  const list = useHouseRoomScreens(burrow);
  const actions = useHouseRoomScreenActions(burrow);
  const screen = page.kind === 'change' ? list.data?.screens.find((s) => s.id === page.screenId) : undefined;
  // Doors, whole-house scenes and a calendar go on a screen once it is added, on a box that has them.
  const picks = houseRoomScreenPicksAvailable(useSessionProtocol()) && page.kind === 'change';
  const calendars = useHouseRoomScreenCalendars(burrow, { enabled: picks });
  // A screen removed elsewhere meanwhile: back to the list, which no longer has it.
  const gone = page.kind === 'change' && Boolean(list.data) && !screen;
  useEffect(() => {
    if (gone) onDone();
  }, [gone, onDone]);
  if (page.kind === 'change' && !screen) {
    const all = houseRoomScreensWords(locale);
    if (list.isError) {
      return (
        <div className={styles.ctl}>
          <div className={styles.ctlTx}>
            <small role="alert">{all.loadFailed}</small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              onClick={() => void list.refetch()}
            >
              {all.tryAgain}
            </button>
          </div>
        </div>
      );
    }
    return <p className={styles.hint}>{all.screen.loading}</p>;
  }
  return (
    <RoomScreenForm
      key={screen?.id ?? 'add'}
      locale={locale}
      screen={screen ?? null}
      rooms={rooms}
      cameras={list.data?.cameras ?? []}
      picks={
        picks
          ? {
              doors: list.data?.doors ?? [],
              scenes: list.data?.scenes ?? [],
              calendars: calendars.data?.accounts ?? null,
              calendarsFailed: calendars.isError,
            }
          : null
      }
      busy={actions.add.isPending || actions.update.isPending || actions.remove.isPending}
      onCancel={onDone}
      onAdd={async (input) => {
        const added = await actions.add.mutateAsync(input);
        onToast(interpolate(w.added, { name: added.name }));
        onDone();
      }}
      onSave={async (input) => {
        const saved = await actions.update.mutateAsync(input);
        onToast(interpolate(w.saved, { name: saved.name }));
        onDone();
      }}
      onRemove={async (target) => {
        await actions.remove.mutateAsync(target.id);
        onToast(interpolate(w.removed, { name: target.name }));
        onDone();
      }}
    />
  );
}

/** What the owner may put on a screen besides its room; null on a box without them, or while adding one. */
interface PickChoices {
  doors: readonly HouseRoomScreenDoorOption[];
  scenes: readonly HouseRoomScreenSceneOption[];
  /** The owner's calendars; null while they load. */
  calendars: readonly HouseRoomScreenCalendarAccount[] | null;
  calendarsFailed: boolean;
}

/** A calendar choice as the select keeps it: its account and calendar, or empty for none. */
function calendarKey(pick: { connectionId: string; calendarId: string } | null | undefined): string {
  return pick ? `${pick.connectionId}\n${pick.calendarId}` : '';
}

function RoomScreenForm({
  locale,
  screen,
  rooms,
  cameras,
  picks,
  busy,
  onCancel,
  onAdd,
  onSave,
  onRemove,
}: {
  locale: string;
  screen: HouseRoomScreen | null;
  rooms: readonly { id: string; name: string }[];
  cameras: readonly { deviceId: string; name: string; roomName: string | null }[];
  picks: PickChoices | null;
  busy: boolean;
  onCancel: () => void;
  onAdd: (input: {
    code: string;
    name: string;
    roomId: string;
    cameraDeviceId: string | null;
  }) => Promise<void>;
  onSave: (input: {
    screenId: string;
    name: string;
    roomId?: string;
    cameraDeviceId: string | null;
    doorDeviceIds?: string[];
    sceneIds?: string[];
    calendar?: { connectionId: string; calendarId: string } | null;
  }) => Promise<void>;
  onRemove: (screen: HouseRoomScreen) => Promise<void>;
}) {
  const all = houseRoomScreensWords(locale);
  const w = all.edit;
  const id = useId();
  const [letters, setLetters] = useState('');
  const [name, setName] = useState(screen?.name ?? '');
  const [roomId, setRoomId] = useState(screen?.roomId ?? '');
  const [cameraId, setCameraId] = useState(screen?.cameraDeviceId ?? '');
  const [doorIds, setDoorIds] = useState<readonly string[]>(screen?.doorDeviceIds ?? []);
  const [sceneIds, setSceneIds] = useState<readonly string[]>(screen?.sceneIds ?? []);
  const [calendar, setCalendar] = useState(calendarKey(screen?.calendar));
  const [lettersProblem, setLettersProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const savedDoors = screen?.doorDeviceIds ?? [];
  const savedScenes = screen?.sceneIds ?? [];
  const savedCalendar = calendarKey(screen?.calendar);
  useUnsavedChanges(
    !sameDraft(
      { letters, name, roomId, cameraId, doorIds: doorIds.join(), sceneIds: sceneIds.join(), calendar },
      {
        letters: '',
        name: screen?.name ?? '',
        roomId: screen?.roomId ?? '',
        cameraId: screen?.cameraDeviceId ?? '',
        doorIds: savedDoors.join(),
        sceneIds: savedScenes.join(),
        calendar: savedCalendar,
      },
    ),
  );
  const removeRef = useRef<HTMLDivElement>(null);
  useDialogFocus(confirmRemove, removeRef);

  // Escape closes the question first, before House settings goes back a page.
  useEffect(() => {
    if (!confirmRemove) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setConfirmRemove(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [confirmRemove]);

  const fail = (err: unknown) => {
    const text = roomScreenErrorText(err, locale);
    if (roomScreenLettersProblem(err)) setLettersProblem(text);
    else setProblem(text);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setProblem(null);
    setLettersProblem(null);
    const cleanName = roomScreenName(name);
    if (!screen && !roomScreenLettersComplete(letters)) {
      setLettersProblem(w.needLetters);
      return;
    }
    if (!cleanName) {
      setProblem(w.needName);
      return;
    }
    if (!roomId) {
      setProblem(w.needRoom);
      return;
    }
    try {
      if (screen) {
        // Only what changed: a pick the house dropped meanwhile never stops the name or room from saving.
        const [connectionId, calendarId] = calendar.split('\n');
        await onSave({
          screenId: screen.id,
          name: cleanName,
          ...(roomId !== screen.roomId ? { roomId } : {}),
          cameraDeviceId: cameraId || null,
          ...(picks && doorIds.join() !== savedDoors.join() ? { doorDeviceIds: [...doorIds] } : {}),
          ...(picks && sceneIds.join() !== savedScenes.join() ? { sceneIds: [...sceneIds] } : {}),
          ...(picks && calendar !== savedCalendar
            ? { calendar: connectionId && calendarId ? { connectionId, calendarId } : null }
            : {}),
        });
      } else {
        await onAdd({ code: letters, name: cleanName, roomId, cameraDeviceId: cameraId || null });
      }
    } catch (err) {
      fail(err);
    }
  };

  const roomName = rooms.find((r) => r.id === screen?.roomId)?.name ?? screen?.roomName ?? null;

  return (
    <>
      <form onSubmit={(e) => void submit(e)} noValidate data-room-screen-form={screen ? 'change' : 'add'}>
        <h3>{screen ? screen.name : w.addTitle}</h3>
        {screen ? (
          screen.device ? (
            <p className={styles.hint}>{interpolate(w.device, { device: screen.device })}</p>
          ) : null
        ) : (
          <p className={styles.hint}>{w.addSteps}</p>
        )}
        {problem ? (
          <p className={styles.errorNote} role="alert">
            {problem}
          </p>
        ) : null}
        <div className={styles.fieldCol}>
          {screen ? null : (
            <label className={styles.fieldLabel}>
              {w.letters}
              <input
                className={cx(styles.input, styles.lettersInput)}
                value={letters}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-invalid={lettersProblem ? true : undefined}
                {...(lettersProblem ? { 'aria-describedby': `${id}-letters` } : {})}
                onChange={(e) => {
                  setLetters(roomScreenLettersInput(e.target.value));
                  if (lettersProblem) setLettersProblem(null);
                }}
              />
              {lettersProblem ? (
                <small className={styles.fieldProblem} id={`${id}-letters`} role="alert">
                  {lettersProblem}
                </small>
              ) : null}
            </label>
          )}
          <label className={styles.fieldLabel}>
            {w.name}
            <input
              className={styles.input}
              value={name}
              maxLength={40}
              placeholder={w.namePlaceholder}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className={styles.fieldLabel}>
            {w.room}
            <select className={styles.input} value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              {roomId ? null : <option value="">{w.pickRoom}</option>}
              {rooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
            </select>
          </label>
          {cameras.length > 0 ? (
            <label className={styles.fieldLabel}>
              {w.camera}
              <select className={styles.input} value={cameraId} onChange={(e) => setCameraId(e.target.value)}>
                <option value="">{w.noCamera}</option>
                {cameras.map((camera) => (
                  <option key={camera.deviceId} value={camera.deviceId}>
                    {camera.roomName ? `${camera.name} · ${camera.roomName}` : camera.name}
                  </option>
                ))}
              </select>
              <small>{w.cameraHint}</small>
            </label>
          ) : null}
          {picks ? (
            <label className={styles.fieldLabel}>
              {w.calendar}
              <select
                className={styles.input}
                value={calendar}
                disabled={picks.calendars === null && !picks.calendarsFailed}
                onChange={(e) => setCalendar(e.target.value)}
              >
                <option value="">{w.noCalendar}</option>
                {/* The saved calendar stays a choice while the owner's calendars load or can't be read. */}
                {screen?.calendar &&
                !(picks.calendars ?? []).some((a) => a.connectionId === screen.calendar?.connectionId) ? (
                  <option value={savedCalendar}>{screen.calendar.name}</option>
                ) : null}
                {(picks.calendars ?? []).flatMap((account) =>
                  account.calendars.map((cal) => (
                    <option
                      key={`${account.connectionId}:${cal.id}`}
                      value={calendarKey({ connectionId: account.connectionId, calendarId: cal.id })}
                    >
                      {interpolate(w.calendarOption, { calendar: cal.name, account: account.email })}
                    </option>
                  )),
                )}
              </select>
              <small>
                {picks.calendarsFailed
                  ? w.calendarsFailed
                  : picks.calendars !== null && picks.calendars.length === 0
                    ? w.noCalendars
                    : w.calendarHint}
              </small>
            </label>
          ) : null}
        </div>
        {picks ? (
          <>
            <PickList
              title={w.doors}
              hint={w.doorsHint}
              empty={w.noDoorOptions}
              max={HOUSE_ROOM_SCREEN_DOORS_MAX}
              maxWords={w.pickMax}
              labelWords={w.pickLabel}
              options={picks.doors.map((d) => ({ id: d.deviceId, name: d.name, line: d.roomName }))}
              picked={doorIds}
              onChange={setDoorIds}
              testId="doors"
            />
            <PickList
              title={w.scenes}
              hint={w.scenesHint}
              empty={w.noSceneOptions}
              max={HOUSE_ROOM_SCREEN_SCENES_MAX}
              maxWords={w.pickMax}
              labelWords={w.pickLabel}
              options={picks.scenes.map((sc) => ({
                id: sc.sceneId,
                name: sc.name,
                line: sc.roomName ?? w.wholeHouse,
              }))}
              picked={sceneIds}
              onChange={setSceneIds}
              testId="scenes"
            />
          </>
        ) : null}
        <p className={styles.hint}>{picks ? w.whatItShowsPicks : w.whatItShows}</p>
        <div className={cx(styles.rowEnd, styles.fieldRow)}>
          <button type="button" className={styles.btn} onClick={onCancel}>
            {w.cancel}
          </button>
          <button type="submit" className={cx(styles.btn, styles.btnPrimary)} disabled={busy}>
            {screen ? (busy ? w.saving : w.save) : busy ? w.adding : w.addButton}
          </button>
        </div>
      </form>

      {screen ? (
        <>
          <h3>{w.thisScreen}</h3>
          <div className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{w.removeRow}</b>
              <small>{w.removeRowLine}</small>
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm, styles.btnDanger)}
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
              >
                {w.remove}
              </button>
            </div>
          </div>
        </>
      ) : null}

      {confirmRemove && screen ? (
        <>
          <div
            className={cx(styles.scrim, styles.scrimTop)}
            onClick={() => setConfirmRemove(false)}
            aria-hidden="true"
          />
          <div
            ref={removeRef}
            tabIndex={-1}
            className={styles.dialog}
            role="alertdialog"
            aria-modal="true"
            aria-label={interpolate(w.removeAsk, { name: screen.name })}
          >
            <h2>{interpolate(w.removeAsk, { name: screen.name })}</h2>
            <p>{roomScreenRemoveBody(screen.name, roomName, locale)}</p>
            <div className={cx(styles.rowEnd, styles.fieldRow)}>
              <button type="button" className={styles.btn} onClick={() => setConfirmRemove(false)}>
                {w.cancel}
              </button>
              <button
                type="button"
                className={cx(styles.btn, styles.btnDanger)}
                disabled={busy}
                onClick={async () => {
                  setConfirmRemove(false);
                  try {
                    await onRemove(screen);
                  } catch (err) {
                    fail(err);
                  }
                }}
              >
                {w.remove}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

/**
 * Doors or scenes for a screen, one switch each, in the order the owner turned them on. At most `max`: the rest wait
 * until one is turned off.
 */
function PickList({
  title,
  hint,
  empty,
  max,
  maxWords,
  labelWords,
  options,
  picked,
  onChange,
  testId,
}: {
  title: string;
  hint: string;
  empty: string;
  max: number;
  maxWords: string;
  labelWords: string;
  options: readonly { id: string; name: string; line: string | null }[];
  picked: readonly string[];
  onChange: (next: readonly string[]) => void;
  testId: string;
}) {
  const full = picked.length >= max;
  const headId = useId();
  return (
    <section aria-labelledby={headId} data-room-screen-picks={testId}>
      <h3 id={headId}>{title}</h3>
      <p className={styles.hint}>
        {options.length === 0 ? empty : full ? `${hint} ${interpolate(maxWords, { count: max })}` : hint}
      </p>
      {options.map((option) => {
        const on = picked.includes(option.id);
        return (
          <div key={option.id} className={styles.ctl}>
            <div className={styles.ctlTx}>
              <b>{option.name}</b>
              {option.line ? <small>{option.line}</small> : null}
            </div>
            <div className={styles.ctlEnd}>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={interpolate(labelWords, { name: option.name })}
                className={styles.sw}
                disabled={!on && full}
                onClick={() =>
                  onChange(on ? picked.filter((id) => id !== option.id) : [...picked, option.id])
                }
              />
            </div>
          </div>
        );
      })}
    </section>
  );
}
