/**
 * Making and changing a Home box's automations and scenes on the phone, without the assistant (Home API 2.1;
 * docs/decisions/home.md HOM-185, HOM-186). An automation is edited on its own page: a name, When, Only if, Do and an
 * optional Undo later, each part as rows of choices (the app's menu, values grouped by room) and number fields, while
 * the Home box reads the form as it changes (`rules.draft`) and answers its sentence and what it would set, or why it
 * can't. Save confirms that draft. A scene is edited on a page of its own from a room's Scenes card. The form, its
 * checks and the words are `@whombat/client/home-box`'s, shared with the web; only owners and admins of a Home box at
 * 2.1 reach either page.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  formatHomeStateWord,
  HOME_DO_KINDS,
  HOME_IF_KINDS,
  HOME_IF_ONE_KINDS,
  HOME_RULE_LIMITS,
  HOME_WHEN_KINDS,
  type HomeControlValue,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeIfForm,
  type HomeIfOneForm,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  type HomeSceneForm,
  type HomeSceneRow,
  type HomeSceneSetForm,
  type HomeTestForm,
  type HomeTestKey,
  type HomeWeekday,
  type HomeWhenForm,
  homeBlankDo,
  homeBlankIf,
  homeBlankIfOne,
  homeBlankTest,
  homeBlankWhen,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeDraftSetNames,
  homeEditorRooms,
  homeFormProblemsAt,
  homeFormProblemText,
  homeNewRuleForm,
  homeRangeText,
  homeRuleEditorWords,
  homeRuleFormOf,
  homeRuleInput,
  homeSceneFormOf,
  homeSceneInput,
  homeSceneSetsNow,
  homeStatesOf,
  homeTestChoices,
  homeTestKey,
  homeTestOfKey,
  homeValueLabel,
  homeWeekdays,
} from '@whombat/client/home-box';
import { homeAppError } from '@whombat/client/home-box-app';
import {
  type HomeDraftState,
  useHomeDraft,
  useHomeRule,
  useHomeRuleSave,
  useHomeSceneDelete,
  useHomeSceneSave,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo, useState } from 'react';
import { Alert, ScrollView, TextInput, View } from 'react-native';
import { homeFill } from '../../data/homeSection';
import type { NativeMenuItem, NativeMenuSpec } from '../../data/nativeMenu';
import { useI18n } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { ClockField } from '../../ui/ClockField';
import { FormField } from '../../ui/formField';
import { BackBar, Screen } from '../../ui/headers';
import { ArrowDown, ArrowUp, type LucideIcon, Plus, TriangleAlert, X } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { HOME_SIDE, HomeCard, HomeCardHead, HomeReading, HomeSmallButton } from './parts';
import { HomeEditorButton } from './rules';
import { useHomeEditorChoices, useHomeRulesHere } from './rulesHere';

type EW = HomeRuleEditorWords;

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
function ValueChoice({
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
  const known = value ? choices.value(value) : null;
  const shown = known ? homeValueLabel(known) : placeholder;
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
        style={{ flexDirection: 'row', gap: 4 }}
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
                flex: 1,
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

function Hint({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
      {text}
    </Text>
  );
}

function Problems({ problems, w }: { problems: readonly HomeFormProblem[]; w: EW }) {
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

function IconAct({ icon: Icon, label, onPress }: { icon: LucideIcon; label: string; onPress: () => void }) {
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
  const unit =
    value.range?.kind === 'number'
      ? value.range.unit
      : value.reading?.kind === 'number'
        ? value.reading.unit
        : null;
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
          items={homeStatesOf(value).map((s) => ({ id: s, title: formatHomeStateWord(s, locale) }))}
          onPick={(s) => onChange({ is: 'state', states: [s] })}
        />
      ) : null}
    </>
  );
}

/** A value to set within its own range: on or off, open or closed, a number, or a state. */
function SetValueRows({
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
  if (!range) return null;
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
        items={range.states.map((s) => ({ id: s, title: formatHomeStateWord(s, locale) }))}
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

function WhenRows({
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
  const reads = useMemo(() => homeEditorRooms(choices, 'read'), [choices]);
  switch (when.on) {
    case 'value': {
      const v = when.value ? choices.value(when.value) : null;
      return (
        <>
          <ValueChoice
            label={w.part.value}
            placeholder={w.part.pickValue}
            value={when.value}
            rooms={reads}
            choices={choices}
            onPick={(nv) => onChange({ ...when, value: nv.id, test: homeBlankTest(nv) })}
            w={w}
          />
          <TestRows
            value={v}
            test={when.test}
            onChange={(test) => onChange({ ...when, test })}
            w={w}
            locale={locale}
          />
          {v ? (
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
  }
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
  switch (cond.if) {
    case 'value': {
      const v = cond.value ? choices.value(cond.value) : null;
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
  }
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
  }
}

/* Parts and cards ---------------------------------------------------------------------------------------------- */

/** One part: its kind as the first row with moving and removing beside it, its fields, what keeps it unchecked. */
function Part<K extends string>({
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

function PartCard({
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
const replace = <T,>(list: readonly T[], at: number, item: T): T[] =>
  list.map((x, i) => (i === at ? item : x));

function Steps({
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
  return (
    <>
      {steps.map((step, i) => (
        <Part
          // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id of its own; its place is what it is.
          key={i}
          first={i === 0 && !firstHasLine}
          kinds={HOME_DO_KINDS}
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

function IfPart({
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
  const theme = useTheme();
  return (
    <Part
      first={first}
      kinds={HOME_IF_KINDS}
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
              kinds={HOME_IF_ONE_KINDS}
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

function Preview<D extends { says: string }>({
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
function SaveBar({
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
function EditorPage({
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

function Notice({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <HomeCard>
      <Text size={14} lh={1.5} color={theme.colors.mut} style={{ padding: 16 }}>
        {text}
      </Text>
    </HomeCard>
  );
}

/* The automation page ------------------------------------------------------------------------------------------ */

type RuleProps = NativeStackScreenProps<RootStackParamList, 'HomeRuleEdit'>;

export function HomeRuleEditScreen({ navigation, route }: RuleProps) {
  const { rawLocale } = useI18n();
  const w = homeRuleEditorWords(rawLocale);
  const here = useHomeHere();
  useHomeLive(here);
  const rules = useHomeRulesHere();
  const rule = route.params?.rule ?? null;
  const detail = useHomeRule(rules?.app ?? null, rule, !!rules && rule !== null);
  const choices = useHomeEditorChoices(rules);
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  const d = rule ? (detail.data ?? null) : null;
  const back = route.params?.back ?? (d ? d.name : w.rule.back);
  const title = d ? homeFill(w.rule.editTitle, { name: d.name }) : w.rule.newTitle;
  const page = (children: ReactNode) => (
    <EditorPage back={back} onBack={goBack} title={title}>
      {children}
    </EditorPage>
  );
  if (rules && !rules.may) return page(<Notice text={w.refused.notAllowed} />);
  if (rule && detail.isError) return page(<Notice text={w.refused.rule} />);
  if (!rules || !choices || (rule && !d))
    return page(<HomeReading failed={false} onRetry={() => void detail.refetch()} />);
  const form = d ? homeRuleFormOf(d) : homeNewRuleForm();
  if (!form) return page(<Notice text={w.rule.program} />);
  return page(
    <RuleForm
      key={d?.changed.at ?? 'new'}
      initial={form}
      rule={rule}
      choices={choices}
      locale={rawLocale}
      w={w}
      onCancel={goBack}
      onSaved={(saved) =>
        rule
          ? goBack()
          : navigation.replace('HomeRule', {
              rule: saved,
              ...(route.params?.back !== undefined && { back: route.params.back }),
              ...(route.params?.homeBox !== undefined && { homeBox: route.params.homeBox }),
            })
      }
    />,
  );
}

function RuleForm({
  initial,
  rule,
  choices,
  locale,
  w,
  onCancel,
  onSaved,
}: {
  initial: HomeRuleForm;
  rule: string | null;
  choices: HomeEditorChoices;
  locale: string | null;
  w: EW;
  onCancel: () => void;
  onSaved: (rule: string) => void;
}) {
  const r = useHomeRulesHere();
  const [form, setForm] = useState(initial);
  const [named, setNamed] = useState(initial.name.trim().length > 0);
  const [failed, setFailed] = useState<string | null>(null);
  const result = homeRuleInput(form, { rule, choices });
  const draft = useHomeDraft(r?.app ?? null, 'rules.draft', result.ok ? result.input : null);
  const save = useHomeRuleSave(r?.app ?? null);
  const problems = result.ok ? [] : result.problems;
  // The name asks only once the person has typed one or everything else is filled in.
  const shown = named ? problems : problems.filter((p) => p.at !== 'name' || problems.length === 1);
  const set = (patch: Partial<HomeRuleForm>) => setForm((f) => ({ ...f, ...patch }));
  const ready = draft.state === 'ready' ? draft.draft : null;
  const until = form.until;
  return (
    <>
      <FormField
        label={w.rule.name}
        value={form.name}
        onChangeText={(name) => {
          setNamed(true);
          set({ name });
        }}
        placeholder={w.rule.namePlaceholder}
        maxLength={80}
        error={named && homeFormProblemsAt(shown, 'name')[0] ? w.problem.name : null}
        testID="home-rule-name"
      />
      <PartCard
        title={w.rule.when}
        sub={w.rule.whenSub}
        add={
          form.when.length < HOME_RULE_LIMITS.when
            ? () => set({ when: [...form.when, homeBlankWhen('time')] })
            : null
        }
        addLabel={w.rule.addWhen}
      >
        {form.when.map((when, i) => (
          <Part
            // biome-ignore lint/suspicious/noArrayIndexKey: a start has no id of its own.
            key={i}
            first={i === 0}
            kinds={HOME_WHEN_KINDS}
            kind={when.on}
            kindWords={w.when}
            onKind={(k) => set({ when: replace(form.when, i, homeBlankWhen(k)) })}
            problems={homeFormProblemsAt(shown, `when.${i}`)}
            onRemove={
              form.when.length > 1 ? () => set({ when: form.when.filter((_, n) => n !== i) }) : undefined
            }
            w={w}
          >
            <WhenRows
              when={when}
              onChange={(next) => set({ when: replace(form.when, i, next) })}
              choices={choices}
              w={w}
              locale={locale}
            />
          </Part>
        ))}
      </PartCard>
      <PartCard
        title={w.rule.onlyIf}
        sub={w.rule.onlyIfSub}
        add={
          form.onlyIf.length < HOME_RULE_LIMITS.onlyIf
            ? () => set({ onlyIf: [...form.onlyIf, homeBlankIf('value')] })
            : null
        }
        addLabel={w.rule.addIf}
      >
        {form.onlyIf.length === 0 ? <Hint text={w.rule.onlyIfNone} /> : null}
        {form.onlyIf.map((cond, i) => (
          <IfPart
            // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
            key={i}
            first={i === 0}
            cond={cond}
            onChange={(next) => set({ onlyIf: replace(form.onlyIf, i, next) })}
            onRemove={() => set({ onlyIf: form.onlyIf.filter((_, n) => n !== i) })}
            problems={homeFormProblemsAt(shown, `onlyIf.${i}`)}
            choices={choices}
            w={w}
            locale={locale}
          />
        ))}
      </PartCard>
      <PartCard
        title={w.rule.do}
        sub={w.rule.doSub}
        add={
          form.do.length < HOME_RULE_LIMITS.do ? () => set({ do: [...form.do, homeBlankDo('set')] }) : null
        }
        addLabel={w.rule.addDo}
      >
        <Steps
          steps={form.do}
          onChange={(steps) => set({ do: steps })}
          at="do"
          problems={shown}
          choices={choices}
          w={w}
          locale={locale}
        />
      </PartCard>
      <PartCard
        title={w.rule.until}
        sub={w.rule.untilSub}
        add={
          until
            ? until.do.length < HOME_RULE_LIMITS.do
              ? () => set({ until: { ...until, do: [...until.do, homeBlankDo('set')] } })
              : null
            : () => set({ until: { when: homeBlankWhen('value'), do: [homeBlankDo('set')] } })
        }
        addLabel={until ? w.rule.addDo : w.rule.addUntil}
      >
        {until ? (
          <>
            <Part
              first
              kinds={HOME_WHEN_KINDS}
              kind={until.when.on}
              kindWords={w.when}
              onKind={(k) => set({ until: { ...until, when: homeBlankWhen(k) } })}
              problems={homeFormProblemsAt(shown, 'until.when')}
              onRemove={() => set({ until: null })}
              w={w}
            >
              <WhenRows
                when={until.when}
                onChange={(next) => set({ until: { ...until, when: next } })}
                choices={choices}
                w={w}
                locale={locale}
              />
            </Part>
            <Steps
              steps={until.do}
              onChange={(steps) => set({ until: { ...until, do: steps } })}
              at="until.do"
              problems={shown}
              choices={choices}
              w={w}
              locale={locale}
              firstHasLine
            />
          </>
        ) : (
          <Hint text={w.rule.untilNone} />
        )}
      </PartCard>
      <Preview
        draft={draft}
        waiting={!result.ok}
        sets={(dr) => homeDraftSetNames(dr.sets, choices)}
        extra={(dr) => dr.takesOver.map((t) => t.name)}
        note={rule ? w.preview.changeNote : w.preview.newNote}
        choices={choices}
        w={w}
      />
      <SaveBar
        ready={!!ready}
        saving={save.isPending}
        failed={failed}
        onCancel={onCancel}
        onSave={() => {
          if (!ready) return;
          setFailed(null);
          save.mutate(ready.draft, {
            onSuccess: (saved) => onSaved(saved.rule),
            onError: (err) => {
              const e = homeAppError(err);
              setFailed(e ? homeDraftRefusal(e, choices, w) : w.save.failed);
            },
          });
        }}
        w={w}
      />
    </>
  );
}

/* The scene page ----------------------------------------------------------------------------------------------- */

type SceneProps = NativeStackScreenProps<RootStackParamList, 'HomeSceneEdit'>;

export function HomeSceneEditScreen({ navigation, route }: SceneProps) {
  const { rawLocale } = useI18n();
  const w = homeRuleEditorWords(rawLocale);
  const here = useHomeHere();
  useHomeLive(here);
  const rules = useHomeRulesHere();
  const { room, roomName } = route.params;
  const sceneId = route.params.scene ?? null;
  const scenes = useHomeScenes(rules?.app ?? null, room, !!rules && sceneId !== null);
  const choices = useHomeEditorChoices(rules);
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  const scene = sceneId ? (scenes.data?.find((s) => s.scene === sceneId) ?? null) : null;
  const title = scene ? homeFill(w.scene.editTitle, { name: scene.name }) : w.scene.newTitle;
  const kicker = room ? homeFill(w.scene.room, { room: roomName ?? '' }) : w.scene.home;
  const page = (children: ReactNode) => (
    <EditorPage back={route.params.back ?? kicker} onBack={goBack} title={title} kicker={kicker}>
      {children}
    </EditorPage>
  );
  if (rules && !rules.may) return page(<Notice text={w.refused.notAllowed} />);
  if (sceneId && scenes.data && !scene) return page(<Notice text={w.refused.scene} />);
  if (!rules || !choices || (sceneId && !scene))
    return page(<HomeReading failed={scenes.isError} onRetry={() => void scenes.refetch()} />);
  return page(
    <SceneForm
      key={scene?.scene ?? 'new'}
      scene={scene}
      room={room}
      choices={choices}
      locale={rawLocale}
      w={w}
      onDone={goBack}
    />,
  );
}

function SceneForm({
  scene,
  room,
  choices,
  locale,
  w,
  onDone,
}: {
  scene: HomeSceneRow | null;
  room: string | null;
  choices: HomeEditorChoices;
  locale: string | null;
  w: EW;
  onDone: () => void;
}) {
  const theme = useTheme();
  const r = useHomeRulesHere();
  const [form, setForm] = useState<HomeSceneForm>(() => homeSceneFormOf(scene, room));
  const [failed, setFailed] = useState<string | null>(null);
  const result = homeSceneInput(form, { scene: scene?.scene ?? null, choices });
  const draft = useHomeDraft(r?.app ?? null, 'scenes.draft', result.ok ? result.input : null);
  const save = useHomeSceneSave(r?.app ?? null);
  const remove = useHomeSceneDelete(r?.app ?? null);
  const sets = useMemo(() => {
    const all = homeEditorRooms(choices, 'set');
    return room === null ? all : all.filter((g) => g.id === room);
  }, [choices, room]);
  const problems = result.ok ? [] : result.problems;
  const ready = draft.state === 'ready' ? draft.draft : null;
  const setAt = (i: number, next: HomeSceneSetForm) =>
    setForm((f) => ({ ...f, sets: replace(f.sets, i, next) }));
  const askDelete = () => {
    if (!scene) return;
    const ask = scene.usedBy.length
      ? w.scene.deleteAskUsed(scene.usedBy.length, { name: scene.name })
      : homeFill(w.scene.deleteAsk, { name: scene.name });
    Alert.alert(ask, undefined, [
      { text: w.save.cancel, style: 'cancel' },
      {
        text: w.scene.deleteYes,
        style: 'destructive',
        onPress: () => {
          setFailed(null);
          remove.mutate(scene.scene, { onSuccess: onDone, onError: () => setFailed(w.scene.deleteFailed) });
        },
      },
    ]);
  };
  return (
    <>
      <FormField
        label={w.scene.name}
        value={form.name}
        onChangeText={(name) => setForm((f) => ({ ...f, name }))}
        placeholder={w.scene.namePlaceholder}
        maxLength={80}
        testID="home-scene-name"
      />
      <HomeCard>
        <HomeCardHead title={w.scene.sets} sub={w.scene.setsSub} />
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          {form.sets.length === 0 ? <Hint text={w.scene.none} /> : null}
          {form.sets.map((s, i) => {
            const id = s.device && s.control ? `${s.device}.${s.control}` : null;
            return (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: a value set has no id until it is chosen.
                key={i}
                style={{
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                  paddingVertical: 4,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <ValueChoice
                      label={w.part.device}
                      placeholder={w.part.pickDevice}
                      value={id}
                      rooms={sets}
                      choices={choices}
                      onPick={(nv) =>
                        setAt(i, { device: nv.device, control: nv.word, value: homeDefaultSetValue(nv) })
                      }
                      w={w}
                    />
                  </View>
                  <IconAct
                    icon={X}
                    label={w.rule.remove}
                    onPress={() => setForm((f) => ({ ...f, sets: f.sets.filter((_, n) => n !== i) }))}
                  />
                  <View style={{ width: 6 }} />
                </View>
                <SetValueRows
                  value={id ? choices.value(id) : null}
                  set={s.value}
                  onChange={(value) => setAt(i, { ...s, value })}
                  w={w}
                  locale={locale}
                />
                <Problems problems={homeFormProblemsAt(problems, `sets.${i}`)} w={w} />
              </View>
            );
          })}
        </View>
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
            paddingHorizontal: 6,
            paddingVertical: 4,
            flexDirection: 'row',
            flexWrap: 'wrap',
            columnGap: 4,
          }}
        >
          {form.sets.length < HOME_RULE_LIMITS.sets ? (
            <HomeEditorButton
              label={w.scene.add}
              icon={Plus}
              onPress={() =>
                setForm((f) => ({ ...f, sets: [...f.sets, { device: null, control: null, value: null }] }))
              }
            />
          ) : null}
          <HomeEditorButton
            label={room ? w.scene.useNow : w.scene.useNowHome}
            onPress={() => setForm((f) => ({ ...f, sets: homeSceneSetsNow(choices, room) }))}
          />
        </View>
      </HomeCard>
      {result.ok ? (
        <Preview
          draft={draft}
          waiting={false}
          sets={() => []}
          note={w.preview.sceneNote}
          choices={choices}
          w={w}
        />
      ) : null}
      <SaveBar
        ready={!!ready}
        saving={save.isPending}
        failed={failed}
        onCancel={onDone}
        onSave={() => {
          if (!ready) return;
          setFailed(null);
          save.mutate(ready.draft, {
            onSuccess: onDone,
            onError: (err) => {
              const e = homeAppError(err);
              setFailed(e ? homeDraftRefusal(e, choices, w) : w.save.failed);
            },
          });
        }}
        w={w}
      />
      {scene ? (
        <View style={{ alignItems: 'flex-start' }}>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={w.scene.delete}
            disabled={remove.isPending}
            feedback="wash"
            ringRadius={10}
            onPress={askDelete}
            style={{ minHeight: 44, paddingHorizontal: 4, borderRadius: 10, justifyContent: 'center' }}
          >
            <Text size={14} weight={600} color={theme.colors.bad}>
              {w.scene.delete}
            </Text>
          </Touchable>
        </View>
      ) : null}
    </>
  );
}
