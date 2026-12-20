/**
 * The first ten minutes on a shared Home box, on the web: add a phone, find a lamp, choose its room (right here), switch
 * it (its own switch, waiting for the lamp to confirm) and make a routine for it. Each step is ticked from the Home
 * box's answers about that one lamp (`everydaySetupView`); members see how far the home is and switch the lamp, owners
 * and admins do the rest. The card leaves once the lamp is in a room and a routine that sets it is on.
 */
import { Link } from '@tanstack/react-router';
import {
  type DeviceRow,
  type HomeSwitchView,
  type HomeViewOptions,
  homeRowControls,
  homeRulesSpoken,
} from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type EverydaySetupInput,
  type EverydaySetupView,
  type EverydayStep,
  everydayAccess,
  everydaySetupShown,
  everydaySetupView,
  homeAppErrorText,
  homeDiscoverySpoken,
  homeEverydayWords,
} from '@whombat/client/home-box-app';
import {
  useEverydaySetupReads,
  useEverydaySetupWorth,
  useHomeDeviceChanges,
} from '@whombat/client/home-box-app/react';
import { Check, ListChecks } from 'lucide-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import s from './Everyday.module.css';
import styles from './HomeSection.module.css';
import { ControlSwitch, useHomeControls } from './homeControls';
import { HomeLink, homeRuleEditPath, homeRulePath } from './homeParts';

/** The steps on the Home box open now, while they help; nothing on a Whombat's own Home or a home already set up. */
export function EverydaySetupCard({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  // The pages' own overview, from the same cache.
  const overview = useHomeOverview(useHomeApi(), here?.state.phase !== 'connecting').data;
  const base = useHomeBase();
  const { ctx } = useHomeControls();
  const [hidden, setHidden] = useState(false);
  const version = here?.version ?? null;
  const spoken = !!here && homeDiscoverySpoken(version);
  const access = everydayAccess({
    role: here ? (here.role ?? here.away.role) : null,
    surface: 'web',
    reach: here?.state.phase === 'open' ? 'live' : 'saved',
    paused: ctx.paused,
  });
  // A home already set up asks the Home box for nothing more than the page does.
  const worth = useEverydaySetupWorth(here?.box ?? null, overview ?? null);
  const reads = useEverydaySetupReads(here?.app ?? null, {
    enabled: spoken && worth && access.setupSteps && !hidden,
    rules: homeRulesSpoken(version),
  });
  const changes = useHomeDeviceChanges(here?.app ?? null);
  const [saved, setSaved] = useState<string | null>(null);
  if (!here || !spoken || !worth || hidden || !reads.ready || !overview) return null;
  const input: EverydaySetupInput = {
    surface: 'web',
    access,
    owner: here.role === 'owner',
    you: reads.you,
    overview,
    devices: reads.devices,
    rules: reads.rules,
    paused: ctx.paused,
    locale: o.locale ?? null,
  };
  if (!everydaySetupShown(input)) return null;
  const w = homeEverydayWords(o.locale).setup;
  return (
    <EverydaySetupSteps
      view={everydaySetupView(input)}
      base={base}
      onHide={() => setHidden(true)}
      switchOf={(row) => homeRowControls(row, ctx, o)?.toggle ?? null}
      room={{
        saving: changes.update.isPending,
        said: changes.update.isError
          ? homeAppErrorText(changes.update.error, { locale: o.locale ?? null })
          : saved,
        failed: changes.update.isError,
        save: (device, room) => {
          setSaved(null);
          changes.update.mutate({ device, room }, { onSuccess: () => setSaved(w.room.saved) });
        },
      }}
      hideLabel={w.hide}
    />
  );
}

export interface EverydayRoomSave {
  save: (device: string, room: string) => void;
  saving: boolean;
  /** Saved, or why not. */
  said: string | null;
  /** `said` is why it wasn't saved: an alert in the warning's tone, not a quiet line. */
  failed?: boolean;
}

/** The card itself, from its view: what the page and a test draw alike. */
export function EverydaySetupSteps({
  view,
  base,
  onHide,
  switchOf,
  room,
  hideLabel,
}: {
  view: EverydaySetupView;
  base: string;
  onHide: () => void;
  /** The lamp's switch as its row draws it; null when the Home box only watches it. */
  switchOf: (row: DeviceRow) => HomeSwitchView | null;
  room: EverydayRoomSave;
  hideLabel: string;
}) {
  const titleId = useId();
  const percent = Math.round((view.done / view.count) * 100);
  return (
    <section className={styles.card} aria-labelledby={titleId} data-home-everyday-setup={view.done}>
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={ListChecks} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={titleId}>{view.title}</h3>
        </div>
        <div className={s.headEnd}>
          <button type="button" className={cx(styles.btn, styles.small)} onClick={onHide}>
            {hideLabel}
          </button>
        </div>
      </div>
      <p className={s.lead}>{view.lead}</p>
      <div className={s.meter}>
        <div
          className={s.bar}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={view.count}
          aria-valuenow={view.done}
          aria-valuetext={view.progress}
          aria-labelledby={titleId}
        >
          <div className={s.fill} style={{ width: `${percent}%` }} />
        </div>
        {/* The bar says it already, as its value. */}
        <span aria-hidden="true">{view.progress}</span>
      </div>
      <ol className={s.steps}>
        {view.steps.map((step) => (
          <Step key={step.id} step={step} base={base} switchOf={switchOf} room={room} />
        ))}
      </ol>
    </section>
  );
}

function Step({
  step,
  base,
  switchOf,
  room,
}: {
  step: EverydayStep;
  base: string;
  switchOf: (row: DeviceRow) => HomeSwitchView | null;
  room: EverydayRoomSave;
}) {
  // A step done here loses its control (the room's Save, the lamp's switch) with the focus in it: the step itself takes
  // the focus, so a keyboard keeps its place and a screen reader reads the step's new line.
  const item = useRef<HTMLLIElement>(null);
  const was = useRef(step.state);
  useEffect(() => {
    const before = was.current;
    was.current = step.state;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (before !== 'done' && step.state === 'done' && lost) item.current?.focus();
  }, [step.state]);
  return (
    <li
      ref={item}
      tabIndex={-1}
      className={s.step}
      data-home-everyday-step={step.id}
      data-state={step.state}
      {...(step.state === 'now' ? { 'aria-current': 'step' as const } : {})}
    >
      <span
        className={cx(s.mark, step.state === 'done' && s.markDone, step.state === 'now' && s.markNow)}
        aria-hidden="true"
      >
        {step.state === 'done' ? <Icon icon={Check} size={15} /> : step.n}
      </span>
      <div className={s.stepText}>
        <b>
          <span className={s.srOnly}>{step.spoken}</span>
          <span aria-hidden="true">{step.title}</span>
        </b>
        <p>{step.line}</p>
      </div>
      <span
        className={cx(
          s.stepState,
          step.state === 'now' && s.stepStateNow,
          step.state === 'done' && s.stepStateDone,
        )}
        aria-hidden="true"
      >
        {step.stateLabel}
      </span>
      {step.act ? <StepAct act={step.act} base={base} switchOf={switchOf} room={room} /> : null}
      {/* What the lamp said after its switch, read as it arrives: a region that is there before the line comes, since
       one that arrives with its words isn't read everywhere. The line on screen is the same words. */}
      <span className={s.srOnly} role="status" data-home-everyday-note={step.note?.warn ? 'warn' : ''}>
        {step.note?.text ?? ''}
      </span>
      {step.note ? (
        <p className={cx(s.note, step.note.warn && s.noteWarn)} aria-hidden="true">
          {step.note.text}
        </p>
      ) : null}
    </li>
  );
}

function StepAct({
  act,
  base,
  switchOf,
  room,
}: {
  act: NonNullable<EverydayStep['act']>;
  base: string;
  switchOf: (row: DeviceRow) => HomeSwitchView | null;
  room: EverydayRoomSave;
}) {
  const btn = cx(styles.btn, s.actBtn);
  switch (act.kind) {
    case 'people':
      return (
        <div className={s.act}>
          <Link to={`${base}/people` as never} className={btn} data-home-everyday-act="people">
            {act.label}
          </Link>
        </div>
      );
    case 'discover':
      return (
        <div className={s.act}>
          <Link to={`${base}/connectors` as never} className={btn} data-home-everyday-act="discover">
            {act.label}
          </Link>
        </div>
      );
    case 'addRoom':
      return (
        <div className={s.act}>
          <HomeLink target={{ kind: 'tab', tab: 'rooms' }} className={btn}>
            {act.label}
          </HomeLink>
        </div>
      );
    case 'routine':
      // A new routine in the editor, or the lamp's routine that is saved but off, on its own page to switch it on.
      return (
        <div className={s.act}>
          <Link
            to={(act.rule ? homeRulePath(base, act.rule) : homeRuleEditPath(base, null)) as never}
            className={btn}
            data-home-everyday-act="routine"
            data-home-everyday-routine={act.rule ?? 'new'}
          >
            {act.label}
          </Link>
        </div>
      );
    case 'room':
      return <RoomChoice act={act} room={room} />;
    case 'switch': {
      const toggle = switchOf(act.row);
      // The lamp's name beside its switch, as on the phone: the row is the target, 44px tall like every action here.
      return toggle ? (
        // biome-ignore lint/a11y/noLabelWithoutControl: its control is the switch inside it, a button (labelable)
        <label className={cx(s.act, s.switchAct)} data-home-everyday-act="switch">
          <ControlSwitch view={toggle} />
          <span className={s.switchName}>{act.row.name}</span>
        </label>
      ) : null;
    }
  }
}

function RoomChoice({
  act,
  room,
}: {
  act: Extract<NonNullable<EverydayStep['act']>, { kind: 'room' }>;
  room: EverydayRoomSave;
}) {
  const [picked, setPicked] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (picked) room.save(act.device, picked);
  };
  return (
    <form className={s.act} onSubmit={submit} data-home-everyday-act="room">
      <select
        className={s.select}
        aria-label={act.pick}
        value={picked}
        onChange={(e) => setPicked(e.target.value)}
        required
      >
        <option value="" disabled>
          {act.choose}
        </option>
        {act.rooms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <button type="submit" className={cx(styles.btn, s.actBtn)} disabled={!picked || room.saving}>
        {act.save}
      </button>
      <span className={s.quiet} role="status">
        {room.failed ? '' : (room.said ?? '')}
      </span>
      {room.failed && room.said ? (
        <span className={cx(s.quiet, s.quietWarn)} role="alert" data-home-everyday-room-failed="">
          {room.said}
        </span>
      ) : null}
    </form>
  );
}
