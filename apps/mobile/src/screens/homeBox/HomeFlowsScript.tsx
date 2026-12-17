/**
 * Making and changing a reusable script on the phone (Home API 2.36, `script.save`): its name and the line about it,
 * how it takes another start (kept while saved flows use it), its inputs with the steps each fills, the numbers it
 * keeps and its steps. A script sends nothing by itself: the flows that call it are reviewed when they take its new
 * version, and keep the version they were checked with until then.
 */
import type { HomeEditorChoices } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_SCRIPT_TARGET_RANGES,
  HOME_SCRIPT_TOP,
  type HomeAppApi,
  type HomeFlowsContext,
  type HomeScriptForm,
  type HomeScriptParamForm,
  type HomeScriptParamKind,
  homeFlowNewVar,
  homeFlowPlaceText,
  homeFlowProblemsAt,
  homeFlowProblemText,
  homeFlowWalkForm,
  homeScriptNewParam,
  homeScriptPlaces,
  homeScriptPlacesAfterRemove,
  type ScriptRow,
} from '@whombat/client/home-box-app';
import { type HomeScriptEditor, useHomeFlowScriptsRead } from '@whombat/client/home-box-app/react';
import Puzzle from 'lucide-react-native/icons/puzzle';
import { useMemo } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { Undo2, X } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { FlowEditingProvider, FlowProblems, ProblemSummary, useFlowEditing } from './HomeFlowFields';
import { BlockEditor, CompareCard, flowClock, Note, RunsCard, VarsCard } from './HomeFlowsEditor';
import { Hint, IconAct, menu, NumberRow, TogglesRow } from './HomeRuleEditorInputs';
import { PartCard, replace } from './HomeRuleEditorParts';
import { Tick, useSpoken } from './HomeWorkshopParts';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';

type Words = HomeScriptEditor['words'];

function Kind<K extends string>({
  label,
  value,
  items,
  onPick,
  disabled,
}: {
  label: string;
  value: K;
  items: readonly { id: K; title: string }[];
  onPick: (id: K) => void;
  disabled: boolean;
}) {
  const shown = items.find((i) => i.id === value)?.title ?? '';
  return (
    <PickerRow
      label={label}
      value={shown}
      spoken={`${label}: ${shown}`}
      menu={menu([items.map((i) => ({ id: i.id, title: i.title, checked: i.id === value }))], label)}
      enabled={!disabled}
      onPick={(id) => onPick(id as K)}
      last
    />
  );
}

function ParamRows({
  param,
  form,
  onChange,
  onRemove,
  at,
  first,
  w,
  disabled,
  locale,
}: {
  param: HomeScriptParamForm;
  form: HomeScriptForm;
  onChange: (p: HomeScriptParamForm) => void;
  onRemove: () => void;
  at: string;
  first: boolean;
  w: Words;
  disabled: boolean;
  locale: string | null;
}) {
  const theme = useTheme();
  const p = w.param;
  const places = homeScriptPlaces(form, param.kind);
  const ofNumber = param.kind === 'value' && param.of.is === 'number' ? param.of : null;
  return (
    <View
      testID={`home-flow-param-${param.kind}`}
      style={{ borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.line, paddingVertical: 4 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Kind
            label={w.editor.kind}
            value={param.kind}
            items={(['number', 'target', 'value', 'scene'] as const).map((k) => ({
              id: k,
              title: p.kinds[k],
            }))}
            disabled={disabled}
            onPick={(k: HomeScriptParamKind) => {
              const next = homeScriptNewParam(form, k);
              onChange({ ...next, param: param.param, name: param.name } as HomeScriptParamForm);
            }}
          />
        </View>
        <IconAct icon={X} label={p.remove} onPress={onRemove} />
        <View style={{ width: 6 }} />
      </View>
      <View style={{ paddingHorizontal: 16 }}>
        <FormField
          label={p.name}
          value={param.name}
          placeholder={p.namePlaceholder}
          maxLength={80}
          editable={!disabled}
          onChangeText={(name) => onChange({ ...param, name })}
        />
      </View>
      {param.kind === 'number' ? (
        <>
          <NumberRow
            label={w.var.min}
            value={param.min}
            onChange={(min) => onChange({ ...param, min })}
            decimals
            signed
          />
          <NumberRow
            label={w.var.max}
            value={param.max}
            onChange={(max) => onChange({ ...param, max })}
            decimals
            signed
          />
          <View style={{ paddingHorizontal: 12 }}>
            <Tick
              label={w.var.whole}
              checked={param.whole}
              disabled={disabled}
              onPress={() => onChange({ ...param, whole: !param.whole })}
            />
          </View>
        </>
      ) : (
        <View style={{ paddingHorizontal: 12 }}>
          <Tick
            label={p.required}
            checked={param.required}
            disabled={disabled}
            onPress={() => onChange({ ...param, required: !param.required })}
          />
        </View>
      )}
      {param.kind !== 'number' ? (
        <View style={{ gap: 2 }}>
          <Text size={14} weight={600} style={{ paddingHorizontal: 16, paddingTop: 6 }}>
            {p.places}
          </Text>
          {places.length === 0 ? (
            <Hint text={p.placesNone} />
          ) : (
            <TogglesRow
              label={p.places}
              items={places.map((place) => ({
                id: place.at,
                title: homeFlowPlaceText(place.at, { locale }, form.do),
              }))}
              on={param.at}
              onToggle={(id) =>
                onChange({
                  ...param,
                  at: param.at.includes(id) ? param.at.filter((a) => a !== id) : [...param.at, id],
                })
              }
            />
          )}
        </View>
      ) : null}
      {param.kind === 'target' ? (
        <View style={{ gap: 2 }}>
          <Text size={14} weight={600} style={{ paddingHorizontal: 16, paddingTop: 6 }}>
            {p.ranges}
          </Text>
          <TogglesRow
            label={p.ranges}
            items={HOME_SCRIPT_TARGET_RANGES.map((range) => ({ id: range, title: p.range[range] }))}
            on={param.ranges}
            onToggle={(id) => {
              const range = id as (typeof HOME_SCRIPT_TARGET_RANGES)[number];
              onChange({
                ...param,
                ranges: param.ranges.includes(range)
                  ? param.ranges.filter((r) => r !== range)
                  : [...param.ranges, range],
              });
            }}
          />
        </View>
      ) : null}
      {param.kind === 'value' ? (
        <>
          <Kind
            label={p.of}
            value={param.of.is}
            items={(['switch', 'number', 'choice'] as const).map((k) => ({ id: k, title: p.ofKinds[k] }))}
            disabled={disabled}
            onPick={(is) =>
              onChange({
                ...param,
                of:
                  is === 'number'
                    ? { is, min: 0, max: 100, step: 1 }
                    : is === 'choice'
                      ? { is, options: '' }
                      : { is: 'switch' },
              })
            }
          />
          {ofNumber ? (
            <>
              <NumberRow
                label={w.var.min}
                value={ofNumber.min}
                onChange={(min) => onChange({ ...param, of: { ...ofNumber, min } })}
                decimals
                signed
              />
              <NumberRow
                label={w.var.max}
                value={ofNumber.max}
                onChange={(max) => onChange({ ...param, of: { ...ofNumber, max } })}
                decimals
                signed
              />
              <NumberRow
                label={p.step}
                value={ofNumber.step}
                onChange={(step) => onChange({ ...param, of: { ...ofNumber, step } })}
                decimals
              />
            </>
          ) : param.of.is === 'choice' ? (
            <View style={{ paddingHorizontal: 16 }}>
              <FormField
                label={p.options}
                value={param.of.options}
                placeholder={p.optionsPlaceholder}
                editable={!disabled}
                onChangeText={(options) => onChange({ ...param, of: { is: 'choice', options } })}
              />
            </View>
          ) : null}
        </>
      ) : null}
      <FlowProblems at={at} />
    </View>
  );
}

/** Making or changing a script, as cards after the Scripts card. */
export function ScriptEditorCards({
  app,
  editor,
  scripts,
  choices,
  context,
  onClose,
}: {
  app: HomeAppApi;
  editor: HomeScriptEditor;
  scripts: readonly ScriptRow[];
  choices: HomeEditorChoices;
  context: HomeFlowsContext;
  onClose: () => void;
}) {
  const theme = useTheme();
  const w = editor.words;
  const form = editor.form;
  const locale = context.locale ?? null;
  const calls = useMemo(
    () => [...homeFlowWalkForm(form.do)].flatMap((st) => (st.do === 'call' && st.script ? [st.script] : [])),
    [form.do],
  );
  const read = useHomeFlowScriptsRead(app, calls);
  const set = (next: Partial<HomeScriptForm>) => editor.change({ ...form, ...next });
  const editing = useFlowEditing(form, {
    choices,
    w,
    locale,
    // A script may call another; never itself.
    scripts: scripts.filter((r) => r.script !== editor.base?.script.script),
    script: read.lookup,
    problems: editor.problems,
    context: { ...context, scripts: read.lookup },
    disabled: !editor.editing,
    onRemoved: (at) =>
      set({
        params: form.params.map((p) =>
          p.kind === 'number' ? p : { ...p, at: homeScriptPlacesAfterRemove(p.at, at) },
        ),
      }),
  });
  const title = editor.base
    ? fillWords(w.script.editTitle, { name: editor.base.script.name })
    : w.script.newTitle;
  const done = editor.phase === 'saved' || editor.phase === 'undoing' || editor.phase === 'undone';
  const receipt = done ? (editor.phase === 'undone' ? w.script.undone : w.script.saved) : null;
  useSpoken(editor.error ?? receipt);
  const problemAt = (at: string) => {
    const first = homeFlowProblemsAt(editor.problems, at)[0];
    return first ? homeFlowProblemText(first, context) : null;
  };
  return (
    <View style={{ gap: 10 }} testID={`home-script-editor-${editor.phase}`}>
      <HomeCard>
        <HomeCardHead
          icon={Puzzle}
          title={title}
          sub={editor.phase === 'edit' ? w.script.intro : undefined}
          right={<HomeSmallButton ghost label={w.common.close} disabled={editor.busy} onPress={onClose} />}
        />
        <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 12 }}>
          {editor.phase === 'loading' ? (
            <Text accessibilityLiveRegion="polite">{w.editor.loading}</Text>
          ) : null}
          <FormMessage text={editor.error} />
          {editor.reopen ? (
            <Button wrap variant="secondary" label={w.common.reopen} onPress={editor.reopen} />
          ) : null}
          {editor.phase === 'edit' || editor.phase === 'saving' ? (
            <>
              <ProblemSummary
                problems={editor.problems}
                steps={form.do}
                context={context}
                title={w.editor.problems}
              />
              <FormField
                label={w.script.name}
                value={form.name}
                placeholder={w.script.namePlaceholder}
                maxLength={80}
                editable={editor.editing}
                error={problemAt('name')}
                onChangeText={(name) => set({ name })}
                testID="home-script-name"
              />
              <FormField
                label={w.script.about}
                value={form.about}
                placeholder={w.script.aboutPlaceholder}
                maxLength={280}
                multiline
                editable={editor.editing}
                error={problemAt('about')}
                onChangeText={(about) => set({ about })}
              />
            </>
          ) : null}
          {done && receipt ? (
            <View
              accessibilityLiveRegion="polite"
              style={{ gap: 4 }}
              testID={`home-script-saved-${editor.phase}`}
            >
              <Text size={15} weight={600}>
                {receipt}
              </Text>
              {editor.phase !== 'undone' && editor.undoUntil ? (
                <Text size={13} color={theme.colors.mut}>
                  {fillWords(w.saved.undoUntil, { time: flowClock(editor.undoUntil, context) })}
                </Text>
              ) : null}
              {editor.phase !== 'undone' ? <Note text={w.script.keepsCopy} /> : null}
            </View>
          ) : null}
        </View>
      </HomeCard>
      {editor.phase === 'edit' || editor.phase === 'saving' ? (
        <FlowEditingProvider value={editing}>
          <RunsCard
            runs={form.runs}
            onChange={(runs) => set({ runs })}
            locked={editor.runsLocked}
            w={w}
            disabled={!editor.editing}
          />
          <FlowProblems at="runs" />
          <PartCard
            title={w.param.title}
            sub={w.param.sub}
            add={
              form.params.length < 8
                ? () => set({ params: [...form.params, homeScriptNewParam(form, 'number')] })
                : null
            }
            addLabel={w.param.add}
          >
            {form.params.length === 0 ? <Hint text={w.param.none} /> : null}
            {form.params.map((param, i) => (
              <ParamRows
                key={param.param}
                first={i === 0}
                param={param}
                form={form}
                at={`params.${i}`}
                onChange={(next) => set({ params: replace(form.params, i, next) })}
                onRemove={() => set({ params: form.params.filter((_, n) => n !== i) })}
                w={w}
                disabled={!editor.editing}
                locale={locale}
              />
            ))}
          </PartCard>
          <VarsCard
            vars={form.vars}
            onChange={(vars) => set({ vars })}
            onAdd={() => set({ vars: [...form.vars, homeFlowNewVar(form)] })}
          />
          <PartCard title={w.editor.steps} sub={w.editor.stepsSub}>
            <BlockEditor
              steps={form.do}
              onChange={(steps) => set({ do: steps })}
              at="do"
              level={HOME_SCRIPT_TOP}
              inParallel={false}
              min={1}
            />
          </PartCard>
          {editor.usedBy.length ? (
            <HomeCard>
              <HomeCardHead title={w.script.usedBy} sub={w.script.keepsCopy} />
              <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 4 }} testID="home-script-used-by">
                {editor.usedBy.map((u) => (
                  <Text key={u.rule} size={14.5} lh={1.4}>
                    {u.behind ? `${u.name} · ${w.script.behind}` : u.name}
                  </Text>
                ))}
                {editor.usedByMore ? (
                  <Text size={13.5} color={theme.colors.mut}>
                    {w.script.usedByMore(editor.usedByMore)}
                  </Text>
                ) : null}
              </View>
            </HomeCard>
          ) : null}
          {editor.compare ? <CompareCard compare={editor.compare} w={w} /> : null}
          <View style={{ gap: 8 }}>
            <Button
              wrap
              label={editor.phase === 'saving' ? w.script.saving : w.script.save}
              busy={editor.phase === 'saving'}
              disabled={!editor.editing}
              onPress={() => void editor.save()}
            />
            <Button
              wrap
              variant="secondary"
              label={w.editor.cancel}
              disabled={editor.busy}
              onPress={onClose}
            />
          </View>
        </FlowEditingProvider>
      ) : null}
      {done ? (
        <View style={{ gap: 8 }}>
          {editor.phase !== 'undone' ? (
            <Button
              wrap
              variant="secondary"
              icon={Undo2}
              label={w.saved.undo}
              busy={editor.busy}
              onPress={() => void editor.undo()}
            />
          ) : null}
          <Button wrap variant="secondary" label={w.common.close} disabled={editor.busy} onPress={onClose} />
        </View>
      ) : null}
      {editor.phase === 'unavailable' ? (
        <Button wrap variant="secondary" label={w.common.close} onPress={onClose} />
      ) : null}
    </View>
  );
}
