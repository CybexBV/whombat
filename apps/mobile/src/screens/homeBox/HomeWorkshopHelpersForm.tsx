/**
 * The form of a helper on the phone (Home API 2.21): a new one of any of the seven kinds, or a saved one's name and
 * settings. From 2.29 a counter too, and a number may have no unit. Nothing is sent before Save; what keeps it from
 * saving shows after the first try, under its field. The words and the checks are `useHomeWorkshopHelpers`'s; this
 * file only draws them.
 */
import {
  fillWords,
  HELPER_DERIVED_OPS,
  HELPER_UNITS,
  HELPER_WEEK,
  type HelperDraft,
  type HelperDraftProblem,
  type HelperWeekday,
  helperChoiceWords,
  helperStateWord,
  helperWeekdayNames,
} from '@whombat/client/home-box-app';
import type { useHomeWorkshopHelpers } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ClockField } from '../../ui/ClockField';
import { FormField, FormMessage } from '../../ui/formField';
import { Plus } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { RadioCards } from '../../ui/radioCards';
import { Touchable } from '../../ui/Touchable';
import { HomeSmallButton } from './parts';
import { HomeRuleSwitch } from './rules';

type Hook = ReturnType<typeof useHomeWorkshopHelpers>;
type Editor = NonNullable<Hook['editor']>;

const FIELD_OF: Record<HelperDraftProblem, string> = {
  name: 'name',
  word: 'word',
  wordTaken: 'word',
  range: 'range',
  initial: 'initial',
  options: 'options',
  presets: 'presets',
  seconds: 'length',
  blocks: 'blocks',
  inputs: 'inputs',
  input: 'inputs',
  atLeast: 'atLeast',
  stale: 'stale',
  threshold: 'threshold',
  whole: 'range',
  invalid: 'form',
};

interface Help {
  h: Hook;
  editor: Editor;
  /** The problems of a field, in words, or null. */
  wrong: (field: string) => string | null;
}

export function HelperFormNative({ h, editor }: { h: Hook; editor: Editor }) {
  const theme = useTheme();
  const w = h.words;
  const f = w.form;
  const d = editor.draft;
  const wrong = (field: string) => {
    const list = editor.problems.filter((p) => FIELD_OF[p] === field).map((p) => editor.problemText(p));
    return list.length ? list.join(' ') : null;
  };
  const help: Help = { h, editor, wrong };
  return (
    <View
      style={{
        gap: 14,
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.bg,
      }}
    >
      <Text size={15} weight={600} accessibilityRole="header">
        {editor.isNew ? f.newTitle : f.editTitle}
      </Text>
      {editor.isNew ? (
        <Labelled label={f.kind}>
          <RadioCards
            label={f.kind}
            disabled={editor.busy}
            value={d.kind}
            options={editor.kinds.map((kind) => ({
              value: kind,
              title: w.kinds[kind],
              line: w.kindAbout[kind],
            }))}
            onChange={(kind) => h.change({ kind })}
          />
        </Labelled>
      ) : (
        <Text
          size={13.5}
          lh={1.45}
          color={theme.colors.ink2}
        >{`${w.kinds[d.kind]} · ${w.kindAbout[d.kind]}`}</Text>
      )}
      <FormField
        label={f.name}
        value={d.name}
        maxLength={80}
        editable={!editor.busy}
        error={wrong('name')}
        onChangeText={(name) => h.change({ name })}
      />
      <FormField
        label={f.word}
        value={d.helper}
        mono
        maxLength={40}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!editor.busy && editor.isNew}
        error={wrong('word')}
        hint={d.helper ? fillWords(f.wordHint, { word: d.helper }) : null}
        onChangeText={(helper) => h.change({ helper: helper.toLowerCase() })}
      />
      <KindFields {...help} />
      <FormMessage text={wrong('form')} />
      <View style={{ gap: 8 }}>
        <Button wrap label={f.save} busy={editor.busy} onPress={() => void h.save()} />
        <Button wrap variant="secondary" label={f.cancel} disabled={editor.busy} onPress={h.cancelEdit} />
      </View>
    </View>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text size={13} weight={500} color={theme.colors.ink2}>
        {label}
      </Text>
      {children}
    </View>
  );
}

/** A choice from a list as the phone shows one: a row that opens the menu of them. */
function Pick({
  label,
  value,
  items,
  disabled,
  onPick,
}: {
  label: string;
  value: string;
  items: { id: string; title: string }[];
  disabled?: boolean;
  onPick: (id: string) => void;
}) {
  const theme = useTheme();
  const shown = items.find((i) => i.id === value)?.title ?? value;
  return (
    <View style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line2, overflow: 'hidden' }}>
      <PickerRow
        label={label}
        value={shown}
        spoken={`${label}, ${shown}`}
        enabled={!disabled}
        last
        menu={{
          title: label,
          reactions: null,
          more: null,
          sections: [items.map((i) => ({ id: i.id, title: i.title, checked: i.id === value }))],
        }}
        onPick={onPick}
      />
    </View>
  );
}

function KindFields(p: Help) {
  switch (p.editor.draft.kind) {
    case 'toggle':
      return <ToggleFields {...p} />;
    case 'number':
      return <NumberFields {...p} />;
    case 'choice':
      return <ChoiceFields {...p} />;
    case 'text':
      return <TextFields {...p} />;
    case 'timer':
      return <TimerFields {...p} />;
    case 'schedule':
      return <ScheduleFields {...p} />;
    case 'derived':
      return <DerivedFields {...p} />;
    case 'counter':
      return <CounterFields {...p} />;
  }
}

function ToggleFields({ h, editor }: Help) {
  const f = h.words.form;
  return (
    <Labelled label={f.initial}>
      <RadioCards
        label={f.initial}
        disabled={editor.busy}
        value={editor.draft.initial}
        options={[
          { value: 'keep', title: f.keep },
          { value: 'on', title: f.on },
          { value: 'off', title: f.off },
        ]}
        onChange={(initial) => h.change({ initial })}
      />
    </Labelled>
  );
}

function NumberFields({ h, editor, wrong }: Help) {
  const f = h.words.form;
  const d = editor.draft;
  const num = (key: 'min' | 'max' | 'step', label: string) => (
    <View style={{ flex: 1, minWidth: 90 }}>
      <FormField
        label={label}
        value={d[key]}
        keyboardType="numbers-and-punctuation"
        editable={!editor.busy}
        onChangeText={(v) => h.change({ [key]: v })}
      />
    </View>
  );
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {num('min', f.min)}
        {num('max', f.max)}
        {num('step', f.step)}
      </View>
      <FormMessage text={wrong('range')} />
      <Pick
        label={f.unit}
        value={editor.unitless && d.noUnit ? '' : d.unit}
        disabled={editor.busy}
        items={[
          ...(editor.unitless ? [{ id: '', title: f.noUnit }] : []),
          ...HELPER_UNITS.map((u) => ({ id: u, title: u })),
        ]}
        onPick={(unit) =>
          unit === ''
            ? h.change({ noUnit: true })
            : h.change({ noUnit: false, unit: unit as HelperDraft['unit'] })
        }
      />
      <FormField
        label={f.initial}
        value={d.initial}
        keyboardType="numbers-and-punctuation"
        placeholder={f.keep}
        editable={!editor.busy}
        error={wrong('initial')}
        hint={f.keep}
        onChangeText={(initial) => h.change({ initial })}
      />
    </>
  );
}

/** A counter: its ends and step in whole numbers, where it starts, and whether it keeps its count across a restart. */
function CounterFields({ h, editor, wrong }: Help) {
  const theme = useTheme();
  const f = h.words.form;
  const d = editor.draft;
  const num = (key: 'min' | 'max' | 'step', label: string) => (
    <View style={{ flex: 1, minWidth: 90 }}>
      <FormField
        label={label}
        value={d[key]}
        keyboardType="numbers-and-punctuation"
        editable={!editor.busy}
        onChangeText={(v) => h.change({ [key]: v })}
      />
    </View>
  );
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {num('min', f.min)}
        {num('max', f.max)}
        {num('step', f.step)}
      </View>
      <FormMessage text={wrong('range')} />
      <FormField
        label={f.start}
        value={d.initial}
        keyboardType="numbers-and-punctuation"
        editable={!editor.busy}
        error={wrong('initial')}
        onChangeText={(initial) => h.change({ initial })}
      />
      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
          <Text size={14.5} lh={1.4} color={theme.colors.ink} style={{ flex: 1 }}>
            {f.restore}
          </Text>
          <HomeRuleSwitch
            label={f.restore}
            on={d.restore}
            pending={null}
            onPress={(restore) => {
              if (!editor.busy) h.change({ restore });
            }}
          />
        </View>
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {f.restoreHint}
        </Text>
      </View>
    </>
  );
}

function ChoiceFields({ h, editor, wrong }: Help) {
  const f = h.words.form;
  const d = editor.draft;
  const words = helperChoiceWords(d.options);
  return (
    <>
      <FormField
        label={f.options}
        value={d.options}
        autoCapitalize="none"
        editable={!editor.busy}
        error={wrong('options')}
        hint={words.length ? fillWords(f.optionsHint, { words: words.join(', ') }) : null}
        onChangeText={(options) => h.change({ options })}
      />
      <Pick
        label={f.initial}
        value={d.initial}
        disabled={editor.busy}
        items={[{ id: '', title: f.keep }, ...words.map((word) => ({ id: word, title: word }))]}
        onPick={(initial) => h.change({ initial })}
      />
      <FormMessage text={wrong('initial')} />
    </>
  );
}

function TextFields({ h, editor, wrong }: Help) {
  const theme = useTheme();
  const f = h.words.form;
  const d = editor.draft;
  const n = (text: string, i: number) => fillWords(text, { n: String(i + 1) });
  return (
    <Labelled label={f.presets}>
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {f.presetsHint}
      </Text>
      {d.presets.map((preset, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a line is its position in the list.
        <View key={i} style={{ gap: 4 }}>
          <FormField
            label={n(f.presetText, i)}
            value={preset.text}
            maxLength={120}
            editable={!editor.busy}
            hint={fillWords(f.presetWord, { word: preset.word ?? (helperStateWord(preset.text) || '—') })}
            onChangeText={(text) =>
              h.change({ presets: d.presets.map((p, j) => (j === i ? { ...p, text } : p)) })
            }
          />
          <HomeSmallButton
            ghost
            label={n(f.removePreset, i)}
            disabled={editor.busy}
            onPress={() => h.change({ presets: d.presets.filter((_, j) => j !== i) })}
          />
        </View>
      ))}
      <FormMessage text={wrong('presets')} />
      {d.presets.length < 16 ? (
        <Button
          wrap
          variant="secondary"
          icon={Plus}
          label={f.addPreset}
          disabled={editor.busy}
          onPress={() => h.change({ presets: [...d.presets, { word: null, text: '' }] })}
        />
      ) : null}
    </Labelled>
  );
}

function TimerFields({ h, editor, wrong }: Help) {
  const theme = useTheme();
  const f = h.words.form;
  const d = editor.draft;
  return (
    <Labelled label={f.length}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <FormField
            label={f.minutes}
            value={d.minutes}
            keyboardType="number-pad"
            editable={!editor.busy}
            onChangeText={(minutes) => h.change({ minutes })}
          />
        </View>
        <View style={{ flex: 1 }}>
          <FormField
            label={f.seconds}
            value={d.seconds}
            keyboardType="number-pad"
            editable={!editor.busy}
            onChangeText={(seconds) => h.change({ seconds })}
          />
        </View>
      </View>
      <FormMessage text={wrong('length')} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
        <Text size={14.5} lh={1.4} color={theme.colors.ink} style={{ flex: 1 }}>
          {f.keeps}
        </Text>
        <HomeRuleSwitch
          label={f.keeps}
          on={d.keeps}
          pending={null}
          onPress={(keeps) => {
            if (!editor.busy) h.change({ keeps });
          }}
        />
      </View>
    </Labelled>
  );
}

function DayButton({
  label,
  spoken,
  on,
  disabled,
  onPress,
}: {
  label: string;
  spoken: string;
  on: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ selected: on, disabled }}
      disabled={disabled}
      feedback={on ? 'fade' : 'wash'}
      ringRadius={9}
      // The days stand 6 apart: half of that each at the sides.
      hitSlop={{ top: 4, bottom: 4, left: 3, right: 3 }}
      onPress={onPress}
      style={{
        minWidth: 40,
        height: 36,
        paddingHorizontal: 8,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: on ? theme.colors.btn : theme.colors.line2,
        backgroundColor: on ? theme.colors.btn : theme.colors.sf,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text size={13} weight={500} color={on ? theme.colors.btnfg : theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

function ScheduleFields({ h, editor, wrong }: Help) {
  const theme = useTheme();
  const f = h.words.form;
  const d = editor.draft;
  const names = helperWeekdayNames(h.locale);
  const n = (text: string, i: number) => fillWords(text, { n: String(i + 1) });
  const put = (i: number, patch: Partial<HelperDraft['blocks'][number]>) =>
    h.change({ blocks: d.blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  const flip = (days: HelperWeekday[], day: HelperWeekday) =>
    days.includes(day) ? days.filter((x) => x !== day) : [...days, day];
  return (
    <Labelled label={f.blocks}>
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {f.overnight}
      </Text>
      {d.blocks.map((block, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: a block of hours is its position in the list.
          key={i}
          accessibilityLabel={n(f.block, i)}
          style={{ gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line }}
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {HELPER_WEEK.map((day) => (
              <DayButton
                key={day}
                label={names[day]}
                spoken={`${f.days}: ${names[day]}`}
                on={block.days.includes(day)}
                disabled={editor.busy}
                onPress={() => put(i, { days: flip(block.days, day) })}
              />
            ))}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <ClockField
              label={f.from}
              value={block.from}
              disabled={editor.busy}
              onChange={(from) => put(i, { from })}
            />
            <ClockField
              label={f.to}
              value={block.to}
              disabled={editor.busy}
              onChange={(to) => put(i, { to })}
            />
          </View>
          {d.blocks.length > 1 ? (
            <HomeSmallButton
              ghost
              label={n(f.removeBlock, i)}
              disabled={editor.busy}
              onPress={() => h.change({ blocks: d.blocks.filter((_, j) => j !== i) })}
            />
          ) : null}
        </View>
      ))}
      <FormMessage text={wrong('blocks')} />
      {d.blocks.length < 28 ? (
        <Button
          wrap
          variant="secondary"
          icon={Plus}
          label={f.addBlock}
          disabled={editor.busy}
          onPress={() => h.change({ blocks: [...d.blocks, { days: [], from: '18:00', to: '22:00' }] })}
        />
      ) : null}
    </Labelled>
  );
}

function DerivedFields({ h, editor, wrong }: Help) {
  const theme = useTheme();
  const f = h.words.form;
  const d = editor.draft;
  const n = (text: string, i: number) => fillWords(text, { n: String(i + 1) });
  const threshold = d.op === 'threshold';
  const numeric = d.op === 'min' || d.op === 'max' || d.op === 'mean' || d.op === 'sum';
  return (
    <>
      <Pick
        label={f.op}
        value={d.op}
        disabled={editor.busy}
        items={HELPER_DERIVED_OPS.map((op) => ({ id: op, title: f.ops[op] }))}
        onPick={(op) => h.change({ op: op as HelperDraft['op'] })}
      />
      <Labelled label={f.inputs}>
        {editor.candidates.length === 0 ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {f.noInputs}
          </Text>
        ) : null}
        {d.inputs.map((input, i) => {
          const others = new Set(d.inputs.filter((_, j) => j !== i));
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: an input is its position in the list.
            <View key={i} style={{ gap: 4 }}>
              <Pick
                label={n(f.input, i)}
                value={input}
                disabled={editor.busy}
                items={[
                  { id: '', title: f.chooseValue },
                  ...editor.candidates
                    .filter((v) => !others.has(v.id))
                    .map((v) => ({ id: v.id, title: v.name })),
                ]}
                onPick={(id) => h.change({ inputs: d.inputs.map((v, j) => (j === i ? id : v)) })}
              />
              {!threshold && d.inputs.length > 2 ? (
                <HomeSmallButton
                  ghost
                  label={n(f.removeInput, i)}
                  disabled={editor.busy}
                  onPress={() => h.change({ inputs: d.inputs.filter((_, j) => j !== i) })}
                />
              ) : null}
            </View>
          );
        })}
        <FormMessage text={wrong('inputs')} />
        {!threshold && d.inputs.length < 16 ? (
          <Button
            wrap
            variant="secondary"
            icon={Plus}
            label={f.addInput}
            disabled={editor.busy}
            onPress={() => h.change({ inputs: [...d.inputs, ''] })}
          />
        ) : null}
      </Labelled>
      {threshold ? (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <FormField
              label={f.above}
              value={d.above}
              keyboardType="numbers-and-punctuation"
              editable={!editor.busy}
              onChangeText={(above) => h.change({ above })}
            />
          </View>
          <View style={{ flex: 1 }}>
            <FormField
              label={f.below}
              value={d.below}
              keyboardType="numbers-and-punctuation"
              editable={!editor.busy}
              onChangeText={(below) => h.change({ below })}
            />
          </View>
        </View>
      ) : (
        <FormField
          label={f.atLeast}
          value={d.atLeast}
          keyboardType="number-pad"
          editable={!editor.busy}
          error={wrong('atLeast')}
          onChangeText={(atLeast) => h.change({ atLeast })}
        />
      )}
      <FormMessage text={wrong('threshold')} />
      {numeric ? (
        <Pick
          label={f.unit}
          value={d.unit}
          disabled={editor.busy}
          items={HELPER_UNITS.map((u) => ({ id: u, title: u }))}
          onPick={(unit) => h.change({ unit: unit as HelperDraft['unit'] })}
        />
      ) : null}
      <FormField
        label={f.staleAfter}
        value={d.staleMinutes}
        keyboardType="numbers-and-punctuation"
        editable={!editor.busy}
        error={wrong('stale')}
        onChangeText={(staleMinutes) => h.change({ staleMinutes })}
      />
    </>
  );
}
