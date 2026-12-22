/** Shared input fields and contexts for the web automation and scene editors. */
import {
  type HomeControlValue as ControlValue,
  HOME_PLACE_MODES,
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeLightOptions,
  type HomePlaceMode,
  type HomePresenceWho,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  type HomeRuleKinds,
  type HomeTestForm,
  type HomeTestKey,
  type HomeWeekday,
  homeButtonChoices,
  homeButtonsSpoken,
  homeEditorChoices,
  homeFormProblemText,
  homeMediaChoices,
  homeMediaSpoken,
  homeRangeText,
  homeRuleKinds,
  homeRulesPeopleSpoken,
  homeStateLabel,
  homeStatesOf,
  homeTestChoices,
  homeTestKey,
  homeTestOfKey,
  homeTestUnit,
  homeValueLabel,
  homeValueLabelOf,
  homeWeekdays,
  NO_LIGHT_OPTIONS,
} from '@whombat/client/home-box';
import {
  useHomeAlarmPartitions,
  useHomeButtons,
  useHomeMedia,
  useHomePeople,
  useHomeScenes,
  useRulePlaces,
} from '@whombat/client/home-box-app/react';
import type { X } from 'lucide-react';
import {
  type ComponentProps,
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useMemo,
} from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import e from './HomeRuleEditor.module.css';
import { useHomeRulesHere } from './homeRulesContext';

export type EW = HomeRuleEditorWords;

/** Flows nest these fields several levels deep. Let that editor draw its wrapping label
 * around the same native control, without loading the flow editor for ordinary rules. */
export const EditorChoiceWrapper = createContext<ComponentType<{
  wide: boolean;
  children: ReactNode;
}> | null>(null);

export function EditorSelect({ wide = false, ...props }: ComponentProps<'select'> & { wide?: boolean }) {
  const Wrapper = useContext(EditorChoiceWrapper);
  const control = <select className={cx(e.select, wide && e.wide)} {...props} />;
  return Wrapper ? <Wrapper wide={wide}>{control}</Wrapper> : control;
}

/**
 * The automation being edited, for the parts that read the rest of it (2.30): a message's alert picks another of the
 * rule's alerts and makes keys and answers that are once in the rule, and a start on an answer picks one the rule
 * offers. `offered` is false where the Home box doesn't take alerts, and then a message offers none.
 */
export const RuleAlerts = createContext<{ offered: boolean; form: HomeRuleForm | null }>({
  offered: false,
  form: null,
});

/**
 * What the Home box takes of seasons, whole days, fades and lowest levels (2.32): its minor, and what each light takes
 * now. The scene editor and an editor without them offer none, and keep what a rule has.
 */
export const RuleLighting = createContext<{ minor: number; lights: HomeLightOptions }>({
  minor: 0,
  lights: NO_LIGHT_OPTIONS,
});

/**
 * What the editors offer: the Home box's devices by room, its scenes, from 2.8 its people, and from 2.35 the players and
 * screens Home lists to this person, with what each offers them now, and from 2.54 its buttons and every room.
 */
export function useEditorChoices(): HomeEditorChoices | null {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  const open = here?.state.phase === 'open' ? here.state : null;
  const scenes = useHomeScenes(r?.app ?? null, undefined, !!r);
  const places = useRulePlaces(r?.app ?? null, r?.minor ?? 0);
  const people = useHomePeople(r?.app ?? null, !!r && homeRulesPeopleSpoken(r.minor));
  const media = useHomeMedia(r?.app ?? null, {
    version: r ? { major: 2, minor: r.minor } : null,
    role: r?.role ?? null,
    route: open?.route ?? null,
    connected: open !== null,
    enabled: !!r && homeMediaSpoken(r.minor),
  });
  const buttons = useHomeButtons(r?.app ?? null, r?.minor, !!r?.may);
  const alarm = useHomeAlarmPartitions(r?.app ?? null, r?.minor);
  const devices = r?.devices;
  const rooms = r?.rooms;
  const spoken = homeButtonsSpoken(r?.minor);
  return useMemo(() => {
    if (!devices || !rooms) return null;
    const base = homeEditorChoices(devices, rooms, scenes.data ?? [], people.data?.people ?? []);
    if (places) base.places = places;
    if (alarm) base.alarm = alarm;
    if (spoken) {
      base.allRooms = rooms;
      if (!buttons.isError) base.buttons = buttons.data ? homeButtonChoices(buttons.data, rooms) : null;
    }
    if (!media.rows) return base;
    const roomName = (id: string) => rooms.find((it) => it.id === id)?.name ?? null;
    return { ...base, media: homeMediaChoices(media.rows, media.groups, roomName) };
  }, [
    devices,
    rooms,
    scenes.data,
    people.data,
    places,
    alarm,
    media.rows,
    media.groups,
    spoken,
    buttons.data,
    buttons.isError,
  ]);
}

/** The kinds each part offers on this Home box: 2.1's, and from 2.8 its mode, presence and messages. */
export function useRuleKinds(): HomeRuleKinds {
  const minor = useHomeRulesHere()?.minor ?? 1;
  return useMemo(() => homeRuleKinds(minor), [minor]);
}

/** Whom presence watches: anyone, everyone sharing, or one person. */
export function WhoPicker({
  who,
  onChange,
  choices,
  w,
}: {
  who: HomePresenceWho;
  onChange: (who: HomePresenceWho) => void;
  choices: HomeEditorChoices;
  w: EW;
}) {
  const known = who === 'anyone' || who === 'everyone' || !!choices.person(who);
  return (
    <EditorSelect
      aria-label={w.people.who}
      value={who}
      aria-invalid={!known || undefined}
      onChange={(ev) => onChange(ev.target.value)}
    >
      <option value="anyone">{w.people.anyone}</option>
      <option value="everyone">{w.people.everyone}</option>
      {!known ? <option value={who}>{w.people.pickPerson}</option> : null}
      {choices.people.map((p) => (
        <option key={p.person} value={p.person}>
          {p.name}
        </option>
      ))}
    </EditorSelect>
  );
}

export function ModeSelect({
  value,
  onChange,
  label,
  w,
}: {
  value: HomePlaceMode;
  onChange: (mode: HomePlaceMode) => void;
  label: string;
  w: EW;
}) {
  return (
    <EditorSelect
      aria-label={label}
      value={value}
      onChange={(ev) => onChange(ev.target.value as HomePlaceMode)}
    >
      {HOME_PLACE_MODES.map((m) => (
        <option key={m} value={m}>
          {w.mode[m]}
        </option>
      ))}
    </EditorSelect>
  );
}

/* Fields --------------------------------------------------------------------------------------------------------- */

export function Problems({ problems, w }: { problems: readonly HomeFormProblem[]; w: EW }) {
  const first = problems[0];
  if (!first) return null;
  return <p className={e.problem}>{homeFormProblemText(first, w)}</p>;
}

export function IconAct({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: typeof X;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={e.iconBtn}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon icon={icon} size={16} />
    </button>
  );
}

/** A value of the Home box, chosen by room: those a test can read, or those a step may set. */
export function ValuePicker({
  value,
  onChange,
  rooms,
  choices,
  placeholder,
  label,
  w,
}: {
  value: string | null;
  onChange: (value: HomeEditorValue) => void;
  rooms: readonly HomeEditorRoom[];
  choices: HomeEditorChoices;
  placeholder: string;
  label: string;
  w: EW;
}) {
  const listed = rooms.some((r) => r.devices.some((d) => d.values.some((v) => v.id === value)));
  return (
    <EditorSelect
      wide
      aria-label={label}
      value={value ?? ''}
      aria-invalid={!value || undefined}
      onChange={(ev) => {
        const v = choices.value(ev.target.value);
        if (v) onChange(v);
      }}
    >
      <option value="" disabled>
        {placeholder}
      </option>
      {value && !listed ? (
        <option value={value}>{homeValueLabelOf(value, choices, w) ?? value}</option>
      ) : null}
      {rooms.map((r) => (
        <optgroup key={r.id ?? '-'} label={r.name ?? w.part.noRoom}>
          {r.devices.flatMap((d) =>
            d.values.map((v) => (
              <option key={v.id} value={v.id}>
                {homeValueLabel(v)}
              </option>
            )),
          )}
        </optgroup>
      ))}
    </EditorSelect>
  );
}

/** What a value must be: one list of its tests, and a number or a state where the test takes one. */
export function TestFields({
  value,
  test,
  onChange,
  w,
  locale,
}: {
  value: HomeEditorValue | null;
  test: HomeTestForm | null;
  onChange: (test: HomeTestForm) => void;
  w: EW;
  locale: string | null;
}) {
  if (!value) return null;
  const options = homeTestChoices(value, w);
  const key = test ? homeTestKey(test) : '';
  const unit = homeTestUnit(value);
  return (
    <>
      <span className={e.word}>{w.part.is}</span>
      <EditorSelect
        aria-label={w.part.is}
        value={key}
        onChange={(ev) => onChange(homeTestOfKey(ev.target.value as HomeTestKey, value, test))}
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </EditorSelect>
      {test && (test.is === 'above' || test.is === 'below') ? (
        <>
          <input
            type="number"
            className={cx(e.input, e.number)}
            aria-label={w.part.test[test.is]}
            value={test.than ?? ''}
            aria-invalid={test.than === null || undefined}
            onChange={(ev) =>
              onChange({ is: test.is, than: ev.target.value === '' ? null : Number(ev.target.value) })
            }
          />
          {unit ? <span className={e.unit}>{unit}</span> : null}
        </>
      ) : null}
      {test?.is === 'state' ? (
        <EditorSelect
          aria-label={w.part.test.state}
          value={test.states[0] ?? ''}
          onChange={(ev) => onChange({ is: 'state', states: [ev.target.value] })}
        >
          {homeStatesOf(value).map((s) => (
            <option key={s} value={s}>
              {homeStateLabel(value, s, locale)}
            </option>
          ))}
        </EditorSelect>
      ) : null}
    </>
  );
}

/** A value to set, within the value's own range: on or off, open or closed, a number, or a state. */
export function SetValue({
  value,
  set,
  onChange,
  w,
  locale,
}: {
  value: HomeEditorValue | null;
  set: ControlValue | null;
  onChange: (value: ControlValue | null) => void;
  w: EW;
  locale: string | null;
}) {
  const range = value?.range;
  // A colour is set on the device's own page, not here.
  if (!range || range.kind === 'colour') return null;
  const label = w.part.to;
  if (range.kind === 'on' || range.kind === 'open') {
    const [yes, no] =
      range.kind === 'on' ? [w.part.onWord, w.part.offWord] : [w.part.openWord, w.part.closedWord];
    return (
      <>
        <span className={e.word}>{label}</span>
        <EditorSelect
          aria-label={label}
          value={set === false ? 'no' : 'yes'}
          onChange={(ev) => onChange(ev.target.value === 'yes')}
        >
          <option value="yes">{yes}</option>
          <option value="no">{no}</option>
        </EditorSelect>
      </>
    );
  }
  if (range.kind === 'state')
    return (
      <>
        <span className={e.word}>{label}</span>
        <EditorSelect
          aria-label={label}
          value={typeof set === 'string' ? set : ''}
          onChange={(ev) => onChange(ev.target.value)}
        >
          {range.states.map((s) => (
            <option key={s} value={s}>
              {homeStateLabel(value, s, locale)}
            </option>
          ))}
        </EditorSelect>
      </>
    );
  return (
    <>
      <span className={e.word}>{label}</span>
      <input
        type="number"
        className={cx(e.input, e.number)}
        aria-label={label}
        min={range.min}
        max={range.max}
        step={range.step}
        value={typeof set === 'number' ? set : ''}
        onChange={(ev) => onChange(ev.target.value === '' ? null : Number(ev.target.value))}
      />
      {range.unit ? <span className={e.unit}>{range.unit}</span> : null}
      <span className={e.hint}>{homeRangeText(range, { locale })}</span>
    </>
  );
}

/** Which days: none pressed is every day. */
export function Days({
  days,
  onChange,
  w,
  locale,
}: {
  days: HomeWeekday[];
  onChange: (days: HomeWeekday[]) => void;
  w: EW;
  locale: string | null;
}) {
  const week = homeWeekdays(locale);
  return (
    <span className={e.fields}>
      <fieldset className={e.days} aria-label={w.part.days}>
        {week.map((d) => {
          const on = days.includes(d.day);
          return (
            <button
              key={d.day}
              type="button"
              className={e.day}
              aria-pressed={on}
              aria-label={d.long}
              onClick={() => onChange(on ? days.filter((x) => x !== d.day) : [...days, d.day])}
            >
              {d.short}
            </button>
          );
        })}
      </fieldset>
      {days.length === 0 ? <span className={e.hint}>{w.part.everyDay}</span> : null}
    </span>
  );
}

export function NumberField({
  value,
  onChange,
  label,
  min,
  max,
  unit,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  label: string;
  min: number;
  max: number;
  unit?: string;
}) {
  return (
    <>
      <input
        type="number"
        className={cx(e.input, e.number)}
        aria-label={label}
        min={min}
        max={max}
        step={1}
        value={value ?? ''}
        aria-invalid={value === null || undefined}
        onChange={(ev) => onChange(ev.target.value === '' ? null : Number(ev.target.value))}
      />
      {unit ? <span className={e.unit}>{unit}</span> : null}
    </>
  );
}
