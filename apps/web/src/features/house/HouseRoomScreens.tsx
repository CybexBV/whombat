/**
 * Room screens in House settings: the rows (each screen, what it shows, Change; Add a room screen while another fits)
 * and the page that adds one with the six letters the tablet shows, or changes its name, room and camera still and
 * removes it. Owner only, as all of House settings; hidden when the box has no room screens.
 */
import {
  formatRoomScreenLine,
  HOUSE_ROOM_SCREENS_MAX,
  houseRoomScreensWords,
  roomScreenErrorText,
  roomScreenLettersComplete,
  roomScreenLettersInput,
  roomScreenLettersProblem,
  roomScreenName,
  roomScreenRemoveBody,
} from '@whombat/client/house-room-screens';
import { useHouseRoomScreenActions, useHouseRoomScreens } from '@whombat/client/house-room-screens/react';
import type { HouseRoomScreen } from '@whombat/core';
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

function RoomScreenForm({
  locale,
  screen,
  rooms,
  cameras,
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
  const [lettersProblem, setLettersProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  useUnsavedChanges(
    !sameDraft(
      { letters, name, roomId, cameraId },
      {
        letters: '',
        name: screen?.name ?? '',
        roomId: screen?.roomId ?? '',
        cameraId: screen?.cameraDeviceId ?? '',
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
        await onSave({
          screenId: screen.id,
          name: cleanName,
          ...(roomId !== screen.roomId ? { roomId } : {}),
          cameraDeviceId: cameraId || null,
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
        </div>
        <p className={styles.hint}>{w.whatItShows}</p>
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
