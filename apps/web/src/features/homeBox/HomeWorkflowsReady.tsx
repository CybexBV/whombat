/**
 * What the climate page (Home API 2.57) and the water page (2.58) start with on the web: the rooms with how warm they
 * are, which way each floor runs and where a changeover is, stopping all watering, each program's next start and each
 * place in the garden; and, in the details, who moves each valve and how the rehearsal compares with what happened.
 * While Home rehearses every line says what it would do. Everything words and decides comes from
 * `@whombat/client/home-box-app` (`workflowsReady.ts`).
 */
import { Link } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_CLIMATE_STEP_C,
  type HomeClimateCircuitView,
  type HomeClimateCompareView,
  type HomeClimateOwnerView,
  type HomeClimateRoomView,
  type HomeWaterPlanView,
  type HomeWaterZoneView,
  type HomeWorkflowControlView,
  type HomeWorkflowReadyWords,
  type HomeWorkflowsWords,
  homeAppErrorText,
  homeClimateTarget,
  homeClimateTargetInput,
  homeClimateTargetLengths,
  homeWorkflowRequest,
} from '@whombat/client/home-box-app';
import type { useHomeWorkflowsPart } from '@whombat/client/home-box-app/react';
import {
  Check,
  Circle,
  CircleAlert,
  CircleDot,
  Clock3,
  Droplets,
  Minus,
  OctagonX,
  Plus,
  RefreshCw,
  Thermometer,
  Waves,
  WifiOff,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import f from './HomeWorkflows.module.css';
import s from './Household.module.css';
import { Button, Card, Mark, More, Notice, Row, Sheet, Tag } from './householdParts';

type PartRead = ReturnType<typeof useHomeWorkflowsPart>;
type ControlInput = NonNullable<ReturnType<typeof homeClimateTargetInput>>;

export const readyTone = (tone: 'calm' | 'good' | 'warn' | 'alert'): 'amber' | 'sage' | undefined =>
  tone === 'good' ? 'sage' : tone === 'warn' || tone === 'alert' ? 'amber' : undefined;

/** How a part's read stands when there is nothing of it to draw; null once there is. */
export function ReadState({
  w,
  read,
  empty,
  none,
  o,
}: {
  w: HomeWorkflowsWords;
  read: Pick<PartRead, 'loading' | 'error' | 'unreadable' | 'readAgain' | 'pages'>;
  empty: string;
  none: boolean;
  o: HomeViewOptions;
}) {
  if (read.unreadable || read.error)
    return (
      <Notice
        icon={read.unreadable ? CircleAlert : WifiOff}
        role="alert"
        data={read.unreadable ? 'unreadable' : 'error'}
        action={
          <Button icon={RefreshCw} onClick={read.readAgain}>
            {w.readAgain}
          </Button>
        }
      >
        {read.unreadable ? w.unreadable : homeAppErrorText(read.error, o)}
      </Notice>
    );
  if (read.loading)
    return (
      <p className={s.quiet} role="status">
        {w.loading}
      </p>
    );
  return read.pages && none ? <p className={s.quiet}>{empty}</p> : null;
}

/* Rooms ----------------------------------------------------------------------------------------------------------- */

/** One room a row: how warm it is, large, what it goes to and what happens about it; a tap makes it warmer or cooler. */
export function ClimateRooms({
  w,
  r,
  read,
  rooms,
  simulated,
  on,
  base,
  sending,
  onSend,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  rooms: readonly HomeClimateRoomView[];
  simulated: boolean;
  /** The rehearsal (or the real thing) is switched on. */
  on: boolean;
  base: string;
  sending: boolean;
  onSend: (label: string, input: ControlInput) => Promise<boolean>;
  o: HomeViewOptions;
}) {
  const [open, setOpen] = useState<HomeClimateRoomView | null>(null);
  return (
    <Card title={w.parts.comfort} className={f.cardGap} data="climate-rooms">
      {simulated ? <p className={f.note}>{on ? r.rooms.lead : r.rooms.off}</p> : null}
      <ReadState w={w} read={read} empty={w.partEmpty.comfort} none={!rooms.length} o={o} />
      <ul className={f.rooms}>
        {rooms.map((room) => {
          const words = (
            <>
              <span className={f.roomWords}>
                <strong className={s.strong}>{room.name}</strong>
                <span className={cx(s.small, room.tone === 'warn' && f.warn)}>{room.state}</span>
                <span className={s.small}>{[room.target, room.from].filter(Boolean).join(' · ')}</span>
              </span>
              <span className={room.known ? f.roomTemp : f.roomNone}>{room.temperature}</span>
            </>
          );
          return (
            <li key={room.key} className={f.room} data-climate-room={room.zone}>
              {words}
              {room.change?.by === 'here' && on ? (
                <Button
                  onClick={() => setOpen(room)}
                  label={fillWords(r.rooms.changeOf, { room: room.name })}
                  disabled={sending}
                >
                  {r.rooms.change}
                </Button>
              ) : room.change?.by === 'thermostat' ? (
                <Link
                  to={`${base}/devices/${encodeURIComponent(room.change.device)}` as never}
                  className={cx(s.button, f.roomLink)}
                  aria-label={`${r.rooms.onThermostat} · ${room.name}`}
                >
                  {r.rooms.onThermostat}
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>
      <RoomSheet
        w={w}
        r={r}
        room={open}
        simulated={simulated}
        now={read.now}
        sending={sending}
        onClose={() => setOpen(null)}
        onSend={async (label, input) => {
          if (await onSend(label, input)) setOpen(null);
        }}
        o={o}
      />
    </Card>
  );
}

const degrees = (n: number, o: HomeViewOptions) =>
  `${new Intl.NumberFormat(o.locale ?? undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n)} °C`;

function RoomSheet({
  w,
  r,
  room,
  simulated,
  now,
  sending,
  onClose,
  onSend,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  room: HomeClimateRoomView | null;
  simulated: boolean;
  now: number;
  sending: boolean;
  onClose: () => void;
  onSend: (label: string, input: ControlInput) => Promise<void>;
  o: HomeViewOptions;
}) {
  const [by, setBy] = useState(0);
  const lengths = room ? homeClimateTargetLengths(room.row, now, o) : [];
  const [minutes, setMinutes] = useState(120);
  const key = room?.key ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another room starts from what it is set to
  useEffect(() => {
    setBy(0);
    setMinutes(120);
  }, [key]);
  const to = room ? homeClimateTarget(room.row, by) : null;
  const send = (change: { by: number; minutes: number } | null, label: string) => {
    const input = room ? homeClimateTargetInput(room.row, change, homeWorkflowRequest()) : null;
    if (input) void onSend(label, input);
  };
  const step = (d: number) => {
    const next = by + d * HOME_CLIMATE_STEP_C;
    if (room && homeClimateTarget(room.row, next)) setBy(next);
  };
  const may = (d: number) => !!room && homeClimateTarget(room.row, by + d * HOME_CLIMATE_STEP_C) !== null;
  return (
    <Sheet
      open={room !== null}
      onClose={onClose}
      title={room ? fillWords(r.rooms.sheet, { room: room.name }) : ''}
      data="climate-room"
      actions={
        <>
          <Button onClick={onClose}>{w.control.cancel}</Button>
          <Button primary disabled={sending || by === 0} onClick={() => send({ by, minutes }, r.rooms.save)}>
            {sending ? w.control.sending : r.rooms.save}
          </Button>
        </>
      }
    >
      {room && to ? (
        <>
          {simulated ? <p className={f.line}>{r.rooms.simulatedLine}</p> : null}
          <div className={f.stepper}>
            <button
              type="button"
              className={f.step}
              onClick={() => step(-1)}
              disabled={!may(-1)}
              aria-label={r.rooms.cooler}
            >
              <Icon icon={Minus} size={22} />
            </button>
            <output className={f.stepperValue}>
              {to.heatC !== null ? (
                <span>
                  <span className={s.small}>{r.rooms.heat}</span>
                  <strong>{degrees(to.heatC, o)}</strong>
                </span>
              ) : null}
              {to.coolC !== null ? (
                <span>
                  <span className={s.small}>{r.rooms.cool}</span>
                  <strong>{degrees(to.coolC, o)}</strong>
                </span>
              ) : null}
            </output>
            <button
              type="button"
              className={f.step}
              onClick={() => step(1)}
              disabled={!may(1)}
              aria-label={r.rooms.warmer}
            >
              <Icon icon={Plus} size={22} />
            </button>
          </div>
          <fieldset className={f.fields}>
            <legend className={f.legend}>{r.rooms.minutes}</legend>
            {lengths.map((l) => (
              <label key={l.value} className={f.option}>
                <input
                  type="radio"
                  name="climate-room-length"
                  checked={minutes === l.value}
                  onChange={() => setMinutes(l.value)}
                />
                <span>{l.label}</span>
              </label>
            ))}
          </fieldset>
          {room.row.from === 'person' ? (
            <Button onClick={() => send(null, r.rooms.back)} disabled={sending}>
              {r.rooms.back}
            </Button>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}

/* Heating or cooling ---------------------------------------------------------------------------------------------- */

type Want = 'heating' | 'cooling' | null;

/** One floor or set of radiators a block: which way its water runs, or the six steps while it changes over. */
export function ClimateCircuits({
  w,
  r,
  read,
  circuits,
  on,
  sending,
  onChoose,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  circuits: readonly HomeClimateCircuitView[];
  on: boolean;
  sending: boolean;
  onChoose: (circuit: HomeClimateCircuitView, want: Want, label: string) => Promise<boolean>;
  o: HomeViewOptions;
}) {
  const c = r.circuits;
  const [open, setOpen] = useState<HomeClimateCircuitView | null>(null);
  const [want, setWant] = useState<Want>(null);
  const chosen = open?.choices.find((x) => x.chosen)?.want ?? null;
  return (
    <Card title={w.parts.circuits} className={f.cardGap} data="climate-circuits">
      {circuits.some((x) => x.row.changes) ? <p className={f.note}>{c.lead}</p> : null}
      <ReadState w={w} read={read} empty={w.partEmpty.circuits} none={!circuits.length} o={o} />
      {circuits.map((x) => (
        <div key={x.key} className={f.item} data-climate-circuit={x.key}>
          <div className={cx(s.row, s.rowEnd)}>
            <Mark icon={Waves} tone={readyTone(x.tone)} />
            <span className={s.flex}>
              <strong className={s.strong}>{x.name}</strong>
              <span className={f.circuitNow}>{x.title}</span>
            </span>
            {x.choices.length && on ? (
              <Button
                label={fillWords(c.choose.openOf, { circuit: x.name })}
                onClick={() => {
                  setWant(x.choices.find((k) => k.chosen)?.want ?? null);
                  setOpen(x);
                }}
                disabled={sending}
              >
                {c.choose.open}
              </Button>
            ) : null}
          </div>
          {x.waits ? (
            <p className={f.waits}>
              <Icon icon={Clock3} size={16} /> {x.waits}
            </p>
          ) : null}
          {x.steps ? (
            <ol className={f.steps} aria-label={c.steps}>
              {x.steps.map((step) => (
                <li
                  key={step.key}
                  data-step={step.state}
                  aria-current={step.state === 'now' ? 'step' : undefined}
                >
                  <Icon
                    icon={step.state === 'done' ? Check : step.state === 'now' ? CircleDot : Circle}
                    size={16}
                  />
                  <span>{step.text}</span>
                  <span className={s.sr}>{c.stepState[step.state]}</span>
                </li>
              ))}
            </ol>
          ) : null}
          <ul className={f.lines}>
            {x.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
            {x.noChoice ? <li>{x.noChoice}</li> : null}
          </ul>
        </div>
      ))}
      <Sheet
        open={open !== null}
        onClose={() => setOpen(null)}
        title={open ? fillWords(c.choose.sheet, { circuit: open.name }) : ''}
        data="climate-circuit"
        actions={
          <>
            <Button onClick={() => setOpen(null)}>{w.control.cancel}</Button>
            <Button
              primary
              disabled={sending || want === chosen}
              onClick={async () => {
                const label = open?.choices.find((k) => k.want === want)?.label ?? c.choose.title;
                if (open && (await onChoose(open, want, label))) setOpen(null);
              }}
            >
              {sending ? w.control.sending : c.send}
            </Button>
          </>
        }
      >
        {open ? (
          <>
            {open.row.simulated ? <p className={f.line}>{c.simulatedLine}</p> : null}
            <fieldset className={f.fields}>
              <legend className={s.sr}>{c.choose.title}</legend>
              {open.choices.map((k) => (
                <label key={k.want ?? 'auto'} className={f.option}>
                  <input
                    type="radio"
                    name="climate-circuit-want"
                    checked={want === k.want}
                    onChange={() => setWant(k.want)}
                  />
                  <span>
                    {k.label}
                    {k.want === null ? (
                      <span className={cx(s.small, f.under)}>{c.choose.autoLine}</span>
                    ) : null}
                  </span>
                </label>
              ))}
            </fieldset>
            <p className={f.note}>{c.confirm}</p>
          </>
        ) : null}
      </Sheet>
    </Card>
  );
}

/* Water ----------------------------------------------------------------------------------------------------------- */

/**
 * Stop all watering: one press, for everyone, first on the page whatever else could be read. It has a sending of its
 * own, so no other control under way holds it up.
 */
export function WaterStop({
  w,
  r,
  connected,
  sending,
  onStop,
  children,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  connected: boolean;
  sending: boolean;
  onStop: () => void;
  /** What the last press came to. */
  children?: ReactNode;
}) {
  return (
    <section className={cx(s.card, f.cardGap, f.stop)} data-household-card="water-stop">
      <Button
        icon={OctagonX}
        primary
        className={f.stopButton}
        onClick={onStop}
        disabled={!connected || sending}
      >
        {sending ? w.control.sending : w.control.action.stopAll}
      </Button>
      <p className={f.stopLine}>{connected ? r.stop.line : r.stop.offline}</p>
      {children}
    </section>
  );
}

export function WaterPlan({
  w,
  r,
  read,
  plan,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  plan: readonly HomeWaterPlanView[];
  o: HomeViewOptions;
}) {
  return (
    <Card title={w.parts.plan} className={f.cardGap} data="water-plan">
      <ReadState w={w} read={read} empty={w.partEmpty.plan} none={!plan.length} o={o} />
      {plan.map((p) => (
        <Row
          key={p.key}
          icon={Clock3}
          tone={readyTone(p.tone)}
          title={p.name}
          detail={p.line}
          data={`plan:${p.key}`}
        />
      ))}
      {plan.some((p) => p.later) ? <p className={f.note}>{r.plan.later}</p> : null}
    </Card>
  );
}

/** One place a row: what it does, today against its day limit, how it closes without Home, and its controls. */
export function WaterGarden({
  w,
  r,
  read,
  garden,
  simulated,
  controls,
  drawControls,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  garden: readonly HomeWaterZoneView[];
  simulated: boolean;
  /** What the person may do with each place, by its id, and what a member holds of it. */
  controls: ReadonlyMap<string, { views: readonly HomeWorkflowControlView[]; held: string | null }>;
  drawControls: (views: readonly HomeWorkflowControlView[]) => ReactNode;
  o: HomeViewOptions;
}) {
  return (
    <Card title={w.parts.garden} className={f.cardGap} data="water-garden">
      {simulated ? <p className={f.note}>{r.garden.lead}</p> : null}
      <ReadState w={w} read={read} empty={w.partEmpty.garden} none={!garden.length} o={o} />
      {garden.map((z) => {
        const mine = controls.get(z.zone);
        return (
          <div key={z.key} className={f.item} data-water-zone={z.zone}>
            <Row
              icon={Droplets}
              tone={readyTone(z.tone)}
              title={z.name}
              detail={
                <>
                  {[z.state, z.today, z.last, mine?.held].filter(Boolean).join(' · ')}
                  <span className={cx(f.under, z.limit.tone === 'warn' && f.warn)}>{z.limit.text}</span>
                </>
              }
            />
            {mine ? drawControls(mine.views) : null}
          </div>
        );
      })}
    </Card>
  );
}

/* In the details -------------------------------------------------------------------------------------------------- */

export function ClimateOwners({
  w,
  r,
  read,
  owners,
  rules,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  owners: readonly HomeClimateOwnerView[];
  /** Where the owner's routines are, for the owner. */
  rules: string | null;
  o: HomeViewOptions;
}) {
  return (
    <Card title={w.parts.owners} level={3} className={f.cardGap} data="climate-owners">
      <p className={f.note}>{r.owners.lead}</p>
      <ReadState w={w} read={read} empty={w.partEmpty.owners} none={!owners.length} o={o} />
      {owners.map((x) => (
        <Row
          key={x.key}
          icon={x.conflict ? CircleAlert : CircleDot}
          tone={readyTone(x.tone)}
          title={x.title}
          detail={
            <>
              {x.line}
              {x.note ? <span className={cx(f.under, x.conflict && f.warn)}>{x.note}</span> : null}
            </>
          }
          data={`owner:${x.key}`}
        />
      ))}
      {rules && owners.some((x) => x.conflict) ? <More href={rules}>{r.owners.rules}</More> : null}
    </Card>
  );
}

export function ClimateCompare({
  w,
  r,
  read,
  compare,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  compare: readonly HomeClimateCompareView[];
  o: HomeViewOptions;
}) {
  return (
    <Card title={w.parts.compare} level={3} className={f.cardGap} data="climate-compare">
      <p className={f.note}>
        <Tag>{w.rehearsal.tag}</Tag> {r.compare.lead}
      </p>
      <ReadState w={w} read={read} empty={w.partEmpty.compare} none={!compare.length} o={o} />
      {compare.map((x) => (
        <Row
          key={x.key}
          icon={Thermometer}
          tone={readyTone(x.tone)}
          title={x.title}
          detail={
            <>
              {x.line}
              {x.last ? <span className={f.under}>{x.last}</span> : null}
              {x.unknown ? <span className={f.under}>{x.unknown}</span> : null}
            </>
          }
          data={`compare:${x.key}`}
        />
      ))}
    </Card>
  );
}
