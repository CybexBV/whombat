/**
 * A room's page as cards (docs/decisions/home.md): the room at dusk with its scenes and a picker for the other rooms,
 * then one card per kind of thing in it: the thermostat's dial, the blinds' window, the lights, the switches, the
 * readings, the climate and the power. Each card draws the rows the client gives it, in its order, with the same
 * controls, waiting marks, notes and refusals as everywhere else in Home; the device's details stay on its own page.
 * The order of the cards is this person's, kept on this device for every room.
 */

import {
  type HomeTemperatureDraft,
  type HomeViewOptions,
  homeBoxWords,
  homeRoomArrange,
  homeRoomOrder,
  type homeRoomPageView,
  homeRoomSorted,
  homeStep,
} from '@whombat/client/home-box';
import type { DashSpark } from '@whombat/client/home-box-app';
import { useHomeRoomSparks } from '@whombat/client/home-box-app/react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Blinds,
  ChevronDown,
  ChevronsUp,
  DoorClosed,
  Flame,
  Heater,
  Lightbulb,
  type LucideIcon,
  Plug,
  Square,
  Thermometer,
  ToggleRight,
} from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { AccessRows } from '../homeAccess/AccessRow';
import { useHomeApi } from '../homeBoxApp/context';
import { Spark } from '../homeDashboards/dashParts';
import { HealthMark } from './HomeHealth';
import { LightsOffButton, useHomeQuickHere } from './HomeQuick';
import {
  ControlColour,
  ControlLineText,
  ControlNoteText,
  ControlSlider,
  ControlStepper,
  ControlSwitch,
  Stepper,
  useHomeControls,
} from './homeControls';
import { HomeLink, useHomeGo } from './homeParts';
import r from './RoomCards.module.css';

type RoomView = ReturnType<typeof homeRoomPageView>;
export type RoomCard = RoomView['cards'][number];
type RoomRow = RoomCard['rows'][number];
type RoomKind = RoomCard['kind'];
export type RoomDialView = NonNullable<RoomRow['dial']>;
type RoomBlind = NonNullable<RoomRow['blind']>;
type RoomMove = NonNullable<RoomBlind['open']>;
type RoomStop = NonNullable<NonNullable<RoomRow['controls']>['stop']>;
type Words = ReturnType<typeof homeBoxWords>;

const KIND_ICONS: Record<RoomKind, LucideIcon> = {
  access: DoorClosed,
  thermostat: Thermometer,
  blinds: Blinds,
  lights: Lightbulb,
  switches: ToggleRight,
  readings: Activity,
  climate: Heater,
  power: Plug,
};

/* The dusk header ------------------------------------------------------------------------------------------------ */

export interface RoomPickFloor {
  id: string;
  name: string;
  rooms: readonly { id: string; name: string }[];
}

/**
 * The room at dusk: its floor, how many devices and whether Home is live, its name with a picker for the box's other
 * rooms, and `scenes` (the room's scenes, drawn on the dusk) under it. The picture follows the kind of room (`art`).
 */
export function RoomHeader({
  room,
  name,
  art,
  meta,
  floors,
  o,
  scenes,
}: {
  room: string;
  name: string | null;
  art: RoomView['art'] | null;
  /** The floor, the device count and the live mark. */
  meta: ReactNode;
  floors: readonly RoomPickFloor[];
  o: HomeViewOptions;
  scenes: ReactNode;
}) {
  const w = homeBoxWords(o.locale);
  const go = useHomeGo();
  const count = floors.reduce((n, f) => n + f.rooms.length, 0);
  const known = floors.some((f) => f.rooms.some((x) => x.id === room));
  return (
    <header className={r.dusk} data-art={art ?? undefined} data-room-header="">
      <div className={r.duskTop}>
        <div className={r.meta}>{meta}</div>
        <div className={r.pick}>
          <h1 className={r.title}>{name ?? ' '}</h1>
          {count > 1 && known ? (
            <>
              <Icon icon={ChevronDown} size={22} className={r.pickIcon} />
              <select
                className={r.pickSelect}
                aria-label={w.room.chooseRoom}
                value={room}
                onChange={(e) => {
                  if (e.target.value !== room) go({ kind: 'room', room: e.target.value });
                }}
                data-room-pick=""
              >
                {floors.map((f) =>
                  floors.length > 1 ? (
                    <optgroup key={f.id} label={f.name}>
                      {f.rooms.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </optgroup>
                  ) : (
                    f.rooms.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))
                  ),
                )}
              </select>
            </>
          ) : null}
        </div>
      </div>
      {scenes}
    </header>
  );
}

/* The cards ------------------------------------------------------------------------------------------------------ */

const ORDER_KEY = 'whombat:room-card-order';

function readOrder(): string | null {
  try {
    return localStorage.getItem(ORDER_KEY);
  } catch {
    return null;
  }
}

function keepOrder(order: readonly RoomKind[] | null) {
  try {
    if (order) localStorage.setItem(ORDER_KEY, JSON.stringify(order));
    else localStorage.removeItem(ORDER_KEY);
  } catch {
    // A browser that keeps nothing keeps the order for this visit only.
  }
}

type Arrange = 'up' | 'down' | 'pin';

/**
 * The room's cards in this person's order, empty ones left out; with more than one, a quiet “Arrange cards” at the end
 * turns on Move up, Move down and Pin first on each card. `room` and `roomName` name the room for its lights' All off.
 */
export function RoomCards({
  cards,
  room,
  roomName,
  o,
}: {
  cards: readonly RoomCard[];
  room: string;
  roomName: string;
  o: HomeViewOptions;
}) {
  const w = homeBoxWords(o.locale);
  const sparks = useHomeRoomSparks(useHomeApi(), cards, o);
  const [order, setOrder] = useState(() => homeRoomOrder(readOrder()));
  const [arranging, setArranging] = useState(false);
  const shown = homeRoomSorted(
    cards.filter((card) => card.rows.length > 0 || card.readings.length > 0),
    order,
  );
  const arrange = (kind: RoomKind, action: Arrange) => {
    const next = homeRoomArrange(order, kind, action, shown);
    setOrder(next);
    keepOrder(next);
    // The card moved under the button: keep the focus on it, or on its other arrow at the end of the row.
    requestAnimationFrame(() => {
      const card = document.querySelector(`[data-room-card="${kind}"]`);
      const tools = Array.from(card?.querySelectorAll<HTMLButtonElement>('[data-room-arrange]') ?? []);
      const same = tools.find((b) => b.dataset.roomArrange === action && !b.disabled);
      (same ?? tools.find((b) => !b.disabled))?.focus();
    });
  };
  if (!shown.length) return null;
  return (
    <div className={r.wrap}>
      <div className={r.cards} data-room-cards="">
        {shown.map((card, i) => (
          <RoomCardView
            key={card.kind}
            card={card}
            sparks={sparks}
            room={room}
            roomName={roomName}
            w={w}
            tools={
              arranging ? (
                <ArrangeTools
                  card={card}
                  first={i === 0}
                  last={i === shown.length - 1}
                  w={w}
                  onArrange={(action) => arrange(card.kind, action)}
                />
              ) : null
            }
          />
        ))}
      </div>
      {shown.length > 1 ? (
        <div className={r.arrangeBar}>
          {arranging ? (
            <>
              <button
                type="button"
                className={r.quiet}
                onClick={() => {
                  const next = homeRoomOrder(null);
                  setOrder(next);
                  keepOrder(null);
                }}
                data-room-arrange-reset=""
              >
                {w.room.reset}
              </button>
              <button
                type="button"
                className={cx(r.quiet, r.done)}
                onClick={() => setArranging(false)}
                data-room-arrange-done=""
              >
                {w.room.done}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={r.quiet}
              onClick={() => setArranging(true)}
              data-room-arrange-start=""
            >
              {w.room.arrange}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ArrangeTools({
  card,
  first,
  last,
  w,
  onArrange,
}: {
  card: RoomCard;
  first: boolean;
  last: boolean;
  w: Words;
  onArrange: (action: Arrange) => void;
}) {
  const tools: [Arrange, LucideIcon, string, boolean][] = [
    ['up', ArrowUp, w.room.up, first],
    ['down', ArrowDown, w.room.down, last],
    ['pin', ChevronsUp, w.room.pin, first],
  ];
  return (
    // biome-ignore lint/a11y/useSemanticElements: three buttons named as one group, not a form's fieldset
    <span className={r.arrange} role="group" aria-label={`${w.room.arrange} · ${card.title}`}>
      {tools.map(([action, icon, label, off]) => (
        <button
          key={action}
          type="button"
          className={r.arrangeButton}
          aria-label={`${label} · ${card.title}`}
          title={label}
          disabled={off}
          onClick={() => onArrange(action)}
          data-room-arrange={action}
        >
          <Icon icon={icon} size={18} />
        </button>
      ))}
    </span>
  );
}

function RoomCardView({
  card,
  room,
  roomName,
  w,
  tools,
  sparks,
}: {
  card: RoomCard;
  room: string;
  roomName: string;
  w: Words;
  tools: ReactNode;
  sparks: ReadonlyMap<string, DashSpark>;
}) {
  const id = useId();
  const lit = !!card.lights?.on;
  const one = card.rows.length === 1 ? card.rows[0] : null;
  const heating = card.kind === 'thermostat' ? (one?.dial?.heating ?? null) : null;
  return (
    <section className={cx(r.card, lit && r.lit)} aria-labelledby={id} data-room-card={card.kind}>
      <div className={r.heading}>
        <h2 id={id}>
          <Icon icon={KIND_ICONS[card.kind]} size={21} />
          {one?.dial && one.name === card.title ? (
            <RowName row={one} className={r.headingName} />
          ) : (
            card.title
          )}
          {card.kind === 'lights' && card.sub ? <span className={r.count}>{card.sub}</span> : null}
        </h2>
        {heating ? (
          <span className={cx(r.status, r.on)}>
            <Icon icon={Flame} size={16} />
            {heating}
          </span>
        ) : one?.blind ? (
          <RowName row={one} className={r.quietName} />
        ) : card.kind !== 'lights' && card.sub ? (
          <span className={r.status}>{card.sub}</span>
        ) : null}
        {card.kind === 'lights' && !tools ? (
          <AllOff card={card} room={room} roomName={roomName} w={w} />
        ) : null}
        {tools}
      </div>
      <CardBody card={card} w={w} sparks={sparks} />
    </section>
  );
}

function CardBody({ card, w, sparks }: { card: RoomCard; w: Words; sparks: ReadonlyMap<string, DashSpark> }) {
  switch (card.kind) {
    case 'access':
      return <AccessRows devices={card.rows.map((row) => row.id)} names={card.rows} />;
    case 'thermostat':
      return (
        <div className={r.list}>
          {card.rows.map((row) =>
            row.dial ? (
              <HeatRow
                key={row.id}
                row={row}
                dial={row.dial}
                w={w}
                heat={card.rows.length > 1}
                named={card.rows.length === 1 && row.name === card.title}
              />
            ) : (
              <RowLine key={row.id} row={row} w={w} />
            ),
          )}
        </div>
      );
    case 'blinds': {
      const solo = card.rows.length === 1 && card.rows[0]?.blind ? card.rows[0] : null;
      return solo?.blind ? (
        <BlindSolo row={solo} blind={solo.blind} w={w} />
      ) : (
        <div className={r.list}>
          {card.rows.map((row) =>
            row.blind ? (
              <BlindMini key={row.id} row={row} blind={row.blind} w={w} />
            ) : (
              <RowLine key={row.id} row={row} w={w} />
            ),
          )}
        </div>
      );
    }
    default:
      return (
        <div className={r.list}>
          {card.readings.map((reading) => (
            <div key={reading.label} className={r.reading} data-room-reading="">
              <span>{reading.label}</span>
              <strong>{reading.value}</strong>
            </div>
          ))}
          {card.rows.map((row) => (
            <RowLine
              key={row.id}
              row={row}
              w={w}
              spark={(row.meter && sparks.get(row.meter)) || null}
              reading={card.kind !== 'lights' && card.kind !== 'switches'}
            />
          ))}
        </div>
      );
  }
}

/** The lights' All off, asking once in the room's own words, the lights it switches off under the question. */
function AllOff({ card, room, roomName, w }: { card: RoomCard; room: string; roomName: string; w: Words }) {
  const quick = useHomeQuickHere();
  if (!quick || !card.lights || card.lights.allOff === 'hidden') return null;
  const on = card.lights.names;
  return (
    <LightsOffButton
      where={{ room }}
      label={`${w.room.allOff} · ${roomName}`}
      className={r.allOff}
      disabled={card.lights.allOff === 'disabled'}
      confirm={{
        title: w.room.confirmOff.replace('{room}', () => roomName),
        line: on.length ? on.join(' · ') : null,
        yes: w.room.switchOff,
        cancel: w.room.cancel,
      }}
    />
  );
}

/* Rows ----------------------------------------------------------------------------------------------------------- */

/** The device's name, which opens it, with its health mark. */
function RowName({ row, className }: { row: RoomRow; className?: string }) {
  return (
    <HomeLink target={{ kind: 'device', device: row.id }} className={cx(r.name, className)}>
      <b>{row.name}</b>
      <HealthMark mark={row.health} />
    </HomeLink>
  );
}

/** Under a row: waiting, on its way or refused; else that it differs from Home Assistant, else its small line. */
function RowUnder({ row, w }: { row: RoomRow; w: Words }) {
  const fallback = row.differs ? <span className={r.warn}>{w.compareStates.differs}</span> : row.sub;
  if (row.controls) return <ControlLineText line={row.controls.line} fallback={fallback} />;
  return fallback ? <small className={r.under}>{fallback}</small> : null;
}

/**
 * A row of a list card: the name and value on one line with its switch, Stop or colour beside them; a slider or minus
 * and plus under it, then its line and its note. `reading` draws the value as a figure.
 */
function RowLine({
  row,
  w,
  reading = false,
  spark,
}: {
  row: RoomRow;
  w: Words;
  reading?: boolean;
  spark?: DashSpark | null;
}) {
  const ctl = row.controls;
  return (
    <div className={r.row} data-home-row={row.id}>
      <div className={r.line}>
        <RowName row={row} />
        <span className={cx(r.value, reading && r.figure, row.off && r.off)} data-home-value={row.id}>
          {row.value}
        </span>
        {ctl?.colour || ctl?.warmth ? <ControlColour view={ctl.colour} warmth={ctl.warmth} /> : null}
        {ctl?.toggle ? <ControlSwitch view={ctl.toggle} /> : null}
        {ctl?.stop ? <StopButton view={ctl.stop} w={w} compact /> : null}
      </div>
      <RowUnder row={row} w={w} />
      {spark ? (
        <div className={r.history}>
          <Spark spark={spark} color="var(--chart1)" />
        </div>
      ) : null}
      {ctl?.slot ? (
        <div className={cx(r.slot, ctl.slot.kind === 'stepper' && r.slotStepper)}>
          {ctl.slot.kind === 'slider' ? (
            <ControlSlider view={ctl.slot} />
          ) : (
            <ControlStepper view={ctl.slot} />
          )}
        </div>
      ) : null}
      {ctl?.note ? <ControlNoteText note={ctl.note} /> : null}
    </div>
  );
}

/** A thermostat: its name (and that it heats, with `heat`), the dial with the room's temperature, and minus and plus for what it is set to. */
function HeatRow({
  row,
  dial,
  w,
  heat,
  named,
}: {
  row: RoomRow;
  dial: RoomDialView;
  w: Words;
  /** Say it heats beside its name: a card of several thermostats. */
  heat: boolean;
  named: boolean;
}) {
  const ctl = row.controls;
  const { act } = useHomeControls();
  const stepper = ctl?.slot?.kind === 'stepper' ? ctl.slot : null;
  return (
    <div className={cx(r.row, r.heat)} data-home-row={row.id}>
      {!named ? (
        <div className={r.line}>
          <RowName row={row} className={r.quietName} />
          {heat && dial.heating ? (
            <span className={cx(r.status, r.on)}>
              <Icon icon={Flame} size={16} />
              {dial.heating}
            </span>
          ) : null}
        </div>
      ) : null}
      <RoomDial
        dial={dial}
        nowLabel={w.room.now}
        mark={
          stepper?.want != null
            ? (stepper.want - stepper.range.min) / (stepper.range.max - stepper.range.min)
            : null
        }
      />
      {stepper ? (
        <div className={r.setter}>
          <span className={r.setLabel} aria-hidden="true">
            {w.room.target}
          </span>
          <ControlStepper view={stepper} />
        </div>
      ) : null}
      {dial.draft ? (
        <TemperatureChoice
          key={dial.draft.target.value}
          draft={dial.draft}
          w={w.room}
          disabled={!!ctl?.line?.busy}
          onSet={act.tap}
        />
      ) : null}
      <RowUnder row={row} w={w} />
      {ctl?.slot?.kind === 'slider' ? (
        <div className={r.slot}>
          <ControlSlider view={ctl.slot} />
        </div>
      ) : null}
      {ctl?.note ? <ControlNoteText note={ctl.note} /> : null}
    </div>
  );
}

export function TemperatureChoice({
  draft,
  w,
  disabled,
  onSet,
}: {
  draft: HomeTemperatureDraft;
  w: Words['room'];
  disabled: boolean;
  onSet: (target: HomeTemperatureDraft['target'], value: number) => void;
}) {
  const [value, setValue] = useState<number | null>(null);
  const off = draft.disabled || disabled;
  if (value === null)
    return (
      <button type="button" className={r.allOff} disabled={off} onClick={() => setValue(draft.initial)}>
        {w.chooseTemperature}
      </button>
    );
  return (
    <div className={r.choice}>
      <div className={r.setter}>
        <span className={r.setLabel} aria-hidden="true">
          {w.newTarget}
        </span>
        <Stepper
          view={{ ...draft, disabled: off, now: value, want: null }}
          onStep={(by) => setValue(homeStep(draft.range, value, by))}
        />
      </div>
      <div className={r.arrangeBar}>
        <button type="button" className={r.quiet} onClick={() => setValue(null)}>
          {w.cancel}
        </button>
        <button
          type="button"
          className={r.allOff}
          disabled={off}
          onClick={() => {
            onSet(draft.target, value);
            setValue(null);
          }}
        >
          {w.applyTarget}
        </button>
      </div>
    </div>
  );
}

/** One blind: the window drawn as closed as it reports, its slider, then Open, Stop and Close. */
function BlindSolo({ row, blind, w }: { row: RoomRow; blind: RoomBlind; w: Words }) {
  const ctl = row.controls;
  return (
    <div className={cx(r.row, r.solo)} data-home-row={row.id}>
      {blind.closed !== null ? <RoomWindow closed={blind.closed} /> : null}
      <div className={r.level}>
        {ctl?.slot?.kind === 'slider' ? <ControlSlider view={ctl.slot} /> : null}
        <span className={r.levelText} data-home-value={row.id}>
          {row.value}
        </span>
      </div>
      <RowUnder row={row} w={w} />
      {blind.open || blind.close || ctl?.stop ? (
        <div className={r.actions}>
          {blind.open ? <MoveButton move={blind.open} icon={ArrowUp} text={w.room.open} /> : null}
          {ctl?.stop ? <StopButton view={ctl.stop} w={w} /> : null}
          {blind.close ? <MoveButton move={blind.close} icon={ArrowDown} text={w.room.close} /> : null}
        </div>
      ) : null}
      {ctl?.note ? <ControlNoteText note={ctl.note} /> : null}
    </div>
  );
}

/** One of several blinds: its name and where it is, its slider, and Open, Stop and Close as icons. */
function BlindMini({ row, blind, w }: { row: RoomRow; blind: RoomBlind; w: Words }) {
  const ctl = row.controls;
  const slider = ctl?.slot?.kind === 'slider' ? ctl.slot : null;
  return (
    <div className={cx(r.row, r.mini)} data-home-row={row.id}>
      <div className={r.line}>
        <RowName row={row} />
        <span className={r.value} data-home-value={row.id}>
          {row.value}
        </span>
      </div>
      <RowUnder row={row} w={w} />
      <div className={r.miniBar}>
        {slider ? (
          <div className={r.miniSlider}>
            <ControlSlider view={slider} />
          </div>
        ) : null}
        <div className={r.miniActions}>
          {blind.open ? <MoveButton move={blind.open} icon={ArrowUp} text={w.room.open} compact /> : null}
          {ctl?.stop ? <StopButton view={ctl.stop} w={w} compact /> : null}
          {blind.close ? (
            <MoveButton move={blind.close} icon={ArrowDown} text={w.room.close} compact />
          ) : null}
        </div>
      </div>
      {ctl?.note ? <ControlNoteText note={ctl.note} /> : null}
    </div>
  );
}

/** Open or Close: sent once, as a tap. Named in full (`label`); `compact` shows the arrow only. */
function MoveButton({
  move,
  icon,
  text,
  compact = false,
}: {
  move: RoomMove;
  icon: LucideIcon;
  text: string;
  compact?: boolean;
}) {
  const { act } = useHomeControls();
  return (
    <button
      type="button"
      className={cx(r.act, compact && r.actIcon)}
      aria-label={move.label}
      title={compact ? text : undefined}
      disabled={move.disabled}
      onClick={() => {
        if (!move.disabled) act.tap(move.target, move.value);
      }}
      data-home-control="move"
      data-home-control-value={move.target.value}
    >
      <Icon icon={icon} size={17} />
      {compact ? null : text}
    </button>
  );
}

/** A blind's Stop, as `ControlStop` sends it: it stops where it is, whatever else waits. */
function StopButton({ view, w, compact = false }: { view: RoomStop; w: Words; compact?: boolean }) {
  const { act } = useHomeControls();
  const whyId = useId();
  return (
    <>
      <button
        type="button"
        className={cx(r.act, r.stop, compact && r.actIcon, view.moving && r.moving)}
        aria-label={view.label}
        title={compact ? w.room.stop : undefined}
        aria-disabled={view.disabled || undefined}
        aria-describedby={view.disabled ? whyId : undefined}
        data-home-control="stop"
        onClick={() => {
          if (!view.disabled) act.tap(view.target, view.word);
        }}
      >
        <Icon icon={Square} size={13} />
        {compact ? null : w.room.stop}
      </button>
      {view.disabledWhy ? (
        <span id={whyId} className={r.srOnly}>
          {view.disabledWhy}
        </span>
      ) : null}
    </>
  );
}

/* Drawings ------------------------------------------------------------------------------------------------------- */

const ARC = 232;
const TICKS = Array.from({ length: 51 }, (_, i) => (
  <path
    // biome-ignore lint/suspicious/noArrayIndexKey: the dial's ticks are fixed
    key={i}
    d={`M0 -88v${i % 5 === 0 ? 8 : 4}`}
    transform={`rotate(${(-116 + (ARC * i) / 50).toFixed(2)})`}
  />
));

/**
 * A thermostat's dial: a 232° arc warm up to the room's temperature (`dial.current`, a share of its range), a knob at
 * what it is set to (`dial.target`), the range's ends under it, and the temperature in the middle under `nowLabel`.
 * Drawn only; the words it holds are in the page as text.
 */
export function RoomDial({
  dial,
  nowLabel,
  mark,
  className,
}: {
  dial: RoomDialView;
  nowLabel: string;
  mark?: number | null;
  className?: string;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const target = mark ?? dial.target;
  const share = (v: number) => Math.min(1, Math.max(0, v));
  const arc = Math.max(1, Math.min(ARC, ARC * share(dial.current)));
  return (
    <div className={cx(r.dial, className)} data-room-dial="">
      <svg viewBox="-125 -96 250 156" aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-warm`} x1="94%" y1="90%" x2="22%" y2="100%">
            <stop className={r.warmDeep} />
            <stop offset="70%" className={r.warmMid} />
            <stop offset="100%" className={r.warmLight} />
          </linearGradient>
        </defs>
        <g className={r.ticks}>{TICKS}</g>
        <g transform="rotate(154)" strokeWidth="8" fill="none" strokeLinecap="round">
          <circle r="71" pathLength={360} className={r.track} strokeDasharray={`${ARC} 360`} />
          <circle r="71" pathLength={360} stroke={`url(#${id}-warm)`} strokeDasharray={`${arc} 360`} />
        </g>
        {target !== null ? (
          <g
            className={mark != null ? r.pending : undefined}
            transform={`rotate(${(-116 + ARC * share(target)).toFixed(2)})`}
          >
            <circle r="8" cy="-71" className={r.markRing} />
            <circle r="3.5" cy="-71" className={r.markDot} />
          </g>
        ) : null}
        <g className={r.scale} textAnchor="middle">
          <text x="-61" y="54">
            {dial.min}
          </text>
          <text x="64" y="54">
            {dial.max}
          </text>
        </g>
      </svg>
      <div className={r.now}>
        <span>{nowLabel}</span>
        <strong>
          {dial.temperature}
          <small>°C</small>
        </strong>
      </div>
    </div>
  );
}

/**
 * A window at sunset with its blind drawn down as far as it reports (`closed`, 0 open to 100 closed). Drawn only; the
 * position is in the page as words.
 */
export function RoomWindow({ closed, className }: { closed: number; className?: string }) {
  const share = Math.min(100, Math.max(0, closed));
  return (
    <div className={cx(r.window, className)} aria-hidden="true" data-room-window={Math.round(share)}>
      <span className={r.slats} style={{ height: `${share}%` }} />
    </div>
  );
}
