/**
 * The pieces of the phone's automation and scene editors (`HomeRuleEditor.tsx`): rows of choices opening the app's menu
 * (values grouped by room, and from 2.21 an automation's helpers and events after the rooms), number, time, day and
 * people fields, each part of a rule with its kind and its moving and removing, the cards, the Home box's preview,
 * Save, and the page's frame. From 2.30 a message may be an incident alert and a start may wait for an answer to one
 * (`RuleAlerts`). Words and checks are `@whombat/client/home-box`'s.
 */
import {
  HOME_PLACE_MODES,
  HOME_RULE_LIMITS,
  type HomeControlValue,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeIfForm,
  type HomeIfOneForm,
  type HomeIncidentForm,
  type HomePlaceMode,
  type HomePresenceWho,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  type HomeRuleKinds,
  type HomeTestForm,
  type HomeTestKey,
  type HomeWeekday,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankIf,
  homeBlankIfOne,
  homeBlankIncident,
  homeBlankTest,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeEditorRooms,
  homeFormProblemsAt,
  homeFormProblemText,
  homeIncidentWithChange,
  homeNewAlertAnswerId,
  homeNewIncidentKey,
  homeRangeText,
  homeRuleAlerts,
  homeRuleKinds,
  homeStateLabel,
  homeStatesOf,
  homeTestChoices,
  homeTestKey,
  homeTestOfKey,
  homeTestUnit,
  homeValueHolds,
  homeValueLabel,
  homeValueLabelOf,
  homeWeekdays,
} from '@whombat/client/home-box';
import type { HomeDraftState } from '@whombat/client/home-box-app/react';
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { NativeMenuItem, NativeMenuSpec } from '../../data/nativeMenu';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { ClockField } from '../../ui/ClockField';
import { FormField } from '../../ui/formField';
import { BackBar, Screen } from '../../ui/headers';
import { ArrowDown, ArrowUp, type LucideIcon, Plus, TriangleAlert, X } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { RuleEventNote } from './HomeRuleEditorChoices';
import { HOME_SIDE, HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import { HomeEditorButton } from './rules';
import { useHomeRulesHere } from './rulesHere';

export type EW = HomeRuleEditorWords;

/**
 * The automation being edited, for the parts that read the rest of it (2.30): a message's alert picks another of the
 * rule's alerts and makes keys and answers that are once in the rule, and a start on an answer picks one the rule
 * offers. `offered` is false where the Home box doesn't take alerts, and then a message offers none.
 */
export const RuleAlerts = createContext<{ offered: boolean; form: HomeRuleForm | null }>({
  offered: false,
  form: null,
});

const ROLES = ['member', 'admin', 'owner'] as const satisfies readonly HomeIncidentForm['minRole'][];

/* Pieces ------------------------------------------------------------------------------------------------------- */

const menu = (sections: NativeMenuItem[][], title: string | null = null): NativeMenuSpec => ({
  title,
  reactions: null,
  more: null,
  sections: sections.filter((s) => s.length > 0),
});

/** A choice of a fixed few, as a row opening the app's menu. */
function Choice<K extends string>({
  label,
  value,
  items,
  onPick,
  spoken,
}: {
  label: string;
  value: K;
  items: readonly { id: K; title: string }[];
  onPick: (id: K) => void;
  /** What the row is called when its words are left out (the unit beside a number). */
  spoken?: string;
}) {
  const shown = items.find((i) => i.id === value)?.title ?? '';
  const name = spoken ?? label;
  return (
    <PickerRow
      label={label}
      value={shown}
      spoken={`${name}: ${shown}`}
      menu={menu([items.map((i) => ({ id: i.id, title: i.title, checked: i.id === value }))], name)}
      onPick={(id) => onPick(id as K)}
      last
    />
  );
}

/** A value of the Home box, chosen by room: a menu of rooms, each with its devices' values. */
export function ValueChoice({
  label,
  placeholder,
  value,
  rooms,
  choices,
  onPick,
  w,
}: {
  label: string;
  placeholder: string;
  value: string | null;
  rooms: readonly HomeEditorRoom[];
  choices: HomeEditorChoices;
  onPick: (value: HomeEditorValue) => void;
  w: EW;
}) {
  // A helper or event the editor can't list now still shows what it is, and stays as it is.
  const shown = homeValueLabelOf(value, choices, w) ?? placeholder;
  const sections = rooms.map((r) => [
    {
      id: `room:${r.id ?? '-'}`,
      title: r.name ?? w.part.noRoom,
      children: [
        r.devices.flatMap((d) =>
          d.values.map((v) => ({ id: v.id, title: homeValueLabel(v), checked: v.id === value })),
        ),
      ],
    },
  ]);
  if (rooms.length === 0)
    return (
      <PickerRow
        label={label}
        value={w.part.noValues}
        spoken={w.part.noValues}
        menu={menu([])}
        enabled={false}
        onPick={() => {}}
        last
      />
    );
  return (
    <PickerRow
      label={label}
      value={shown}
      spoken={`${label}: ${shown}`}
      menu={menu(sections, label)}
      onPick={(id) => {
        const v = choices.value(id);
        if (v) onPick(v);
      }}
      last
    />
  );
}

/** A whole number (or a decimal where the value takes one) as a row: its words, the field, the unit. */
function NumberRow({
  label,
  value,
  onChange,
  unit,
  hint,
  decimals = false,
  signed = false,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  unit?: string | null;
  hint?: string | null;
  decimals?: boolean;
  signed?: boolean;
}) {
  const theme = useTheme();
  // What is typed stays while it is typed (“1.”, “-”), and is read as a number as it goes.
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? (value === null ? '' : String(value));
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 6, gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
        <Text size={15.5} weight={500} style={{ flex: 1 }}>
          {label}
        </Text>
        <TextInput
          value={shown}
          onChangeText={(text) => {
            setTyped(text);
            const n = Number(text.replace(',', '.'));
            onChange(text.trim() === '' || !Number.isFinite(n) ? null : n);
          }}
          onBlur={() => setTyped(null)}
          accessibilityLabel={unit ? `${label} (${unit})` : label}
          keyboardType={decimals || signed ? 'numbers-and-punctuation' : 'number-pad'}
          returnKeyType="done"
          maxLength={9}
          cursorColor={theme.colors.ink}
          selectionColor={theme.colors.brand}
          style={{
            minWidth: 84,
            minHeight: 44,
            paddingHorizontal: 10,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: value === null ? theme.colors.warn : theme.colors.line2,
            backgroundColor: theme.colors.sf,
            color: theme.colors.ink,
            textAlign: 'right',
            ...textMetrics({ size: 15, family: 'mono' }),
            includeFontPadding: false,
          }}
        />
        {unit ? (
          <Text size={14} color={theme.colors.mut} style={{ minWidth: 24 }}>
            {unit}
          </Text>
        ) : null}
      </View>
      {hint ? (
        <Text size={12.5} color={theme.colors.mut} style={{ textAlign: 'right' }}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

/** A time of day as a row. */
function TimeRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (at: string) => void;
}) {
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 6, alignItems: 'flex-end' }}>
      <ClockField label={label} value={value} onChange={onChange} />
    </View>
  );
}

/** Which days: none pressed is every day. Seven toggles across the row, each 44 tall. */
function DaysRow({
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
  const theme = useTheme();
  const week = homeWeekdays(locale);
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 6, gap: 6 }}>
      <View
        accessibilityRole="none"
        accessibilityLabel={w.part.days}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}
      >
        {week.map((d) => {
          const on = days.includes(d.day);
          return (
            <Touchable
              key={d.day}
              accessibilityRole="togglebutton"
              accessibilityLabel={d.long}
              accessibilityState={{ checked: on }}
              feedback={on ? 'fade' : 'wash'}
              ringRadius={8}
              onPress={() => onChange(on ? days.filter((x) => x !== d.day) : [...days, d.day])}
              style={{
                flexGrow: 1,
                flexBasis: 44,
                minWidth: 44,
                minHeight: 44,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: on ? theme.colors.btn : theme.colors.line2,
                backgroundColor: on ? theme.colors.btn : theme.colors.sf,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text size={12.5} weight={on ? 600 : 500} color={on ? theme.colors.btnfg : theme.colors.ink2}>
                {d.short}
              </Text>
            </Touchable>
          );
        })}
      </View>
      {days.length === 0 ? (
        <Text size={12.5} color={theme.colors.mut}>
          {w.part.everyDay}
        </Text>
      ) : null}
    </View>
  );
}

export function Hint({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
      {text}
    </Text>
  );
}

export function Problems({ problems, w }: { problems: readonly HomeFormProblem[]; w: EW }) {
  const theme = useTheme();
  const first = problems[0];
  if (!first) return null;
  return (
    <Text
      size={13}
      lh={1.4}
      color={theme.colors.warnText}
      accessibilityLiveRegion="polite"
      style={{ paddingHorizontal: 16, paddingBottom: 8 }}
    >
      {homeFormProblemText(first, w)}
    </Text>
  );
}

export function IconAct({
  icon: Icon,
  label,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={{ width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }}
    >
      <Icon size={18} color={theme.colors.mut} strokeWidth={1.9} />
    </Touchable>
  );
}

/* The parts' fields -------------------------------------------------------------------------------------------- */

/** What a value must be: its test, and a number or a state where the test takes one. */
function TestRows({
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
  const unit = homeTestUnit(value);
  return (
    <>
      <Choice<HomeTestKey>
        label={w.part.is}
        value={test ? homeTestKey(test) : (options[0]?.key ?? 'on')}
        items={options.map((o) => ({ id: o.key, title: o.label }))}
        onPick={(key) => onChange(homeTestOfKey(key, value, test))}
      />
      {test && (test.is === 'above' || test.is === 'below') ? (
        <NumberRow
          label={w.part.test[test.is]}
          value={test.than}
          onChange={(than) => onChange({ is: test.is, than })}
          unit={unit || null}
          decimals
          signed
        />
      ) : null}
      {test?.is === 'state' ? (
        <Choice
          label={w.part.test.state}
          value={test.states[0] ?? ''}
          items={homeStatesOf(value).map((s) => ({ id: s, title: homeStateLabel(value, s, locale) }))}
          onPick={(s) => onChange({ is: 'state', states: [s] })}
        />
      ) : null}
    </>
  );
}

/** A value to set within its own range: on or off, open or closed, a number, or a state. */
export function SetValueRows({
  value,
  set,
  onChange,
  w,
  locale,
}: {
  value: HomeEditorValue | null;
  set: HomeControlValue | null;
  onChange: (value: HomeControlValue | null) => void;
  w: EW;
  locale: string | null;
}) {
  const range = value?.range;
  // A colour is set on the device's own page, not here.
  if (!range || range.kind === 'colour') return null;
  if (range.kind === 'on' || range.kind === 'open') {
    const [yes, no] =
      range.kind === 'on' ? [w.part.onWord, w.part.offWord] : [w.part.openWord, w.part.closedWord];
    return (
      <Choice
        label={w.part.to}
        value={set === false ? 'no' : 'yes'}
        items={[
          { id: 'yes', title: yes },
          { id: 'no', title: no },
        ]}
        onPick={(k) => onChange(k === 'yes')}
      />
    );
  }
  if (range.kind === 'state')
    return (
      <Choice
        label={w.part.to}
        value={typeof set === 'string' ? set : ''}
        items={range.states.map((s) => ({ id: s, title: homeStateLabel(value, s, locale) }))}
        onPick={(s) => onChange(s)}
      />
    );
  return (
    <NumberRow
      label={w.part.to}
      value={typeof set === 'number' ? set : null}
      onChange={onChange}
      unit={range.unit || null}
      hint={homeRangeText(range, { locale })}
      decimals={range.step % 1 !== 0}
      signed={range.min < 0}
    />
  );
}

export function WhenRows({
  when,
  onChange,
  choices,
  w,
  locale,
}: {
  when: HomeWhenForm;
  onChange: (when: HomeWhenForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const reads = useMemo(() => homeEditorRooms(choices, 'when'), [choices]);
  const noteOf = useContext(RuleEventNote);
  switch (when.on) {
    case 'value': {
      const v = when.value ? choices.value(when.value) : null;
      const note = noteOf(when.value);
      return (
        <>
          <ValueChoice
            label={w.part.value}
            placeholder={w.part.pickValue}
            value={when.value}
            rooms={reads}
            choices={choices}
            onPick={(nv) =>
              onChange({
                ...when,
                value: nv.id,
                test: homeBlankTest(nv),
                // An event lasts only a moment: a start on one never waits for it to last.
                forSeconds: homeValueHolds(nv.id) ? when.forSeconds : null,
              })
            }
            w={w}
          />
          <TestRows
            value={v}
            test={when.test}
            onChange={(test) => onChange({ ...when, test })}
            w={w}
            locale={locale}
          />
          {note ? <Hint text={note} /> : null}
          {/* An event's start shows its minutes only to take a wait made elsewhere away. */}
          {v && (homeValueHolds(when.value) || when.forSeconds) ? (
            <NumberRow
              label={w.part.for}
              value={when.forSeconds === null ? 0 : Math.round(when.forSeconds / 60)}
              onChange={(m) => onChange({ ...when, forSeconds: m ? m * 60 : null })}
              unit={w.part.minutes}
            />
          ) : null}
        </>
      );
    }
    case 'time':
      return (
        <>
          <TimeRow label={w.part.at} value={when.at} onChange={(at) => onChange({ ...when, at })} />
          <DaysRow days={when.days} onChange={(days) => onChange({ ...when, days })} w={w} locale={locale} />
        </>
      );
    case 'sun':
      return (
        <>
          <Choice
            label={w.part.event}
            value={when.event}
            items={[
              { id: 'sunrise', title: w.part.sunrise },
              { id: 'sunset', title: w.part.sunset },
            ]}
            onPick={(event) => onChange({ ...when, event })}
          />
          <NumberRow
            label={w.part.offset}
            value={Math.abs(when.offset)}
            onChange={(m) => onChange({ ...when, offset: (when.offset < 0 ? -1 : 1) * (m ?? 0) })}
            unit={w.part.minutes}
          />
          <Choice
            label=""
            spoken={w.part.offset}
            value={when.offset < 0 ? 'before' : 'after'}
            items={[
              { id: 'after', title: w.part.after },
              { id: 'before', title: w.part.before },
            ]}
            onPick={(k) => onChange({ ...when, offset: (k === 'before' ? -1 : 1) * Math.abs(when.offset) })}
          />
          <DaysRow days={when.days} onChange={(days) => onChange({ ...when, days })} w={w} locale={locale} />
        </>
      );
    case 'every':
      return (
        <NumberRow
          label={w.part.every}
          value={when.minutes}
          onChange={(minutes) => onChange({ ...when, minutes })}
          unit={w.part.minutes}
        />
      );
    case 'start':
      return <Hint text={w.when.startNote} />;
    case 'mode':
      return (
        <ModeChoice
          label={w.people.modeTo}
          value={when.to}
          onPick={(to) => onChange({ ...when, to })}
          w={w}
        />
      );
    case 'presence':
      return (
        <>
          <WhoChoice who={when.who} onPick={(who) => onChange({ ...when, who })} choices={choices} w={w} />
          <Choice
            label=""
            spoken={w.when.presence}
            value={when.change}
            items={[
              { id: 'arrives', title: w.people.arrives },
              { id: 'leaves', title: w.people.leaves },
            ]}
            onPick={(change) => onChange({ ...when, change })}
          />
          <Hint
            text={
              when.who === 'everyone'
                ? when.change === 'leaves'
                  ? w.people.everyoneLeaves
                  : w.people.everyoneArrives
                : w.people.sharingNote
            }
          />
        </>
      );
    case 'alert_answer':
      return <AnswerRows when={when} onChange={onChange} w={w} />;
  }
}

/** A start on an answer to one of the rule's own alerts: which alert, and which of the answers it offers. */
function AnswerRows({
  when,
  onChange,
  w,
}: {
  when: Extract<HomeWhenForm, { on: 'alert_answer' }>;
  onChange: (when: HomeWhenForm) => void;
  w: EW;
}) {
  const { form } = useContext(RuleAlerts);
  const alerts = useMemo(() => (form ? homeRuleAlerts(form).filter((a) => a.answerable) : []), [form]);
  if (!alerts.length) return <Hint text={w.alert.noAlerts} />;
  const alert = alerts.find((a) => a.key === when.incident) ?? null;
  const answer = alert?.answers.find((a) => a.id === when.action) ?? null;
  return (
    <>
      <Choice
        label={w.alert.which}
        value={alert?.key ?? ''}
        items={[
          ...(alert ? [] : [{ id: '', title: w.alert.pickAlert }]),
          ...alerts.map((a) => ({ id: a.key, title: a.title || w.alert.untitled })),
        ]}
        onPick={(incident) => incident && onChange({ ...when, incident, action: 'acknowledge' })}
      />
      {alert ? (
        <Choice
          label={w.alert.answer}
          value={answer?.id ?? ''}
          items={[
            ...(answer ? [] : [{ id: '', title: w.alert.pickAnswer }]),
            ...alert.answers.map((a) => ({
              id: a.id,
              title: a.label === null ? w.alert.acknowledge : a.label || w.alert.answer,
            })),
          ]}
          onPick={(action) => action && onChange({ ...when, action })}
        />
      ) : null}
      <Hint text={w.alert.answerNote} />
    </>
  );
}

/** Whom presence watches: anyone, everyone sharing, or one person. */
function WhoChoice({
  who,
  onPick,
  choices,
  w,
}: {
  who: HomePresenceWho;
  onPick: (who: HomePresenceWho) => void;
  choices: HomeEditorChoices;
  w: EW;
}) {
  const items = [
    { id: 'anyone', title: w.people.anyone },
    { id: 'everyone', title: w.people.everyone },
    ...choices.people.map((p) => ({ id: p.person, title: p.name })),
  ];
  const known = items.some((i) => i.id === who);
  return (
    <Choice
      label={w.people.who}
      value={who}
      items={known ? items : [{ id: who, title: w.people.pickPerson }, ...items]}
      onPick={onPick}
    />
  );
}

function ModeChoice({
  label,
  value,
  onPick,
  w,
}: {
  label: string;
  value: HomePlaceMode;
  onPick: (mode: HomePlaceMode) => void;
  w: EW;
}) {
  return (
    <Choice
      label={label}
      value={value}
      items={HOME_PLACE_MODES.map((m) => ({ id: m, title: w.mode[m] }))}
      onPick={onPick}
    />
  );
}

/** A few toggles across a row that wraps (the modes, the people a message goes to), each 44 tall. */
function TogglesRow({
  label,
  items,
  on,
  onToggle,
  full = false,
}: {
  label: string;
  items: readonly { id: string; title: string }[];
  on: readonly string[];
  onToggle: (id: string) => void;
  /** No more may be turned on. */
  full?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="none"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 16, paddingVertical: 6 }}
    >
      {items.map((item) => {
        const pressed = on.includes(item.id);
        const off = full && !pressed;
        return (
          <Touchable
            key={item.id}
            accessibilityRole="togglebutton"
            accessibilityLabel={item.title}
            accessibilityState={{ checked: pressed, disabled: off }}
            disabled={off}
            feedback={pressed ? 'fade' : 'wash'}
            ringRadius={8}
            onPress={() => onToggle(item.id)}
            style={{
              minHeight: 44,
              paddingHorizontal: 14,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: pressed ? theme.colors.btn : theme.colors.line2,
              backgroundColor: pressed ? theme.colors.btn : theme.colors.sf,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: off ? 0.45 : 1,
            }}
          >
            <Text
              size={13.5}
              weight={pressed ? 600 : 500}
              color={pressed ? theme.colors.btnfg : theme.colors.ink2}
            >
              {item.title}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

function IfOneRows({
  cond,
  onChange,
  choices,
  w,
  locale,
}: {
  cond: HomeIfOneForm;
  onChange: (cond: HomeIfOneForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const reads = useMemo(() => homeEditorRooms(choices, 'read'), [choices]);
  const noteOf = useContext(RuleEventNote);
  switch (cond.if) {
    case 'value': {
      const v = cond.value ? choices.value(cond.value) : null;
      const note = noteOf(cond.value);
      return (
        <>
          <ValueChoice
            label={w.part.value}
            placeholder={w.part.pickValue}
            value={cond.value}
            rooms={reads}
            choices={choices}
            onPick={(nv) => onChange({ ...cond, value: nv.id, test: homeBlankTest(nv) })}
            w={w}
          />
          <TestRows
            value={v}
            test={cond.test}
            onChange={(test) => onChange({ ...cond, test })}
            w={w}
            locale={locale}
          />
          {note ? <Hint text={note} /> : null}
        </>
      );
    }
    case 'time':
      return (
        <>
          <TimeRow label={w.part.from} value={cond.from} onChange={(from) => onChange({ ...cond, from })} />
          <TimeRow label={w.part.until} value={cond.to} onChange={(to) => onChange({ ...cond, to })} />
          <DaysRow days={cond.days} onChange={(days) => onChange({ ...cond, days })} w={w} locale={locale} />
        </>
      );
    case 'sun':
      return (
        <Choice
          label={w.if.sun}
          value={cond.is}
          items={[
            { id: 'up', title: w.part.sunUp },
            { id: 'down', title: w.part.sunDown },
          ]}
          onPick={(is) => onChange({ ...cond, is })}
        />
      );
    case 'mode':
      return (
        <>
          <TogglesRow
            label={w.if.mode}
            items={HOME_PLACE_MODES.map((m) => ({ id: m, title: w.mode[m] }))}
            on={cond.is}
            onToggle={(m) =>
              onChange({
                ...cond,
                is: cond.is.includes(m as HomePlaceMode)
                  ? cond.is.filter((x) => x !== m)
                  : [...cond.is, m as HomePlaceMode],
              })
            }
          />
          <Choice
            label={w.people.guests}
            value={cond.guests === null ? 'any' : cond.guests ? 'yes' : 'no'}
            items={[
              { id: 'any', title: w.people.guestsAny },
              { id: 'yes', title: w.people.guestsYes },
              { id: 'no', title: w.people.guestsNo },
            ]}
            onPick={(k) => onChange({ ...cond, guests: k === 'any' ? null : k === 'yes' })}
          />
        </>
      );
    case 'presence':
      return (
        <>
          <WhoChoice who={cond.who} onPick={(who) => onChange({ ...cond, who })} choices={choices} w={w} />
          <Choice
            label=""
            spoken={w.if.presence}
            value={cond.is}
            items={[
              { id: 'home', title: w.people.isHome },
              { id: 'away', title: w.people.isAway },
            ]}
            onPick={(is) => onChange({ ...cond, is })}
          />
        </>
      );
  }
}

/** A line of text a person types, as a row: its words over the field. */
function TextRow({
  label,
  value,
  onChange,
  placeholder,
  max,
  multiline = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  max: number;
  multiline?: boolean;
}) {
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 6 }}>
      <FormField
        label={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        maxLength={max}
        multiline={multiline}
      />
    </View>
  );
}

/** A phone message: to everyone or the people picked, its title and words, and whether it is urgent. */
function NotifyRows({
  step,
  onChange,
  choices,
  w,
}: {
  step: Extract<HomeDoForm, { do: 'notify' }>;
  onChange: (step: HomeDoForm) => void;
  choices: HomeEditorChoices;
  w: EW;
}) {
  return (
    <>
      <Choice
        label={w.people.to}
        value={step.everyone ? 'everyone' : 'chosen'}
        items={[
          { id: 'everyone', title: w.people.toEveryone },
          { id: 'chosen', title: w.people.toChosen },
        ]}
        onPick={(k) => {
          const everyone = k === 'everyone';
          // Roles narrow only a message to everyone: chosen people are already exact.
          const incident = step.incident && !everyone ? { ...step.incident, roles: null } : step.incident;
          onChange({ ...step, everyone, ...(incident ? { incident } : {}) });
        }}
      />
      {step.everyone ? null : choices.people.length ? (
        <TogglesRow
          label={w.people.toChosen}
          items={choices.people.map((p) => ({ id: p.person, title: p.name }))}
          on={step.people}
          full={step.people.length >= HOME_RULE_LIMITS.notifyPeople}
          onToggle={(id) =>
            onChange({
              ...step,
              people: step.people.includes(id) ? step.people.filter((x) => x !== id) : [...step.people, id],
            })
          }
        />
      ) : (
        <Hint text={w.people.none} />
      )}
      <TextRow
        label={w.people.title}
        value={step.title}
        onChange={(title) => onChange({ ...step, title })}
        placeholder={w.people.titlePlaceholder}
        max={HOME_RULE_LIMITS.notifyTitle}
      />
      <TextRow
        label={w.people.says}
        value={step.says}
        onChange={(says) => onChange({ ...step, says })}
        placeholder={w.people.saysPlaceholder}
        max={HOME_RULE_LIMITS.notifySays}
        multiline
      />
      <TogglesRow
        label={w.people.urgent}
        items={[{ id: 'urgent', title: w.people.urgent }]}
        on={step.urgent ? ['urgent'] : []}
        onToggle={() => onChange({ ...step, urgent: !step.urgent })}
      />
      {step.urgent ? <Hint text={w.people.urgentNote} /> : null}
      <AlertRows step={step} onChange={onChange} w={w} />
    </>
  );
}

/**
 * From 2.30: whether a message is an incident alert, and its parts. Each part shows what it is, so what is kept is what
 * the person saw. Where the Home box takes no alerts it shows nothing, unless the message is one already.
 */
function AlertRows({
  step,
  onChange,
  w,
}: {
  step: Extract<HomeDoForm, { do: 'notify' }>;
  onChange: (step: HomeDoForm) => void;
  w: EW;
}) {
  const { offered, form } = useContext(RuleAlerts);
  const incident = step.incident ?? null;
  if (!offered && !incident) return null;
  const set = (patch: Partial<HomeIncidentForm>) =>
    incident && onChange({ ...step, incident: { ...incident, ...patch } });
  const alerts = form ? homeRuleAlerts(form) : [];
  const others = alerts.filter((a) => a.key !== incident?.key);
  // The alert is named by its first message's title, which may be another message's.
  const own = alerts.find((a) => a.key === incident?.key)?.title || step.title.trim() || w.alert.untitled;
  const hours = incident?.expiresInS != null && incident.expiresInS % 3600 === 0;
  const roles = ROLES.map((r) => ({ id: r, title: w.alert.role[r] }));
  return (
    <>
      <TogglesRow
        label={w.alert.make}
        items={[{ id: 'alert', title: w.alert.make }]}
        on={incident ? ['alert'] : []}
        onToggle={() =>
          onChange({
            ...step,
            incident: incident ? null : homeBlankIncident(form ?? { do: [], until: null }, step.title),
          })
        }
      />
      {incident ? null : <Hint text={w.alert.makeNote} />}
      {incident ? (
        <>
          {others.length ? (
            <Choice
              label={w.alert.which}
              value={incident.key}
              items={[
                { id: incident.key, title: own },
                ...others.map((a) => ({ id: a.key, title: a.title || w.alert.untitled })),
                { id: '', title: w.alert.newAlert },
              ]}
              onPick={(key) => set({ key: key === '' && form ? homeNewIncidentKey(form, step.title) : key })}
            />
          ) : null}
          <Choice
            label={w.alert.change}
            value={incident.change}
            items={[
              { id: 'open', title: w.alert.changes.open },
              { id: 'update', title: w.alert.changes.update },
              { id: 'resolved', title: w.alert.changes.resolved },
            ]}
            onPick={(change) => onChange({ ...step, incident: homeIncidentWithChange(incident, change) })}
          />
          <Choice
            label={w.alert.quiet}
            value={incident.quiet}
            items={[
              { id: 'respect', title: w.alert.quiets.respect },
              // Only an urgent alert comes through quiet hours; one that says so already keeps showing it.
              ...(step.urgent || incident.quiet === 'break_through'
                ? [{ id: 'break_through' as const, title: w.alert.quiets.break_through }]
                : []),
            ]}
            onPick={(quiet) => set({ quiet })}
          />
          <Hint text={w.alert.quietNote} />
          {step.everyone || incident.roles ? (
            <>
              <Choice
                label={w.alert.roles}
                value={incident.roles ? 'some' : 'all'}
                items={[
                  { id: 'all', title: w.alert.rolesAll },
                  { id: 'some', title: w.alert.rolesSome },
                ]}
                onPick={(k) => set({ roles: k === 'some' ? [...ROLES] : null })}
              />
              {incident.roles ? (
                <TogglesRow
                  label={w.alert.rolesSome}
                  items={roles}
                  on={incident.roles}
                  onToggle={(id) => {
                    const role = id as HomeIncidentForm['minRole'];
                    const now = incident.roles ?? [];
                    set({ roles: now.includes(role) ? now.filter((r) => r !== role) : [...now, role] });
                  }}
                />
              ) : null}
              {step.everyone ? null : <Hint text={w.alert.rolesNamed} />}
            </>
          ) : null}
          <Choice
            label={w.alert.minRole}
            value={incident.minRole}
            items={roles}
            onPick={(minRole) => set({ minRole })}
          />
          <Hint text={w.alert.minRoleNote} />
          {incident.change === 'resolved' && !incident.actions.length ? (
            <Hint text={w.alert.answersResolved} />
          ) : (
            <>
              <Hint text={w.alert.answersNote} />
              {incident.actions.map((a, n) => (
                <View key={a.id}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
                    <View style={{ flex: 1 }}>
                      <TextRow
                        label={w.alert.answerLabel}
                        value={a.label}
                        onChange={(label) => set({ actions: replace(incident.actions, n, { ...a, label }) })}
                        placeholder={w.alert.answerPlaceholder}
                        max={HOME_RULE_LIMITS.alertActionLabel}
                      />
                    </View>
                    <View style={{ paddingRight: 6, paddingBottom: 6 }}>
                      <IconAct
                        icon={X}
                        label={w.alert.removeAnswer}
                        onPress={() => set({ actions: incident.actions.filter((_, i) => i !== n) })}
                      />
                    </View>
                  </View>
                  <Choice
                    label={w.alert.answerWho}
                    value={a.minRole ?? 'any'}
                    items={[{ id: 'any', title: w.alert.answerAnyone }, ...roles]}
                    onPick={(k) =>
                      set({
                        actions: replace(incident.actions, n, {
                          ...a,
                          minRole: k === 'any' ? null : (k as HomeIncidentForm['minRole']),
                        }),
                      })
                    }
                  />
                </View>
              ))}
              {incident.change !== 'resolved' && incident.actions.length < HOME_RULE_LIMITS.alertActions ? (
                <View style={{ paddingHorizontal: 6, paddingVertical: 4 }}>
                  <HomeEditorButton
                    label={w.alert.addAnswer}
                    icon={Plus}
                    onPress={() =>
                      set({
                        actions: [
                          ...incident.actions,
                          {
                            id: homeNewAlertAnswerId(form ?? { do: [step], until: null }),
                            label: '',
                            minRole: null,
                          },
                        ],
                      })
                    }
                  />
                </View>
              ) : null}
            </>
          )}
          <NumberRow
            label={w.alert.expires}
            value={
              incident.expiresInS === null
                ? null
                : hours
                  ? incident.expiresInS / 3600
                  : incident.expiresInS / 60
            }
            onChange={(n) => set({ expiresInS: n === null ? null : n * (hours ? 3600 : 60) })}
          />
          <Choice
            label=""
            spoken={w.alert.expires}
            value={hours ? 'hours' : 'minutes'}
            items={[
              { id: 'minutes', title: w.part.minutes },
              { id: 'hours', title: w.alert.hours },
            ]}
            onPick={(k) => {
              const minutes = Math.max(1, Math.round((incident.expiresInS ?? 3600) / 60));
              set({
                expiresInS:
                  k === 'hours' ? Math.min(24, Math.max(1, Math.round(minutes / 60))) * 3600 : minutes * 60,
              });
            }}
          />
          <Hint text={w.alert.expiresNote} />
        </>
      ) : null}
    </>
  );
}

function DoRows({
  step,
  onChange,
  choices,
  w,
  locale,
}: {
  step: HomeDoForm;
  onChange: (step: HomeDoForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const sets = useMemo(() => homeEditorRooms(choices, 'set'), [choices]);
  switch (step.do) {
    case 'set': {
      const id = step.device && step.control ? `${step.device}.${step.control}` : null;
      return (
        <>
          <ValueChoice
            label={w.part.device}
            placeholder={w.part.pickDevice}
            value={id}
            rooms={sets}
            choices={choices}
            onPick={(nv) =>
              onChange({ do: 'set', device: nv.device, control: nv.word, value: homeDefaultSetValue(nv) })
            }
            w={w}
          />
          <SetValueRows
            value={id ? choices.value(id) : null}
            set={step.value}
            onChange={(value) => onChange({ ...step, value })}
            w={w}
            locale={locale}
          />
        </>
      );
    }
    case 'scene': {
      if (!choices.scenes.length) return <Hint text={w.part.noScenes} />;
      const shown = choices.scenes.find((s) => s.scene === step.scene)?.name ?? w.part.pickScene;
      return (
        <PickerRow
          label={w.part.scene}
          value={shown}
          spoken={`${w.part.scene}: ${shown}`}
          menu={menu(
            [choices.scenes.map((s) => ({ id: s.scene, title: s.name, checked: s.scene === step.scene }))],
            w.part.scene,
          )}
          onPick={(scene) => onChange({ do: 'scene', scene })}
          last
        />
      );
    }
    case 'wait': {
      const minutes = step.seconds !== null && step.seconds % 60 === 0;
      return (
        <>
          <NumberRow
            label={w.part.wait}
            value={step.seconds === null ? null : minutes ? step.seconds / 60 : step.seconds}
            onChange={(n) => onChange({ do: 'wait', seconds: n === null ? null : minutes ? n * 60 : n })}
          />
          <Choice
            label=""
            spoken={w.part.wait}
            value={minutes ? 'minutes' : 'seconds'}
            items={[
              { id: 'seconds', title: w.part.seconds },
              { id: 'minutes', title: w.part.minutes },
            ]}
            onPick={(k) => {
              const n = step.seconds ?? 0;
              onChange({ do: 'wait', seconds: k === 'minutes' ? Math.max(1, Math.round(n / 60)) * 60 : n });
            }}
          />
        </>
      );
    }
    case 'mode':
      return (
        <ModeChoice
          label={w.people.modeTo}
          value={step.to}
          onPick={(to) => onChange({ ...step, to })}
          w={w}
        />
      );
    case 'notify':
      return <NotifyRows step={step} onChange={onChange} choices={choices} w={w} />;
  }
}

/** The kinds each part offers on this Home box: 2.1's, and from 2.8 its mode, presence and messages. */
export function useRuleKinds(): HomeRuleKinds {
  const minor = useHomeRulesHere()?.minor ?? 1;
  return useMemo(() => homeRuleKinds(minor), [minor]);
}

/* Parts and cards ---------------------------------------------------------------------------------------------- */

/** One part: its kind as the first row with moving and removing beside it, its fields, what keeps it unchecked. */
export function Part<K extends string>({
  first,
  kinds,
  kind,
  kindWords,
  onKind,
  children,
  problems,
  onRemove,
  onUp,
  onDown,
  w,
}: {
  first: boolean;
  kinds: readonly K[];
  kind: K;
  kindWords: Record<K, string>;
  onKind: (kind: K) => void;
  children: ReactNode;
  problems: readonly HomeFormProblem[];
  onRemove?: (() => void) | undefined;
  onUp?: (() => void) | undefined;
  onDown?: (() => void) | undefined;
  w: EW;
}) {
  const theme = useTheme();
  return (
    <View
      style={{ borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.line, paddingVertical: 4 }}
      testID={`home-rule-part-${kind}`}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Choice
            label={w.rule.kind}
            value={kind}
            items={kinds.map((k) => ({ id: k, title: kindWords[k] }))}
            onPick={onKind}
          />
        </View>
        {onUp ? <IconAct icon={ArrowUp} label={w.rule.up} onPress={onUp} /> : null}
        {onDown ? <IconAct icon={ArrowDown} label={w.rule.down} onPress={onDown} /> : null}
        {onRemove ? <IconAct icon={X} label={w.rule.remove} onPress={onRemove} /> : null}
        <View style={{ width: 6 }} />
      </View>
      {children}
      <Problems problems={problems} w={w} />
    </View>
  );
}

export function PartCard({
  title,
  sub,
  children,
  add,
  addLabel,
}: {
  title: string;
  sub: string;
  children: ReactNode;
  add?: (() => void) | null;
  addLabel?: string;
}) {
  const theme = useTheme();
  return (
    <HomeCard>
      <HomeCardHead title={title} sub={sub} />
      <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>{children}</View>
      {add && addLabel ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
            paddingHorizontal: 6,
            paddingVertical: 4,
          }}
        >
          <HomeEditorButton label={addLabel} icon={Plus} onPress={add} />
        </View>
      ) : null}
    </HomeCard>
  );
}

const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};
export const replace = <T,>(list: readonly T[], at: number, item: T): T[] =>
  list.map((x, i) => (i === at ? item : x));

export function Steps({
  steps,
  onChange,
  at,
  problems,
  choices,
  w,
  locale,
  firstHasLine = false,
}: {
  steps: HomeDoForm[];
  onChange: (steps: HomeDoForm[]) => void;
  at: string;
  problems: readonly HomeFormProblem[];
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
  firstHasLine?: boolean;
}) {
  const kinds = useRuleKinds();
  return (
    <>
      {steps.map((step, i) => (
        <Part
          // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id of its own; its place is what it is.
          key={i}
          first={i === 0 && !firstHasLine}
          kinds={kinds.do}
          kind={step.do}
          kindWords={w.do}
          onKind={(k) => onChange(replace(steps, i, homeBlankDo(k)))}
          problems={homeFormProblemsAt(problems, `${at}.${i}`)}
          onRemove={steps.length > 1 ? () => onChange(steps.filter((_, n) => n !== i)) : undefined}
          onUp={i > 0 ? () => onChange(move(steps, i, i - 1)) : undefined}
          onDown={i < steps.length - 1 ? () => onChange(move(steps, i, i + 1)) : undefined}
          w={w}
        >
          <DoRows
            step={step}
            onChange={(s) => onChange(replace(steps, i, s))}
            choices={choices}
            w={w}
            locale={locale}
          />
        </Part>
      ))}
    </>
  );
}

export function IfPart({
  first,
  cond,
  onChange,
  onRemove,
  problems,
  choices,
  w,
  locale,
}: {
  first: boolean;
  cond: HomeIfForm;
  onChange: (cond: HomeIfForm) => void;
  onRemove: () => void;
  problems: readonly HomeFormProblem[];
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const kinds = useRuleKinds();
  const theme = useTheme();
  return (
    <Part
      first={first}
      kinds={kinds.if}
      kind={cond.if}
      kindWords={w.if}
      onKind={(k) => onChange(homeBlankIf(k))}
      problems={cond.if === 'any' ? problems.filter((p) => !p.at.includes('.of.')) : problems}
      onRemove={onRemove}
      w={w}
    >
      {cond.if === 'any' ? (
        <View style={{ marginLeft: 16, borderLeftWidth: 2, borderLeftColor: theme.colors.line }}>
          <Hint text={w.if.anySub} />
          {cond.of.map((one, n) => (
            <Part
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
              key={n}
              first={false}
              kinds={kinds.ifOne}
              kind={one.if}
              kindWords={w.if}
              onKind={(k) => onChange({ if: 'any', of: replace(cond.of, n, homeBlankIfOne(k)) })}
              problems={problems.filter((p) => p.at.endsWith(`.of.${n}`))}
              onRemove={
                cond.of.length > 2
                  ? () => onChange({ if: 'any', of: cond.of.filter((_, i) => i !== n) })
                  : undefined
              }
              w={w}
            >
              <IfOneRows
                cond={one}
                onChange={(next) => onChange({ if: 'any', of: replace(cond.of, n, next) })}
                choices={choices}
                w={w}
                locale={locale}
              />
            </Part>
          ))}
          {cond.of.length < HOME_RULE_LIMITS.anyOf ? (
            <View style={{ paddingHorizontal: 6 }}>
              <HomeEditorButton
                label={w.rule.addAny}
                icon={Plus}
                onPress={() => onChange({ if: 'any', of: [...cond.of, homeBlankIfOne('value')] })}
              />
            </View>
          ) : null}
        </View>
      ) : (
        <IfOneRows cond={cond} onChange={onChange} choices={choices} w={w} locale={locale} />
      )}
    </Part>
  );
}

/* The preview -------------------------------------------------------------------------------------------------- */

export function Preview<D extends { says: string }>({
  draft,
  waiting,
  sets: setsOf,
  extra,
  note,
  choices,
  w,
}: {
  draft: HomeDraftState<D>;
  waiting: boolean;
  /** What it sets, by name. */
  sets: (draft: D) => string[];
  extra?: (draft: D) => string[];
  note: string;
  choices: HomeEditorChoices;
  w: EW;
}) {
  const theme = useTheme();
  const shown = draft.state === 'ready' || draft.state === 'checking' ? draft.draft : null;
  const sets = shown ? setsOf(shown) : [];
  const more = shown && extra ? extra(shown) : [];
  return (
    <HomeCard>
      <HomeCardHead title={w.preview.title} sub={w.preview.sub} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }} accessibilityLiveRegion="polite">
        {waiting ? (
          <Text size={14} lh={1.5} color={theme.colors.mut}>
            {w.preview.fill}
          </Text>
        ) : draft.state === 'refused' ? (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TriangleAlert
              size={16}
              color={theme.colors.warnText}
              strokeWidth={1.75}
              style={{ marginTop: 2 }}
            />
            <Text size={14} lh={1.5} color={theme.colors.warnText} style={{ flex: 1 }}>
              {homeDraftRefusal(draft.error, choices, w)}
            </Text>
          </View>
        ) : shown ? (
          <>
            <Text
              size={17}
              lh={1.5}
              color={draft.state === 'checking' ? theme.colors.mut : theme.colors.ink}
              testID="home-rule-says"
            >
              {shown.says}
            </Text>
            {sets.length ? <Listed title={w.preview.sets} items={sets} /> : null}
            {more.length ? <Listed title={w.preview.takesOver} items={more} /> : null}
            <Text size={13} lh={1.45} color={theme.colors.mut}>
              {note}
            </Text>
          </>
        ) : (
          <Text size={14} color={theme.colors.mut}>
            {w.preview.checking}
          </Text>
        )}
      </View>
    </HomeCard>
  );
}

function Listed({ title, items }: { title: string; items: string[] }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 3 }}>
      <Text size={10.5} weight={500} mono tracking={0.06} color={theme.colors.mut}>
        {title.toUpperCase()}
      </Text>
      {items.map((s) => (
        <Text key={s} size={14} color={theme.colors.ink2}>
          {s}
        </Text>
      ))}
    </View>
  );
}

/** Save across the page, Cancel beside it; what went wrong over them. */
export function SaveBar({
  ready,
  saving,
  failed,
  onSave,
  onCancel,
  w,
}: {
  ready: boolean;
  saving: boolean;
  failed: string | null;
  onSave: () => void;
  onCancel: () => void;
  w: EW;
}) {
  const theme = useTheme();
  const off = !ready || saving;
  return (
    <View style={{ gap: 8 }}>
      {failed ? (
        <Text size={13.5} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {failed}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={saving ? w.save.saving : w.save.save}
          accessibilityState={{ disabled: off, busy: saving }}
          disabled={off}
          feedback="fade"
          ringRadius={10}
          onPress={onSave}
          testID="home-editor-save"
          style={{
            flex: 1,
            minHeight: 44,
            borderRadius: 10,
            backgroundColor: theme.colors.btn,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: off ? 0.45 : 1,
          }}
        >
          <Text size={14.5} weight={600} color={theme.colors.btnfg}>
            {saving ? w.save.saving : w.save.save}
          </Text>
        </Touchable>
        <HomeSmallButton label={w.save.cancel} onPress={onCancel} />
      </View>
    </View>
  );
}

/** The page's frame: back, the scrolling column, its title. */
export function EditorPage({
  back,
  onBack,
  title,
  kicker,
  children,
}: {
  back: string;
  onBack: () => void;
  title: string;
  kicker?: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  return (
    <Screen>
      <BackBar label={back} onPress={onBack} />
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: 28 + bottomRoom,
          gap: 16,
        }}
      >
        <View style={{ gap: 4 }}>
          {kicker ? (
            <Text size={13} color={theme.colors.mut}>
              {kicker}
            </Text>
          ) : null}
          <Text size={24} weight={700} lh={1.15} tracking={-0.02} accessibilityRole="header">
            {title}
          </Text>
        </View>
        {children}
      </ScrollView>
    </Screen>
  );
}

export function Notice({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <HomeCard>
      <Text size={14} lh={1.5} color={theme.colors.mut} style={{ padding: 16 }}>
        {text}
      </Text>
    </HomeCard>
  );
}
