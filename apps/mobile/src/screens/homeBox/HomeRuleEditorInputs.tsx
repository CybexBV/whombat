/** Shared input rows and field contexts for the phone's automation and scene editors. */
import {
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeEditorRoom,
  type HomeEditorValue,
  type HomeFormProblem,
  type HomeIfOneForm,
  type HomeLightOptions,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  type HomeSetForm,
  type HomeWeekday,
  homeDefaultFadeMs,
  homeDefaultFloor,
  homeFadeBounds,
  homeFadeMsOf,
  homeFadeOffered,
  homeFadeText,
  homeFloorOffered,
  homeFormProblemText,
  homeLightingSpoken,
  homeMonths,
  homeValueLabel,
  homeValueLabelOf,
  homeWeekdays,
  homeWholeDay,
  NO_LIGHT_OPTIONS,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import { createContext, useContext, useState } from 'react';
import { View } from 'react-native';
import type { NativeMenuItem, NativeMenuSpec } from '../../data/nativeMenu';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { ClockField } from '../../ui/ClockField';
import { type LucideIcon, Plus, X } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Touchable } from '../../ui/Touchable';
import { HomeEditorButton } from './rules';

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

/**
 * What the Home box takes of seasons, whole days, fades and lowest levels (2.32): its minor, and what each light takes
 * now. The scene editor and an editor without them offer none, and keep what a rule has.
 */
export const RuleLighting = createContext<{ minor: number; lights: HomeLightOptions }>({
  minor: 0,
  lights: NO_LIGHT_OPTIONS,
});

/* Pieces ------------------------------------------------------------------------------------------------------- */

export const menu = (sections: NativeMenuItem[][], title: string | null = null): NativeMenuSpec => ({
  title,
  reactions: null,
  more: null,
  sections: sections.filter((s) => s.length > 0),
});

/** A choice of a fixed few, as a row opening the app's menu. */
export function Choice<K extends string>({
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
export function NumberRow({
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
export function TimeRow({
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
export function DaysRow({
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

/**
 * Which months (2.32): none pressed is every month. Twelve toggles that wrap, each 44 tall, read by their whole name.
 * Adding a month is only offered where the Home box takes seasons; a month the rule has can always be taken away.
 */
function MonthsRow({
  months,
  onChange,
  offered,
  w,
  locale,
}: {
  months: number[];
  onChange: (months: number[]) => void;
  offered: boolean;
  w: EW;
  locale: string | null;
}) {
  const theme = useTheme();
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 6, gap: 6 }}>
      <Text size={15.5} weight={500}>
        {w.lighting.months}
      </Text>
      <View
        accessibilityRole="none"
        accessibilityLabel={w.lighting.months}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}
      >
        {homeMonths(locale).map((m) => {
          const on = months.includes(m.month);
          const off = !on && !offered;
          return (
            <Touchable
              key={m.month}
              accessibilityRole="togglebutton"
              accessibilityLabel={m.long}
              accessibilityState={{ checked: on, disabled: off }}
              disabled={off}
              feedback={on ? 'fade' : 'wash'}
              ringRadius={8}
              onPress={() =>
                onChange(
                  on ? months.filter((x) => x !== m.month) : [...months, m.month].sort((a, b) => a - b),
                )
              }
              style={{
                flexGrow: 1,
                flexBasis: 48,
                minWidth: 48,
                minHeight: 44,
                paddingHorizontal: 4,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: on ? theme.colors.btn : theme.colors.line2,
                backgroundColor: on ? theme.colors.btn : theme.colors.sf,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: off ? 0.45 : 1,
              }}
            >
              <Text size={12.5} weight={on ? 600 : 500} color={on ? theme.colors.btnfg : theme.colors.ink2}>
                {m.short}
              </Text>
            </Touchable>
          );
        })}
      </View>
      {months.length === 0 ? (
        <Text size={12.5} color={theme.colors.mut}>
          {w.lighting.monthsNote}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A time window: two times, or from 2.32 the whole day; its days; and from 2.32 the months it holds in. A Home box
 * before 2.32 is offered neither, but a window that has them shows them, so nothing is hidden or lost.
 */
export function TimeIfRows({
  cond,
  onChange,
  w,
  locale,
}: {
  cond: Extract<HomeIfOneForm, { if: 'time' }>;
  onChange: (cond: HomeIfOneForm) => void;
  w: EW;
  locale: string | null;
}) {
  const { minor } = useContext(RuleLighting);
  const months = cond.months ?? [];
  const wholeDay = homeWholeDay(cond);
  const offered = homeLightingSpoken(minor);
  return (
    <>
      {offered || wholeDay ? (
        <TogglesRow
          label={w.lighting.wholeDay}
          items={[{ id: 'whole', title: w.lighting.wholeDay }]}
          on={wholeDay ? ['whole'] : []}
          onToggle={() =>
            onChange(
              wholeDay ? { ...cond, from: '18:00', to: '07:00' } : { ...cond, from: '00:00', to: '24:00' },
            )
          }
        />
      ) : null}
      {wholeDay ? null : (
        <>
          <TimeRow label={w.part.from} value={cond.from} onChange={(from) => onChange({ ...cond, from })} />
          <TimeRow label={w.part.until} value={cond.to} onChange={(to) => onChange({ ...cond, to })} />
        </>
      )}
      <DaysRow days={cond.days} onChange={(days) => onChange({ ...cond, days })} w={w} locale={locale} />
      {offered || months.length ? (
        <MonthsRow
          months={months}
          onChange={(next) => onChange({ ...cond, months: next })}
          offered={offered}
          w={w}
          locale={locale}
        />
      ) : null}
      {wholeDay && months.length === 0 && cond.days.length === 0 ? (
        <Hint text={w.lighting.wholeDayNote} />
      ) : null}
    </>
  );
}

/**
 * A light's fade and lowest level on a step that sets it (2.32): offered only where the Home box and that light take
 * them, each kept exactly as the rule has it, with a button to take it away. A fade is typed in seconds and kept to
 * the millisecond, never rounded.
 */
export function LightOptionRows({
  step,
  onChange,
  w,
  locale,
}: {
  step: HomeSetForm;
  onChange: (step: HomeDoForm) => void;
  w: EW;
  locale: string | null;
}) {
  const { minor, lights } = useContext(RuleLighting);
  const id = step.device && step.control ? `${step.device}.${step.control}` : null;
  const row = id && lights.known ? lights.of(id) : null;
  const hasFade = step.transitionMs !== undefined;
  const hasFloor = step.minLevel !== undefined;
  const fadeOffered = homeFadeOffered(minor, lights, id, step.value);
  const floorOffered = homeFloorOffered(minor, lights, id);
  if (!hasFade && !hasFloor && !fadeOffered && !floorOffered) return null;
  const { step: stepMs, max } = homeFadeBounds(row);
  const without = (key: 'transitionMs' | 'minLevel'): HomeDoForm => {
    const { [key]: _gone, ...rest } = step;
    return rest;
  };
  return (
    <>
      {hasFade ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>
            <NumberRow
              label={w.lighting.fade}
              value={
                step.transitionMs === null || step.transitionMs === undefined
                  ? null
                  : step.transitionMs / 1000
              }
              onChange={(seconds) =>
                // Kept as typed: a time that isn't whole milliseconds is said under it, never rounded.
                onChange({
                  ...step,
                  transitionMs: seconds === null ? null : (homeFadeMsOf(seconds) ?? seconds * 1000),
                })
              }
              unit={w.lighting.seconds}
              hint={
                row?.transition === 'yes'
                  ? fillWords(w.lighting.fadeHint, {
                      max: homeFadeText(max, locale),
                      step: homeFadeText(stepMs, locale),
                    })
                  : null
              }
              decimals
            />
          </View>
          <View style={{ paddingRight: 6, paddingTop: 6 }}>
            <IconAct
              icon={X}
              label={w.lighting.removeFade}
              onPress={() => onChange(without('transitionMs'))}
            />
          </View>
        </View>
      ) : fadeOffered ? (
        <View style={{ paddingHorizontal: 6, paddingVertical: 4 }}>
          <HomeEditorButton
            label={w.lighting.addFade}
            icon={Plus}
            onPress={() => onChange({ ...step, transitionMs: homeDefaultFadeMs(row) })}
          />
        </View>
      ) : null}
      {hasFloor ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <View style={{ flex: 1 }}>
            <NumberRow
              label={w.lighting.floor}
              value={step.minLevel ?? null}
              onChange={(minLevel) => onChange({ ...step, minLevel })}
              unit="%"
              hint={w.lighting.floorHint}
            />
          </View>
          <View style={{ paddingRight: 6, paddingTop: 6 }}>
            <IconAct icon={X} label={w.lighting.removeFloor} onPress={() => onChange(without('minLevel'))} />
          </View>
        </View>
      ) : floorOffered ? (
        <View style={{ paddingHorizontal: 6, paddingVertical: 4 }}>
          <HomeEditorButton
            label={w.lighting.addFloor}
            icon={Plus}
            onPress={() => onChange({ ...step, minLevel: homeDefaultFloor(row) })}
          />
        </View>
      ) : null}
    </>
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

/** A few toggles across a row that wraps (the modes, the people a message goes to), each 44 tall. */
export function TogglesRow({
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
