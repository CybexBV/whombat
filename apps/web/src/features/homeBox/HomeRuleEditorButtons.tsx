/**
 * Buttons and switching a room off in the web's automation editor (Home API 2.54; docs/decisions/home.md HOM-325): the
 * start “Someone uses a button” with its picker by room and how it is used, “Push the button now”, which listens while
 * someone pushes one, the step “Switch a room off”, and the dialog that says what goes off with a room (the room's page
 * opens it too). A button or a room the Home box doesn't list any more shows as such and stays as it is. Words and
 * checks are `@whombat/client/home-box`'s.
 */

import { Link } from '@tanstack/react-router';
import {
  type HomeButtonRow,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomePressKey,
  type HomeRoomOffForm,
  type HomeRoomOffRowView,
  type HomeWhenForm,
  homeButtonKey,
  homeButtonLabel,
  homeButtonSwitches,
  homeButtonsSpoken,
  homeHeardRows,
  homePressChoices,
  homePressKey,
  homePressOfKey,
  homeRoomOffNow,
  homeRoomOffRows,
  homeRuleEditorWords,
  homeWhenFromHeard,
  homeWhenWithButton,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import { useHomeButtonClash, useHomeButtonFind, useHomeRoomOff } from '@whombat/client/home-box-app/react';
import { formatLocaleList } from '@whombat/core/i18n';
import { ListChecks, Radio } from 'lucide-react';
import { createContext, useContext, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { Toggle } from '../../components/Toggle';
import { useLocaleWords } from '../../i18n/localeWords';
import { useHomeBoxHere } from '../homeBoxApp/context';
import e from './HomeRuleEditor.module.css';
import b from './HomeRuleEditorButtons.module.css';
import { EditorSelect, type EW, NumberField, RuleAlerts } from './HomeRuleEditorInputs';
import styles from './HomeSection.module.css';
import { useHomeRulesHere } from './homeRulesContext';

type ButtonWhen = Extract<HomeWhenForm, { on: 'button' }>;

/** The automation being changed, or null for a new one: a button may start others besides it. */
export const RuleSelf = createContext<string | null>(null);

/* The start ------------------------------------------------------------------------------------------------------ */

/** “Someone uses a button”: which one, by room or by pushing it, and how it is used. */
export function ButtonFields({
  when,
  onChange,
  choices,
  w,
  locale,
}: {
  when: ButtonWhen;
  onChange: (when: HomeWhenForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const r = useHomeRulesHere();
  const rule = useContext(RuleSelf);
  const { form } = useContext(RuleAlerts);
  const [finding, setFinding] = useState(false);
  const buttons = choices.buttons ?? null;
  const row = when.button ? (buttons?.of(when.button) ?? null) : null;
  const clash = useHomeButtonClash(r?.app ?? null, { row, when, starts: form?.when ?? [], rule });
  const rows = buttons?.rooms.flatMap((x) => x.buttons) ?? [];
  const picked = when.button ? homeButtonKey(when.button) : '';
  const press = homePressChoices(row, when.press, w);
  const switches = homeButtonSwitches(row, choices);
  return (
    <>
      <button
        type="button"
        className={cx(styles.btn, styles.small)}
        onClick={() => setFinding(true)}
        data-home-rule-button-find=""
      >
        <Icon icon={Radio} size={16} />
        {w.find.open}
      </button>
      {rows.length || when.button ? (
        <EditorSelect
          wide
          aria-label={w.button.button}
          value={picked}
          aria-invalid={!when.button || (!!buttons && !row) || undefined}
          onChange={(ev) => {
            const next = rows.find((x) => homeButtonKey(x.button) === ev.target.value);
            if (next) onChange(homeWhenWithButton(when, next));
          }}
          data-home-rule-button=""
        >
          <option value="" disabled>
            {w.button.pick}
          </option>
          {when.button && !row ? (
            <option value={picked}>{homeButtonLabel(when.button, buttons, w)}</option>
          ) : null}
          {buttons?.rooms.map((x) => (
            <optgroup key={x.id ?? '-'} label={x.name ?? w.button.roomless}>
              {x.buttons.map((one: HomeButtonRow) => (
                <option key={homeButtonKey(one.button)} value={homeButtonKey(one.button)}>
                  {one.name}
                </option>
              ))}
            </optgroup>
          ))}
        </EditorSelect>
      ) : (
        <span className={e.hint} role="status">
          {buttons ? w.button.none : choices.buttons === null ? w.button.reading : w.button.unread}
        </span>
      )}
      {when.button ? (
        <div className={cx(e.nestedRow, e.line)}>
          {press.length > 1 || when.press?.is !== 'scene' ? (
            <EditorSelect
              aria-label={w.button.how}
              value={when.press ? homePressKey(when.press) : ''}
              aria-invalid={!when.press || undefined}
              onChange={(ev) =>
                onChange({ ...when, press: homePressOfKey(ev.target.value as HomePressKey, row, when.press) })
              }
              data-home-rule-press=""
            >
              {when.press ? null : (
                <option value="" disabled>
                  {w.button.pickHow}
                </option>
              )}
              {press.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </EditorSelect>
          ) : (
            <span className={e.word}>{w.button.sceneNumber}</span>
          )}
          {when.press?.is === 'scene' ? (
            <SceneNumber when={when} row={row} onChange={onChange} w={w} />
          ) : null}
        </div>
      ) : null}
      {switches.length ? (
        <span className={cx(e.hint, e.line)} data-home-rule-button-switches="">
          {fillWords(w.button.switches, { names: formatLocaleList(switches, locale) })}
        </span>
      ) : null}
      {clash ? (
        <span className={cx(e.hint, e.line)} role="status" data-home-rule-button-clash={clash}>
          {w.button[clash]}
        </span>
      ) : null}
      <ButtonFindDialog
        open={finding}
        onClose={() => setFinding(false)}
        onUse={(next) => {
          onChange(next);
          setFinding(false);
        }}
        before={when}
        w={w}
      />
    </>
  );
}

/** A scene key's number, from 1 to 64 as ETS shows it, with the name it has here. */
function SceneNumber({
  when,
  row,
  onChange,
  w,
}: {
  when: ButtonWhen;
  row: HomeButtonRow | null;
  onChange: (when: HomeWhenForm) => void;
  w: EW;
}) {
  const number = when.press?.is === 'scene' ? when.press.number : null;
  const name = row?.scenes?.find((s) => s.number === number)?.name ?? null;
  return (
    <>
      <NumberField
        label={w.button.sceneNumber}
        value={number}
        onChange={(n) => onChange({ ...when, press: { is: 'scene', number: n } })}
        min={1}
        max={64}
      />
      {name ? <span className={e.word}>{name}</span> : null}
    </>
  );
}

/* Push the button now -------------------------------------------------------------------------------------------- */

/** Listens for a minute while someone pushes a button: the first one heard shows at once, later ones above it. */
function ButtonFindDialog({
  open,
  onClose,
  onUse,
  before,
  w,
}: {
  open: boolean;
  onClose: () => void;
  onUse: (when: ButtonWhen) => void;
  before: ButtonWhen;
  w: EW;
}) {
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()}>
      {open ? <ButtonFind onClose={onClose} onUse={onUse} before={before} w={w} /> : null}
    </Modal>
  );
}

function ButtonFind({
  onClose,
  onUse,
  before,
  w,
}: {
  onClose: () => void;
  onUse: (when: ButtonWhen) => void;
  before: ButtonWhen;
  w: EW;
}) {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  const find = useHomeButtonFind(r?.app ?? null, here?.connection ?? null, true);
  const rows = homeHeardRows(find.heard, r?.rooms ?? [], w);
  const over = find.phase === 'ended' || find.phase === 'failed';
  return (
    <div className={b.dialog} data-home-button-find={find.phase}>
      <ModalTitle className={b.title}>{w.find.title}</ModalTitle>
      <p className={b.text}>{w.find.sub}</p>
      <div aria-live="polite" className={b.heard}>
        {find.phase === 'failed' ? <p className={b.text}>{w.find.failed}</p> : null}
        {find.phase === 'ended' ? <p className={b.text}>{rows.length ? w.find.done : w.find.none}</p> : null}
        {over ? null : (
          <p className={b.listening}>
            <Icon icon={Radio} size={16} />
            {w.find.listening}
          </p>
        )}
        {rows.map((row) => {
          const { start } = row;
          return (
            <div key={row.key} className={b.row} data-home-button-heard={start ? 'button' : 'unknown'}>
              <div className={styles.tx}>
                <b>{row.title}</b>
                {row.sub ? <small>{row.sub}</small> : null}
              </div>
              {start ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.small)}
                  aria-label={row.useLabel}
                  onClick={() => onUse(homeWhenFromHeard(start, before))}
                  data-home-button-use=""
                >
                  {w.find.use}
                </button>
              ) : (
                <Link
                  to={`${r?.base ?? ''}/connectors` as never}
                  state={row.add ? { addKnxButton: row.add } : {}}
                  className={cx(styles.btn, styles.small)}
                  onClick={onClose}
                >
                  {w.find.add}
                </Link>
              )}
            </div>
          );
        })}
      </div>
      <div className={b.actions}>
        {over ? (
          <button type="button" className={styles.btn} onClick={find.again} data-home-button-find-again="">
            {w.find.again}
          </button>
        ) : null}
        <button type="button" className={cx(styles.btn, styles.ghost)} onClick={onClose}>
          {w.find.close}
        </button>
      </div>
    </div>
  );
}

/* Switch a room off ---------------------------------------------------------------------------------------------- */

/** “Switch a room off”: which room, how much of it, what goes off now, and choosing that. */
export function RoomOffFields({
  step,
  onChange,
  choices,
  w,
  locale,
}: {
  step: HomeRoomOffForm;
  onChange: (step: HomeDoForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const r = useHomeRulesHere();
  const [choosing, setChoosing] = useState(false);
  const rooms = choices.allRooms ?? [];
  const room = rooms.find((x) => x.id === step.room) ?? null;
  const { off } = useHomeRoomOff(r?.app ?? null, room?.id ?? null, homeButtonsSpoken(r?.minor));
  const now = homeRoomOffNow(off, step.what);
  return (
    <>
      <EditorSelect
        wide
        aria-label={w.room.room}
        value={step.room ?? ''}
        aria-invalid={!room || undefined}
        onChange={(ev) => onChange({ ...step, room: ev.target.value })}
        data-home-rule-room=""
      >
        <option value="" disabled>
          {w.room.pick}
        </option>
        {step.room && !room ? <option value={step.room}>{w.room.gone}</option> : null}
        {rooms.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </EditorSelect>
      <EditorSelect
        aria-label={w.room.what}
        value={step.what}
        onChange={(ev) => onChange({ ...step, what: ev.target.value as HomeRoomOffForm['what'] })}
        data-home-rule-room-what=""
      >
        <option value="lights">{w.room.lights}</option>
        <option value="lights_and_devices">{w.room.devices}</option>
      </EditorSelect>
      {room ? (
        <>
          <span className={cx(e.hint, e.line)} role="status" data-home-rule-room-now="">
            {now
              ? now.names.length
                ? [
                    fillWords(w.room.now, { names: formatLocaleList(now.names, locale) }),
                    ...(now.more ? [fillWords(w.room.more, { count: String(now.more) })] : []),
                  ].join(' ')
                : w.room.empty
              : ''}
          </span>
          <span className={cx(e.hint, e.line)}>{w.room.never}</span>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            onClick={() => setChoosing(true)}
            data-home-rule-room-choose=""
          >
            <Icon icon={ListChecks} size={16} />
            {w.room.choose}
          </button>
          <RoomOffDialog
            open={choosing}
            onClose={() => setChoosing(false)}
            room={room.id}
            roomName={room.name}
          />
        </>
      ) : null}
    </>
  );
}

/** The room page's “What goes off with this room”: for owners and admins of a Home box at 2.54. */
export function RoomOffHere({ room, roomName }: { room: string; roomName: string }) {
  const r = useHomeRulesHere();
  const w = useLocaleWords(homeRuleEditorWords);
  const [open, setOpen] = useState(false);
  if (!r?.may || !homeButtonsSpoken(r.minor)) return null;
  return (
    <div className={b.quietRow}>
      <button
        type="button"
        className={cx(styles.btn, styles.ghost)}
        onClick={() => setOpen(true)}
        data-home-room-off-open={room}
      >
        <Icon icon={ListChecks} size={16} />
        {w.room.title}
      </button>
      <RoomOffDialog open={open} onClose={() => setOpen(false)} room={room} roomName={roomName} />
    </div>
  );
}

/** What goes off with a room: a switch for each light and switched device; one that can't go says why. */
export function RoomOffDialog({
  open,
  onClose,
  room,
  roomName,
}: {
  open: boolean;
  onClose: () => void;
  room: string;
  roomName: string;
}) {
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()}>
      {open ? <RoomOff room={room} roomName={roomName} onClose={onClose} /> : null}
    </Modal>
  );
}

function RoomOff({ room, roomName, onClose }: { room: string; roomName: string; onClose: () => void }) {
  const r = useHomeRulesHere();
  const w = useLocaleWords(homeRuleEditorWords);
  const s = useHomeRoomOff(r?.app ?? null, room);
  const rows = s.off ? homeRoomOffRows(s.off, w) : null;
  const list = (title: string, items: HomeRoomOffRowView[]) =>
    items.length ? (
      <section className={b.list} aria-label={title}>
        <h3 className={b.head}>{title}</h3>
        {items.map((row) => (
          // biome-ignore lint/a11y/noLabelWithoutControl: the switch is the label's own control.
          <label key={row.device} className={b.row} data-home-room-off={row.device}>
            <span className={styles.tx}>
              <b>{row.name}</b>
              {row.why ? <small>{row.why}</small> : null}
            </span>
            <Toggle
              checked={row.on}
              disabled={!row.may || s.setting !== null}
              aria-label={row.why ? `${row.name}, ${row.why}` : row.name}
              onCheckedChange={(on) => s.set(row.device, on)}
            />
          </label>
        ))}
      </section>
    ) : null;
  return (
    <div className={b.dialog} data-home-room-off-dialog={room}>
      <ModalTitle className={b.title}>{w.room.title}</ModalTitle>
      <p className={b.text}>{fillWords(w.room.sub, { room: roomName })}</p>
      {rows ? (
        <>
          {list(w.room.lightsHead, rows.lights)}
          {list(w.room.devicesHead, rows.devices)}
          {rows.lights.length || rows.devices.length ? null : <p className={b.text}>{w.room.none}</p>}
          {s.off?.more ? <p className={b.text}>{w.room.left(s.off.more)}</p> : null}
        </>
      ) : s.read.isError ? (
        <p className={b.text} role="alert">
          {w.room.failed}
        </p>
      ) : (
        <p className={b.text} aria-busy="true">
          …
        </p>
      )}
      {s.failed ? (
        <p className={e.problem} role="alert">
          {w.room.saveFailed}
        </p>
      ) : null}
      <div className={b.actions}>
        {s.read.isError ? (
          <button type="button" className={styles.btn} onClick={() => void s.read.refetch()}>
            {w.room.retry}
          </button>
        ) : null}
        <button type="button" className={styles.btn} onClick={onClose}>
          {w.room.close}
        </button>
      </div>
    </div>
  );
}
